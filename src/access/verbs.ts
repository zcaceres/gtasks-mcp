import { z } from 'zod';
import { type AccessMode, err, ok, type Result } from '../shared/types.ts';
import type {
  AccessError,
  AccessPolicy,
  AccessRule,
  AuthOutcome,
  AuthProviderName,
  AuthRequest,
  Grant,
  Principal,
  RateLimit,
  RateWindow,
} from './nouns.ts';
import type { AuthProvider } from './ports.ts';

const TAILSCALE_LOGIN_HEADER = 'tailscale-user-login';
const TAILSCALE_NAME_HEADER = 'tailscale-user-name';

/**
 * Tailscale Auth Provider (D47, I7). Identity headers are trusted only on a unix socket (`--socket`); receiving them
 * over TCP is rejected outright so no local process can forge them.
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

/** Returns the first non-`not-mine` outcome from a list of Auth Provider outcomes (D47). */
export const firstAuthOutcome = (outcomes: readonly AuthOutcome[]): AuthOutcome =>
  outcomes.find((outcome) => outcome.kind !== 'not-mine') ?? { kind: 'not-mine' };

/**
 * Runs enabled Auth Providers in order: the first provider to authenticate or reject decides; if none matches,
 * returns `not-mine` (D47).
 */
export const authenticateRequest = async (
  request: AuthRequest,
  providers: readonly AuthProvider[],
): Promise<AuthOutcome> => {
  for (const provider of providers) {
    const outcome = await provider(request);
    if (outcome.kind !== 'not-mine') return outcome;
  }
  return { kind: 'not-mine' };
};

const accessModeSchema = z.enum(['read-only', 'read-write']);

const issuerSchema = z
  .object({
    issuer: z.url(),
    resource: z.url(),
    audiences: z.array(z.string().min(1)).optional(),
    jwksUri: z.url().optional(),
    subjectClaim: z.enum(['sub', 'email']).optional(),
    tokenCheck: z.enum(['jwt', 'google-tokeninfo', 'introspection']).optional(),
    scopes: z.array(z.string().regex(/^[\x21\x23-\x5b\x5d-\x7e]+$/)).optional(),
    introspectionEndpoint: z.url().optional(),
    introspectionClientId: z.string().min(1).optional(),
    introspectionClientSecretFile: z.string().min(1).optional(),
    offlineAccess: z.boolean().optional(),
    allowUnverifiedEmail: z.boolean().optional(),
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
          provider: z.enum(['tailscale', 'oauth']),
          subject: z.string().trim().min(1),
          accounts: z.record(z.string(), accessModeSchema),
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
 * Normalizes a Principal subject for matching (D48): OAuth email subjects match case-insensitively while opaque `sub`
 * subjects and Tailscale logins keep exact casing unless an email issuer governs the subject.
 */
const normalizeSubjectForPolicy = (
  provider: AuthProviderName,
  subject: string,
  oauthHasEmailIssuer: boolean,
  oauthHasOnlyEmailIssuers: boolean,
): string => {
  const trimmed = subject.trim();
  if (provider === 'oauth' && (oauthHasOnlyEmailIssuers || (oauthHasEmailIssuer && trimmed.includes('@')))) {
    return trimmed.toLowerCase();
  }
  return trimmed;
};

/**
 * Parses and validates an Access Policy JSON document (D46, D48, D49). `isAccountName` is passed in so this bounded
 * context stays isolated from `src/auth/`.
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
    ...(entry.allowUnverifiedEmail === true ? { allowUnverifiedEmail: true } : {}),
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

  const oauthHasEmailIssuer = oauth.length === 0 || oauth.some((entry) => entry.subjectClaim === 'email');
  const oauthHasOnlyEmailIssuers = oauth.length > 0 && oauth.every((entry) => entry.subjectClaim === 'email');

  const seen = new Set<string>();
  const rules: AccessRule[] = [];
  for (const entry of parsed.data.principals) {
    const normalizedSubject = normalizeSubjectForPolicy(
      entry.provider,
      entry.subject,
      oauthHasEmailIssuer,
      oauthHasOnlyEmailIssuers,
    );
    const key = `${entry.provider}:${normalizedSubject}`;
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
    rules.push({ provider: entry.provider, subject: normalizedSubject, accounts, defaultAccount });
  }

  return ok({ tailscale: parsed.data.providers.tailscale === true, oauth, rules });
};

/** Resolves a Principal's Grant under the Access Policy, refusing unmapped Principals (D46, D48, I7). */
export const grantFor = (policy: AccessPolicy, principal: Principal): Result<Grant, AccessError> => {
  const oauthHasEmailIssuer = policy.oauth.length === 0 || policy.oauth.some((entry) => entry.subjectClaim === 'email');
  const oauthHasOnlyEmailIssuers =
    policy.oauth.length > 0 && policy.oauth.every((entry) => entry.subjectClaim === 'email');
  const normalizedSubject = normalizeSubjectForPolicy(
    principal.provider,
    principal.subject,
    oauthHasEmailIssuer,
    oauthHasOnlyEmailIssuers,
  );
  const rule = policy.rules.find((r) => r.provider === principal.provider && r.subject === normalizedSubject);
  if (rule === undefined) {
    return err({
      code: 'forbidden',
      message: `${principal.provider} user ${principal.subject} has no access to this server`,
    });
  }
  return ok({
    principal: { ...principal, subject: normalizedSubject },
    accounts: new Map(rule.accounts.map((a) => [a.account, a.mode])),
    defaultAccount: rule.defaultAccount,
  });
};

/**
 * Resolves the Account a call acts as under a Grant (explicitly requested or `defaultAccount`) and its granted Access
 * Mode, refusing ungranted Accounts locally before any Google Tasks API call (D46, I7).
 */
export const authorizeAccount = (
  grant: Grant,
  requested: string | undefined,
): Result<{ readonly account: string; readonly mode: AccessMode }, AccessError> => {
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

/** Counts one request against a key's fixed rate-limit window (D51). */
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
