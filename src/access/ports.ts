import type { AuthOutcome, AuthRequest } from './nouns.ts';

/**
 * An Auth Provider port (D47, D48): inspects one Streamable HTTP request and yields an authenticated Principal,
 * declines (`not-mine`), or rejects (`rejected`).
 */
export type AuthProvider = (request: AuthRequest) => Promise<AuthOutcome>;
