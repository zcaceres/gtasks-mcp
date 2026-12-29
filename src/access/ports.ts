import type { AuthOutcome, AuthRequest } from './nouns.ts';

/**
 * An Auth Provider (D46): looks at one HTTP request and says who sent it, or that it has nothing to say. Every
 * mechanism (Tailscale identity headers, OAuth bearer tokens, later others) implements this one type.
 */
export type AuthenticateRequest = (request: AuthRequest) => Promise<AuthOutcome>;
