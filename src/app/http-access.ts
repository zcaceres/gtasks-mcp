import type { AccessPolicy, AuthRequest, Grant, Principal, RateLimit, RateWindow } from '../access/nouns.ts';
import type { AuthenticateRequest } from '../access/ports.ts';
import { auditLine, grantedAccounts } from '../access/queries.ts';
import { authorizeAccount, grantFor, takeRequest } from '../access/verbs.ts';
import type { McpToolResult } from '../mcp/nouns.ts';
import type { McpService } from '../mcp/ports.ts';
import { err, ok, type Result } from '../shared/types.ts';
import type { McpAccounts } from './mcp-service.ts';

/** Why an HTTP request was turned away before reaching MCP (D46, D48). */
export type AccessRefusal = {
  readonly status: 401 | 403 | 429 | 503;
  readonly message: string;
  readonly wwwAuthenticate?: string;
  readonly retryAfterSeconds?: number;
};

/** How many request windows are kept before expired ones are dropped, so the table cannot grow without bound. */
const MAX_TRACKED_KEYS = 10_000;
/** Refused credentials an address may send per minute before it is refused without checking (D59). */
export const MAX_BAD_CREDENTIALS_PER_MINUTE = 10;
/** At most this many refused-request log lines a minute; the rest are counted and summed up (D59). */
export const MAX_REFUSAL_LOG_LINES_PER_MINUTE = 30;

/** Stores `value` under `key`, dropping the oldest entries past `max`, so a table never grows without bound. */
const rememberBounded = <V>(table: Map<string, V>, key: string, value: V, max: number): void => {
  table.delete(key);
  table.set(key, value);
  while (table.size > max) {
    const oldest = table.keys().next();
    if (oldest.done === true) break;
    table.delete(oldest.value);
  }
};

/** The first four groups of an IPv6 address, `::` expanded (D59). */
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

/** What an allowed request gets: a service acting for its Principal, and whether every Account it may use is read-only. */
export type AccessGranted = {
  readonly principal: Principal;
  readonly service: McpService;
  readonly readOnly: boolean;
};

export type AccessGateDeps = {
  readonly policy: AccessPolicy;
  /** The Auth Providers, asked in order (D46). */
  readonly providers: readonly AuthenticateRequest[];
  /** A service acting as one Account; `readOnly` already folds in the server's own read-only setting (D30). */
  readonly serviceFor: (
    account: string,
    options: { readonly readOnly: boolean; readonly accounts?: McpAccounts },
  ) => McpService;
  /** The Accounts with stored credentials (D43). */
  readonly storedAccounts: () => Promise<Result<readonly string[], string>>;
  readonly serverReadOnly: boolean;
  /** Sent on 401 when a provider can tell clients how to authenticate (OAuth, D49). */
  readonly wwwAuthenticate?: string;
  readonly audit: (line: string) => void;
  readonly now: () => Date;
  /** Per client address (before authentication) and per Principal (after) (D56); unlimited when left out. */
  readonly limits?: { readonly client: RateLimit; readonly principal: RateLimit };
};

/**
 * The address a request came from (D56): on the unix socket, `X-Forwarded-For`, which `tailscale serve` sets
 * (overwriting any the client sent); otherwise the one local listener.
 */
const clientKey = (request: AuthRequest): string => {
  const forwarded = request.headers['x-forwarded-for']?.split(',')[0]?.trim();
  if (request.listener !== 'unix' || forwarded === undefined || forwarded.length === 0) {
    return `listener:${request.listener}`;
  }
  // One IPv6 user usually holds a whole /64: count it as one address, or rotating within it escapes the limit (D59).
  return forwarded.includes(':') ? `addr6:${ipv6Prefix64(forwarded)}` : `addr:${forwarded}`;
};

const accountArg = (rawArgs: unknown): string | undefined =>
  typeof rawArgs === 'object' && rawArgs !== null && 'account' in rawArgs && typeof rawArgs.account === 'string'
    ? rawArgs.account.trim().toLowerCase()
    : undefined;

/** The service a Grant gets (D48): its default Account, its other Accounts by name, each at its granted mode. */
const serviceForGrant = (deps: AccessGateDeps, grant: Grant): Result<AccessGranted, AccessRefusal> => {
  const own = authorizeAccount(grant, undefined);
  if (!own.ok) return err({ status: 403, message: own.error.message });
  const readOnlyFor = (mode: string): boolean => deps.serverReadOnly || mode === 'read-only';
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
  const audited: McpService = {
    ...base,
    callTool: async (name: string, rawArgs: unknown): Promise<McpToolResult> => {
      const requested = accountArg(rawArgs);
      const allowed = authorizeAccount(grant, requested);
      const result = await base.callTool(name, rawArgs);
      deps.audit(
        auditLine({
          at: deps.now(),
          principal: grant.principal,
          tool: name,
          account: requested ?? grant.defaultAccount,
          mode: allowed.ok ? allowed.value.mode : 'none',
          outcome: !allowed.ok ? 'refused' : result.isError ? 'error' : 'ok',
        }),
      );
      return result;
    },
  };
  const allReadOnly = [...grant.accounts.values()].every((mode) => readOnlyFor(mode));
  return ok({ principal: grant.principal, service: audited, readOnly: allReadOnly });
};

/**
 * The HTTP access gate (D46, D48): asks the Auth Providers in order until one decides, maps the Principal to its
 * Grant, and hands back a service that acts only within it. No Principal is a 401; a Principal with no rule is a 403.
 */
export const createAccessGate = (deps: AccessGateDeps) => {
  const windows = new Map<string, RateWindow>();
  const badCredentials = new Map<string, RateWindow>();
  const badCredentialLimit: RateLimit = { requests: MAX_BAD_CREDENTIALS_PER_MINUTE, windowMs: 60_000 };
  /** Counts a request for `key` (D56); a refusal says when to retry. */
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
    // A hard cap, oldest first: many addresses can neither grow the table nor slow each request (D59).
    rememberBounded(windows, key, taken.value, MAX_TRACKED_KEYS);
    return undefined;
  };

  /** Whether `client` has sent too many refused credentials this minute (D59); one more is counted when `count`. */
  const tooManyBad = (client: string, count: boolean): boolean => {
    const nowMs = deps.now().getTime();
    const current = badCredentials.get(client);
    const live =
      current !== undefined && nowMs - current.startedAtMs < badCredentialLimit.windowMs ? current : undefined;
    if (!count) return live !== undefined && live.count >= badCredentialLimit.requests;
    const taken = takeRequest(live, badCredentialLimit, nowMs);
    if (taken.ok) rememberBounded(badCredentials, client, taken.value, MAX_TRACKED_KEYS);
    return false;
  };

  let logWindowStartMs = 0;
  let loggedInWindow = 0;
  let suppressedInWindow = 0;
  /** One audit line per refused request, throttled (D59): when, from where, and why; never a credential. */
  const logRefusal = (client: string, refusal: AccessRefusal): void => {
    const now = deps.now();
    if (now.getTime() - logWindowStartMs >= 60_000) {
      if (suppressedInWindow > 0)
        deps.audit(`audit refused-summary at=${now.toISOString()} more=${suppressedInWindow}`);
      logWindowStartMs = now.getTime();
      loggedInWindow = 0;
      suppressedInWindow = 0;
    }
    if (loggedInWindow >= MAX_REFUSAL_LOG_LINES_PER_MINUTE) {
      suppressedInWindow++;
      return;
    }
    loggedInWindow++;
    deps.audit(
      `audit refused at=${now.toISOString()} status=${refusal.status} client=${JSON.stringify(client)} reason=${JSON.stringify(refusal.message)}`,
    );
  };

  return async (request: AuthRequest): Promise<Result<AccessGranted, AccessRefusal>> => {
    const client = clientKey(request);
    const decided = await decide(request, client);
    if (!decided.ok) {
      if (decided.error.status === 401 || decided.error.status === 403) tooManyBad(client, true);
      logRefusal(client, decided.error);
    }
    return decided;
  };

  async function decide(request: AuthRequest, client: string): Promise<Result<AccessGranted, AccessRefusal>> {
    const challenge = deps.wwwAuthenticate !== undefined ? { wwwAuthenticate: deps.wwwAuthenticate } : {};
    const busyClient = admit(client, deps.limits?.client);
    if (busyClient !== undefined) return err(busyClient);
    // Guessing credentials costs a call to the issuer each time: stop an address that keeps getting them wrong (D59).
    if (deps.limits !== undefined && tooManyBad(client, false)) {
      return err({ status: 429, message: 'Too many refused credentials', retryAfterSeconds: 60 });
    }
    for (const provider of deps.providers) {
      const outcome = await provider(request);
      switch (outcome.kind) {
        case 'not-mine':
          continue;
        case 'rejected':
          switch (outcome.code) {
            case 'unavailable':
              return err({ status: 503, message: `Unavailable: ${outcome.reason}`, retryAfterSeconds: 30 });
            case 'invalid':
              return err({
                status: 401,
                message: `Unauthorized: ${outcome.reason}`,
                ...(deps.wwwAuthenticate !== undefined
                  ? { wwwAuthenticate: `${deps.wwwAuthenticate}, error="invalid_token"` }
                  : {}),
              });
            default:
              return outcome.code satisfies never;
          }
        case 'authenticated': {
          const grant = grantFor(deps.policy, outcome.principal);
          if (!grant.ok) return err({ status: 403, message: `Forbidden: ${grant.error.message}` });
          const busy = admit(
            `principal:${outcome.principal.provider}:${outcome.principal.subject}`,
            deps.limits?.principal,
          );
          if (busy !== undefined) return err(busy);
          return serviceForGrant(deps, grant.value);
        }
        default:
          return outcome satisfies never;
      }
    }
    return err({ status: 401, message: 'Unauthorized: no credentials this server accepts', ...challenge });
  }
};
