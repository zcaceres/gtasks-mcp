/**
 * Access bounded context: Streamable HTTP Auth Providers, Principals, Access Policies, Grants, rate windows, and
 * audit lines (D46–D52, I7). Pure domain types with zero cross-context imports.
 */
import type { AccessMode } from '../shared/types.ts';

/** Supported Streamable HTTP Auth Providers (D46, D47, D48). */
export type AuthProviderName = 'tailscale' | 'oauth';

/** Someone an Auth Provider has authenticated, named by provider and provider-scoped subject (D47, D48). */
export type Principal = {
  readonly provider: AuthProviderName;
  readonly subject: string;
  readonly display?: string;
};

/** Listener type for an HTTP request: only a unix socket can carry trusted Tailscale identity headers (D47, I7). */
export type Listener = 'tcp' | 'unix';

/** What an Auth Provider inspects on an incoming HTTP request (D47). Header names are lowercase. */
export type AuthRequest = {
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly listener: Listener;
};

/**
 * Result of asking an Auth Provider about a request (D47): an authenticated Principal, `not-mine` (ask the next
 * provider), or `rejected` (stop immediately and refuse the request).
 */
export type AuthOutcome =
  | { readonly kind: 'authenticated'; readonly principal: Principal }
  | { readonly kind: 'not-mine' }
  | { readonly kind: 'rejected'; readonly reason: string; readonly code: AuthRejection };

/**
 * Why credentials were rejected (D47, D48, D51): `invalid` maps to 401 (`invalid_token`); `unavailable` maps to 503
 * with `Retry-After` so the caller retries rather than re-authenticating.
 */
export type AuthRejection = 'invalid' | 'unavailable';

/** One Principal entry in an Access Policy mapping to one or more Accounts and Access Modes (D46). */
export type AccessRule = {
  readonly provider: AuthProviderName;
  readonly subject: string;
  /** Account name and granted Access Mode, in declaration order; first is default unless `defaultAccount` overrides. */
  readonly accounts: readonly { readonly account: string; readonly mode: AccessMode }[];
  readonly defaultAccount: string;
};

/** OAuth 2.1 resource-server issuer configuration (D48, D49, D50). */
export type OAuthResourceConfig = {
  /** Authorization server issuer URL; tokens must carry it as `iss`. */
  readonly issuer: string;
  /** This MCP endpoint's canonical resource URL; expected in `aud` (RFC 8707). */
  readonly resource: string;
  /** Extra accepted `aud` values (e.g. a Google OAuth client id). */
  readonly audiences?: readonly string[];
  /** Explicit JWKS URI; discovered from issuer metadata when omitted. */
  readonly jwksUri?: string;
  /** Verification mode: `jwt` (default), `google-tokeninfo`, or RFC 7662 `introspection` (D48). */
  readonly tokenCheck?: 'jwt' | 'google-tokeninfo' | 'introspection';
  /** RFC 7662 introspection endpoint; discovered from issuer metadata when omitted (D48). */
  readonly introspectionEndpoint?: string;
  /** Optional client id for RFC 7662 introspection (D48). */
  readonly introspectionClientId?: string;
  /** Path to a file holding the matching introspection client secret, kept out of the policy (D48). */
  readonly introspectionClientSecretFile?: string;
  /** Scopes advertised in RFC 9728 `scopes_supported` (defaults to `openid email` or `openid`). */
  readonly scopes?: readonly string[];
  /**
   * Opt-in RFC 8414 metadata proxy for at most one issuer (D49), appending `access_type=offline&prompt=consent` to
   * `authorization_endpoint` so clients obtain refresh tokens.
   */
  readonly offlineAccess?: boolean;
  /**
   * Explicit per-issuer opt-in allowing omitted `email_verified` claims when `subjectClaim` is `'email'` (e.g. for
   * RFC 7662 servers like `tsidp` that omit `email_verified`). Explicit `false` is still always refused (D48).
   */
  readonly allowUnverifiedEmail?: boolean;
  /** Require `https:` for all configured and discovered issuer/resource/key/introspection URLs (D50). */
  readonly requireHttps?: boolean;
  /** Maximum allowed token lifetime (`exp - iat`, or `exp - now` when `iat` absent on opaque tokens) (D50). */
  readonly maxLifetimeSeconds?: number;
  /** Which claim names the Principal: `'email'` (default) or `'sub'` (D48). */
  readonly subjectClaim: 'sub' | 'email';
};

/** Parsed Access Policy from `GTASKS_ACCESS_FILE` or `<configDir>/access.json` (D46). */
export type AccessPolicy = {
  readonly tailscale: boolean;
  /** Trusted OAuth issuers sharing one resource URL (D48). */
  readonly oauth: readonly OAuthResourceConfig[];
  readonly rules: readonly AccessRule[];
};

/** Resolved authorization for one authenticated Principal (D46, I7). */
export type Grant = {
  readonly principal: Principal;
  readonly accounts: ReadonlyMap<string, AccessMode>;
  readonly defaultAccount: string;
};

export type AccessErrorCode = 'invalid_policy' | 'unauthenticated' | 'forbidden';

export type AccessError = {
  readonly code: AccessErrorCode;
  readonly message: string;
};

/** Fixed-window request rate limit (D51). */
export type RateLimit = {
  readonly requests: number;
  readonly windowMs: number;
};

/** One key's count inside its active window (D51). */
export type RateWindow = {
  readonly startedAtMs: number;
  readonly count: number;
};

/** Per-client-address request limit counted before authentication (D51). */
export const CLIENT_RATE_LIMIT: RateLimit = { requests: 300, windowMs: 60_000 };

/** Per-Principal request limit counted after authentication (D51). */
export const PRINCIPAL_RATE_LIMIT: RateLimit = { requests: 120, windowMs: 60_000 };

/** Maximum OAuth token lifetime under `--public` (D50): 1 hour. */
export const PUBLIC_MAX_TOKEN_LIFETIME_SECONDS = 3600;
