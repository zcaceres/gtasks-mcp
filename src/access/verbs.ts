import { z } from 'zod';
import { err, ok, type Result } from '../shared/types.ts';
import type {
  AccessError,
  AccessPolicy,
  AccessRule,
  AuthOutcome,
  AuthRequest,
  Grant,
  GrantMode,
  Principal,
  RateLimit,
  RateWindow,
} from './nouns.ts';

/** The identity headers `tailscale serve` adds for a request from a user's device (D47). */
const TAILSCALE_LOGIN_HEADER = 'tailscale-user-login';
const TAILSCALE_NAME_HEADER = 'tailscale-user-name';

/**
 * The Tailscale Auth Provider (D47). Its identity headers are trusted only on the unix socket, which only
 * `tailscale serve` and the owner's own processes can open; on TCP they could be forged by any local process, so a
 * request carrying them there is rejected outright.
 */
export const authenticateTailscale = (request: AuthRequest): AuthOutcome => {
  const login = request.headers[TAILSCALE_LOGIN_HEADER]?.trim();
  if (login === undefined || login.length === 0) return { kind: 'not-mine' };
  if (request.listener !== 'unix') {
    return {
      kind: 'rejected',
      reason: 'Tailscale identity headers are only accepted on the unix socket',
      code: 'invalid',
    };
  }
  const name = request.headers[TAILSCALE_NAME_HEADER]?.trim();
  return {
    kind: 'authenticated',
    principal: {
      provider: 'tailscale',
      subject: login,
      ...(name !== undefined && name.length > 0 ? { display: name } : {}),
    },
  };
};

/**
 * Runs the Auth Providers in order (D46): the first that authenticates or rejects decides; when none does, the
 * request is unauthenticated.
 */
export const firstAuthOutcome = (outcomes: readonly AuthOutcome[]): AuthOutcome =>
  outcomes.find((outcome) => outcome.kind !== 'not-mine') ?? { kind: 'not-mine' };

const modeSchema = z.enum(['read-only', 'read-write']);

const issuerSchema = z
  .object({
    issuer: z.string().url(),
    resource: z.string().url(),
    audiences: z.array(z.string().min(1)).optional(),
    jwksUri: z.string().url().optional(),
    subjectClaim: z.enum(['sub', 'email']).optional(),
    tokenCheck: z.enum(['jwt', 'google-tokeninfo', 'introspection']).optional(),
    scopes: z.array(z.string().regex(/^[\x21\x23-\x5b\x5d-\x7e]+$/)).optional(),
    introspectionEndpoint: z.string().url().optional(),
    introspectionClientId: z.string().min(1).optional(),
    introspectionClientSecretFile: z.string().min(1).optional(),
    offlineAccess: z.boolean().optional(),
  })
  .strict();

const policySchema = z
  .object({
    providers: z
      .object({
        tailscale: z.boolean().optional(),
        oauth: z.union([issuerSchema, z.array(issuerSchema)]).optional(),
      })
      .strict(),
    principals: z.array(
      z
        .object({
          provider: z.enum(['tailscale', 'oauth', 'local']),
          subject: z.string().trim().min(1),
          accounts: z.record(z.string(), modeSchema),
          defaultAccount: z.string().optional(),
        })
        .strict(),
    ),
  })
  .strict();

const invalid = (message: string): AccessError => ({
  code: 'invalid_policy',
  message: `Invalid access policy: ${message}`,
});

/**
 * Parses the Access Policy file (D48). `isAccountName` is the Account name rule, passed in so this context does not
 * restate it. A Principal listed twice, an empty or unknown default Account, or a malformed name is refused.
 */
export const parseAccessPolicy = (
  raw: string,
  isAccountName: (name: string) => boolean,
): Result<AccessPolicy, AccessError> => {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return err(invalid('not valid JSON'));
  }
  const parsed = policySchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return err(invalid(issue !== undefined ? `${issue.path.join('.') || '(root)'}: ${issue.message}` : 'bad shape'));
  }
  const seen = new Set<string>();
  const rules: AccessRule[] = [];
  for (const entry of parsed.data.principals) {
    const key = `${entry.provider}:${entry.subject}`;
    if (seen.has(key)) return err(invalid(`${key} is listed twice`));
    seen.add(key);
    const accounts = Object.entries(entry.accounts).map(([account, mode]) => ({ account, mode }));
    const bad = accounts.find((a) => !isAccountName(a.account));
    if (bad !== undefined) return err(invalid(`${key}: "${bad.account}" is not an account name`));
    const first = accounts[0];
    if (first === undefined) return err(invalid(`${key} has no accounts`));
    const defaultAccount = entry.defaultAccount ?? first.account;
    if (!accounts.some((a) => a.account === defaultAccount)) {
      return err(invalid(`${key}: defaultAccount "${defaultAccount}" is not one of its accounts`));
    }
    rules.push({ provider: entry.provider, subject: entry.subject, accounts, defaultAccount });
  }
  const rawOAuth = parsed.data.providers.oauth;
  const issuers = rawOAuth === undefined ? [] : Array.isArray(rawOAuth) ? rawOAuth : [rawOAuth];
  const oauth = issuers.map((entry) => ({
    issuer: entry.issuer,
    resource: entry.resource,
    ...(entry.audiences !== undefined ? { audiences: entry.audiences } : {}),
    ...(entry.jwksUri !== undefined ? { jwksUri: entry.jwksUri } : {}),
    ...(entry.tokenCheck !== undefined ? { tokenCheck: entry.tokenCheck } : {}),
    ...(entry.scopes !== undefined ? { scopes: entry.scopes } : {}),
    ...(entry.introspectionEndpoint !== undefined ? { introspectionEndpoint: entry.introspectionEndpoint } : {}),
    ...(entry.introspectionClientId !== undefined ? { introspectionClientId: entry.introspectionClientId } : {}),
    ...(entry.introspectionClientSecretFile !== undefined
      ? { introspectionClientSecretFile: entry.introspectionClientSecretFile }
      : {}),
    ...(entry.offlineAccess === true ? { offlineAccess: true } : {}),
    subjectClaim: entry.subjectClaim ?? 'email',
  }));
  if (oauth.filter((entry) => entry.offlineAccess === true).length > 1) {
    return err(invalid('only one issuer may use offlineAccess: this server can stand in for one authorization server'));
  }
  const google = oauth.find((entry) => entry.tokenCheck === 'google-tokeninfo' && (entry.audiences ?? []).length === 0);
  if (google !== undefined) {
    return err(invalid(`${google.issuer}: google-tokeninfo needs your OAuth client id in "audiences"`));
  }
  if (oauth.filter((entry) => entry.tokenCheck === 'introspection').length > 1) {
    return err(invalid('only one issuer may use introspection: opaque tokens do not say which issuer made them'));
  }
  const loneSecret = oauth.find(
    (entry) => (entry.introspectionClientId === undefined) !== (entry.introspectionClientSecretFile === undefined),
  );
  if (loneSecret !== undefined) {
    return err(invalid(`${loneSecret.issuer}: introspectionClientId and introspectionClientSecretFile go together`));
  }
  const resources = new Set(oauth.map((entry) => entry.resource));
  if (resources.size > 1) return err(invalid('every OAuth issuer must name the same resource URL'));
  if (new Set(oauth.map((entry) => entry.issuer)).size < oauth.length) {
    return err(invalid('an OAuth issuer is listed twice'));
  }
  return ok({ tailscale: parsed.data.providers.tailscale === true, oauth, rules });
};

/** What a Principal may do under the Access Policy (D48); a Principal with no rule is refused. */
export const grantFor = (policy: AccessPolicy, principal: Principal): Result<Grant, AccessError> => {
  const rule = policy.rules.find((r) => r.provider === principal.provider && r.subject === principal.subject);
  if (rule === undefined) {
    return err({
      code: 'forbidden',
      message: `${principal.provider} user ${principal.subject} has no access to this server`,
    });
  }
  return ok({
    principal,
    accounts: new Map(rule.accounts.map((a) => [a.account, a.mode])),
    defaultAccount: rule.defaultAccount,
  });
};

/**
 * Picks the Account a call acts as (D48): the one it names, which must be granted, or the Grant's default. Its mode
 * is the Grant's; the caller lowers it further for global read-only and credential scope (D30).
 */
export const authorizeAccount = (
  grant: Grant,
  requested: string | undefined,
): Result<{ readonly account: string; readonly mode: GrantMode }, AccessError> => {
  const account = requested ?? grant.defaultAccount;
  const mode = grant.accounts.get(account);
  if (mode === undefined) {
    return err({
      code: 'forbidden',
      message: `Account "${account}" is not available to you. Yours: ${[...grant.accounts.keys()].join(', ')}`,
    });
  }
  return ok({ account, mode });
};

/**
 * Counts one request against a key's window (D56): the window's new count, or how many seconds until the key may try
 * again.
 */
export const takeRequest = (
  window: RateWindow | undefined,
  limit: RateLimit,
  nowMs: number,
): Result<RateWindow, { readonly retryAfterSeconds: number }> => {
  const current = window !== undefined && nowMs - window.startedAtMs < limit.windowMs ? window : undefined;
  if (current === undefined) return ok({ startedAtMs: nowMs, count: 1 });
  if (current.count >= limit.requests) {
    return err({ retryAfterSeconds: Math.max(1, Math.ceil((current.startedAtMs + limit.windowMs - nowMs) / 1000)) });
  }
  return ok({ startedAtMs: current.startedAtMs, count: current.count + 1 });
};
