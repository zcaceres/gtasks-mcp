import type { AccessPolicy, AuthRequest, Grant, Principal, RateLimit, RateWindow } from '../access/nouns.ts';
import type { AuthProvider } from '../access/ports.ts';
import { auditLine, grantedAccounts } from '../access/queries.ts';
import { authenticateRequest, authorizeAccount, grantFor, takeRequest } from '../access/verbs.ts';
import type { McpError, McpToolResult, TaskResourceContent, TaskResourcePage } from '../mcp/nouns.ts';
import type { McpService } from '../mcp/ports.ts';
import { redactSecrets } from '../shared/redact.ts';
import { type AccessMode, err, ok, type Result } from '../shared/types.ts';
import type { McpAccounts } from './mcp-service.ts';

/** Why an HTTP request was turned away before reaching MCP (D46, D47, D51). */
export type AccessRefusal = {
  readonly status: 401 | 403 | 429 | 503;
  readonly message: string;
  readonly wwwAuthenticate?: string;
  readonly retryAfterSeconds?: number;
};

/** Bounded size for in-memory rate-limit and bad-credential tables (D51). */
const MAX_TRACKED_KEYS = 10_000;
/** Rejected credentials an address may send per minute before lockout (D51). */
export const MAX_BAD_CREDENTIALS_PER_MINUTE = 10;
/** Maximum refused-request audit lines per minute before summarizing (D52). */
export const MAX_REFUSAL_LOG_LINES_PER_MINUTE = 30;

const IPV4_MAPPED_V6_RE = /^(?:::ffff:|0:0:0:0:0:ffff:)(\d+\.\d+\.\d+\.\d+)$/i;

/** Stores `value` under `key`, evicting the oldest entries past `max` so memory stays bounded (D51). */
const rememberBounded = <V>(table: Map<string, V>, key: string, value: V, max: number): void => {
  table.delete(key);
  table.set(key, value);
  while (table.size > max) {
    const oldest = table.keys().next();
    if (oldest.done === true) break;
    table.delete(oldest.value);
  }
};

/** First four hextets (/64 prefix) of a canonical IPv6 address (D51). */
const ipv6Prefix64 = (address: string): string => {
  const bare = address.replace(/^\[|\]$/g, '').split('%')[0] ?? '';
  const [head = '', tail] = bare.split('::');
  const headGroups = head.length > 0 ? head.split(':') : [];
  const tailGroups = tail !== undefined && tail.length > 0 ? tail.split(':') : [];
  const missing = tail !== undefined ? Math.max(0, 8 - headGroups.length - tailGroups.length) : 0;
  return [...headGroups, ...Array.from({ length: missing }, () => '0'), ...tailGroups]
    .slice(0, 4)
    .map((group) => group.toLowerCase().replace(/^0+(?=.)/, ''))
    .join(':');
};

/** Result of granting HTTP access: a scoped McpService and whether every granted Account is read-only (D30, D46). */
export type AccessGranted = {
  readonly principal: Principal;
  readonly service: McpService;
  readonly readOnly: boolean;
};

/** Public interface returned by `createAccessGate` for `/mcp` and `/.well-known/*` handlers (D46–D52). */
export type AccessGate = {
  readonly authorize: (request: AuthRequest) => Promise<Result<AccessGranted, AccessRefusal>>;
  /** Applies the per-client-address rate limit to unauthenticated `/.well-known/*` metadata routes (D48, D49, D51). */
  readonly checkClientLimit: (request: AuthRequest) => AccessRefusal | undefined;
};

export type AccessGateDeps = {
  readonly policy: AccessPolicy;
  /** Enabled Auth Providers, evaluated in order (D47). */
  readonly providers: readonly AuthProvider[];
  /** Builds a service acting as one Account; `readOnly` reflects the effective server+Grant restriction (D30, D46). */
  readonly serviceFor: (
    account: string,
    options: { readonly readOnly: boolean; readonly accounts?: McpAccounts },
  ) => McpService;
  /** Accounts with stored OAuth Credentials on this installation (D43). */
  readonly storedAccounts: () => Promise<Result<readonly string[], string>>;
  readonly serverReadOnly: boolean;
  /** Sent on 401 when OAuth is enabled so MCP clients discover Protected Resource Metadata (D48). */
  readonly wwwAuthenticate?: string;
  readonly audit: (line: string) => void;
  readonly now: () => Date;
  /** Per-client-address (pre-auth) and per-Principal (post-auth) rate limits (D51); unlimited when omitted. */
  readonly limits?: { readonly client: RateLimit; readonly principal: RateLimit };
};

/**
 * Resolves the client rate-limit bucket (D51): on a unix socket, reads `X-Forwarded-For` from the local TLS proxy,
 * normalizing IPv4-mapped IPv6 (`::ffff:<ipv4>`) to IPv4 and grouping native IPv6 by `/64`; on TCP, scopes to the
 * local listener.
 */
const clientKey = (request: AuthRequest): string => {
  const forwarded = request.headers['x-forwarded-for']?.split(',')[0]?.trim();
  if (request.listener !== 'unix' || forwarded === undefined || forwarded.length === 0) {
    return `listener:${request.listener}`;
  }
  const bare = forwarded.replace(/^\[|\]$/g, '').split('%')[0] ?? forwarded;
  const v4Mapped = IPV4_MAPPED_V6_RE.exec(bare);
  if (v4Mapped?.[1] !== undefined) {
    return `addr:${v4Mapped[1]}`;
  }
  return bare.includes(':') ? `addr6:${ipv6Prefix64(bare)}` : `addr:${bare}`;
};

const accountArg = (rawArgs: unknown): string | undefined =>
  typeof rawArgs === 'object' && rawArgs !== null && 'account' in rawArgs && typeof rawArgs.account === 'string'
    ? rawArgs.account.trim().toLowerCase()
    : undefined;

/** Builds a Grant-scoped, audited McpService for one authenticated Principal (D43, D46, D52, I7). */
const serviceForGrant = (deps: AccessGateDeps, grant: Grant): Result<AccessGranted, AccessRefusal> => {
  const own = authorizeAccount(grant, undefined);
  if (!own.ok) return err({ status: 403, message: own.error.message });
  const effectiveModeFor = (mode: AccessMode): AccessMode =>
    deps.serverReadOnly || mode === 'read-only' ? 'read-only' : 'read-write';
  const readOnlyFor = (mode: AccessMode): boolean => effectiveModeFor(mode) === 'read-only';

  const accounts: McpAccounts = {
    list: async () => {
      const stored = await deps.storedAccounts();
      if (!stored.ok) return stored;
      return ok(grantedAccounts(grant).filter((account) => stored.value.includes(account)));
    },
    serviceFor: async (name) => {
      const allowed = authorizeAccount(grant, name);
      if (!allowed.ok) return err(allowed.error.message);
      const stored = await deps.storedAccounts();
      if (!stored.ok) return stored;
      if (!stored.value.includes(allowed.value.account)) {
        return err(
          `Account "${allowed.value.account}" is not signed in on this server. Run \`gtasks auth login --account ${allowed.value.account}\` there.`,
        );
      }
      return ok(deps.serviceFor(allowed.value.account, { readOnly: readOnlyFor(allowed.value.mode) }));
    },
  };

  const base = deps.serviceFor(own.value.account, {
    readOnly: readOnlyFor(own.value.mode),
    accounts,
  });
  const defaultEffectiveMode = effectiveModeFor(own.value.mode);

  const audited: McpService = {
    callTool: async (name: string, rawArgs: unknown): Promise<McpToolResult> => {
      const requested = accountArg(rawArgs);
      const allowed = authorizeAccount(grant, requested);
      const result = await base.callTool(name, rawArgs);
      deps.audit(
        auditLine({
          at: deps.now(),
          principal: grant.principal,
          operation: name,
          account: requested ?? grant.defaultAccount,
          mode: allowed.ok ? effectiveModeFor(allowed.value.mode) : 'none',
          outcome: !allowed.ok ? 'refused' : result.isError ? 'error' : 'ok',
        }),
      );
      return result;
    },
    listTaskResources: async (cursor?: string, pageSize?: number): Promise<Result<TaskResourcePage, McpError>> => {
      const result = await base.listTaskResources(cursor, pageSize);
      deps.audit(
        auditLine({
          at: deps.now(),
          principal: grant.principal,
          operation: 'resources/list',
          account: grant.defaultAccount,
          mode: defaultEffectiveMode,
          outcome: result.ok ? 'ok' : 'error',
        }),
      );
      return result;
    },
    readTaskResource: async (uri: string): Promise<Result<TaskResourceContent, McpError>> => {
      const result = await base.readTaskResource(uri);
      deps.audit(
        auditLine({
          at: deps.now(),
          principal: grant.principal,
          operation: 'resources/read',
          account: grant.defaultAccount,
          mode: defaultEffectiveMode,
          outcome: result.ok ? 'ok' : 'error',
        }),
      );
      return result;
    },
  };

  const allReadOnly = [...grant.accounts.values()].every((mode) => readOnlyFor(mode));
  return ok({ principal: grant.principal, service: audited, readOnly: allReadOnly });
};

type EvaluationOutcome =
  | { readonly ok: true; readonly value: AccessGranted }
  | { readonly ok: false; readonly error: AccessRefusal; readonly countBadCredential: boolean };

/**
 * Creates the Streamable HTTP access gate (D46–D52, I6, I7): enforces per-client and per-Principal rate limits,
 * bad-credential lockouts (excluding missing-auth discovery probes), ordered Auth Providers, per-Principal Grants,
 * and redacted `stderr` audit logging for tools, Task Resources, and throttled HTTP refusals.
 */
export const createAccessGate = (deps: AccessGateDeps): AccessGate => {
  const windows = new Map<string, RateWindow>();
  const badCredentials = new Map<string, RateWindow>();
  const badCredentialLimit: RateLimit = { requests: MAX_BAD_CREDENTIALS_PER_MINUTE, windowMs: 60_000 };

  const admit = (key: string, limit: RateLimit | undefined): AccessRefusal | undefined => {
    if (limit === undefined) return undefined;
    const nowMs = deps.now().getTime();
    const taken = takeRequest(windows.get(key), limit, nowMs);
    if (!taken.ok) {
      return {
        status: 429,
        message: 'Too many requests',
        retryAfterSeconds: taken.error.retryAfterSeconds,
      };
    }
    rememberBounded(windows, key, taken.value, MAX_TRACKED_KEYS);
    return undefined;
  };

  const tooManyBad = (client: string, recordFailure: boolean): boolean => {
    const nowMs = deps.now().getTime();
    const current = badCredentials.get(client);
    const live =
      current !== undefined && nowMs - current.startedAtMs < badCredentialLimit.windowMs ? current : undefined;
    if (!recordFailure) return live !== undefined && live.count >= badCredentialLimit.requests;
    const taken = takeRequest(live, badCredentialLimit, nowMs);
    if (taken.ok) rememberBounded(badCredentials, client, taken.value, MAX_TRACKED_KEYS);
    return false;
  };

  let logWindowStartMs = 0;
  let loggedInWindow = 0;
  let suppressedInWindow = 0;

  const logRefusal = (client: string, refusal: AccessRefusal): void => {
    const now = deps.now();
    if (now.getTime() - logWindowStartMs >= 60_000) {
      if (suppressedInWindow > 0) {
        deps.audit(`audit refused-summary at=${now.toISOString()} more=${suppressedInWindow}`);
      }
      logWindowStartMs = now.getTime();
      loggedInWindow = 0;
      suppressedInWindow = 0;
    }
    if (loggedInWindow >= MAX_REFUSAL_LOG_LINES_PER_MINUTE) {
      suppressedInWindow++;
      return;
    }
    loggedInWindow++;
    const safeReason = redactSecrets(refusal.message);
    deps.audit(
      `audit refused at=${now.toISOString()} status=${refusal.status} client=${JSON.stringify(client)} reason=${JSON.stringify(safeReason)}`,
    );
  };

  const evaluateRequest = async (request: AuthRequest, client: string): Promise<EvaluationOutcome> => {
    const challenge = deps.wwwAuthenticate !== undefined ? { wwwAuthenticate: deps.wwwAuthenticate } : {};
    const busyClient = admit(client, deps.limits?.client);
    if (busyClient !== undefined) return { ok: false, error: busyClient, countBadCredential: false };
    if (deps.limits !== undefined && tooManyBad(client, false)) {
      return {
        ok: false,
        error: { status: 429, message: 'Too many refused credentials', retryAfterSeconds: 60 },
        countBadCredential: false,
      };
    }

    const authOutcome = await authenticateRequest(request, deps.providers);
    switch (authOutcome.kind) {
      case 'not-mine':
        // Missing-auth discovery probe (401 with WWW-Authenticate): never counts toward bad-credential lockout (D51).
        return {
          ok: false,
          error: { status: 401, message: 'Unauthorized: no credentials this server accepts', ...challenge },
          countBadCredential: false,
        };
      case 'rejected':
        switch (authOutcome.code) {
          case 'unavailable':
            return {
              ok: false,
              error: {
                status: 503,
                message: `Unavailable: ${redactSecrets(authOutcome.reason)}`,
                retryAfterSeconds: 30,
              },
              countBadCredential: false,
            };
          case 'invalid':
            return {
              ok: false,
              error: {
                status: 401,
                message: `Unauthorized: ${redactSecrets(authOutcome.reason)}`,
                ...(deps.wwwAuthenticate !== undefined
                  ? { wwwAuthenticate: `${deps.wwwAuthenticate}, error="invalid_token"` }
                  : {}),
              },
              countBadCredential: true,
            };
          default:
            return authOutcome.code satisfies never;
        }
      case 'authenticated': {
        const grant = grantFor(deps.policy, authOutcome.principal);
        if (!grant.ok) {
          return {
            ok: false,
            error: { status: 403, message: `Forbidden: ${grant.error.message}` },
            countBadCredential: false,
          };
        }
        const busy = admit(
          `principal:${authOutcome.principal.provider}:${authOutcome.principal.subject}`,
          deps.limits?.principal,
        );
        if (busy !== undefined) return { ok: false, error: busy, countBadCredential: false };
        const granted = serviceForGrant(deps, grant.value);
        if (!granted.ok) return { ok: false, error: granted.error, countBadCredential: false };
        return { ok: true, value: granted.value };
      }
      default:
        return authOutcome satisfies never;
    }
  };

  return {
    checkClientLimit: (request: AuthRequest): AccessRefusal | undefined => {
      const client = clientKey(request);
      const refusal = admit(client, deps.limits?.client);
      if (refusal !== undefined) logRefusal(client, refusal);
      return refusal;
    },
    authorize: async (request: AuthRequest): Promise<Result<AccessGranted, AccessRefusal>> => {
      const client = clientKey(request);
      const evaluated = await evaluateRequest(request, client);
      if (!evaluated.ok) {
        if (evaluated.countBadCredential) tooManyBad(client, true);
        logRefusal(client, evaluated.error);
        return err(evaluated.error);
      }
      return ok(evaluated.value);
    },
  };
};
