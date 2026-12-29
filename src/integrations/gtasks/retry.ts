import type { GoogleErrorBody } from './wire.ts';

/** Retry policy for transient Google Tasks API failures (D36). */
export const GOOGLE_TASKS_MAX_RETRIES = 3;
export const GOOGLE_TASKS_RETRY_BASE_DELAY_MS = 500;
export const GOOGLE_TASKS_RETRY_MAX_DELAY_MS = 8_000;
export const GOOGLE_TASKS_RETRY_AFTER_CAP_MS = 30_000;

const RATE_LIMIT_REASONS: ReadonlySet<string> = new Set(['rateLimitExceeded', 'userRateLimitExceeded']);

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/** What a failed attempt was, as far as the retry policy cares (D36). */
export type AttemptFailure =
  | { readonly kind: 'rate-limited'; readonly retryAfterMs?: number }
  | { readonly kind: 'server-error' }
  | { readonly kind: 'network' }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'final' };

/**
 * Whether a failed attempt may be retried (D36): rate limits for every method (Google rejected the request before
 * acting on it); 5xx and network failures only for GET, PATCH and DELETE (repeating them is safe); timeouts only for
 * GET. POST (create, move, clear) is never retried after it may have reached Google.
 */
export const isRetryableAttempt = (method: HttpMethod, failure: AttemptFailure): boolean => {
  switch (failure.kind) {
    case 'rate-limited':
      return true;
    case 'server-error':
    case 'network':
      return method !== 'POST';
    case 'timeout':
      return method === 'GET';
    case 'final':
      return false;
    default:
      return failure satisfies never;
  }
};

/** Delay before retry number `retry` (0-based): Retry-After when given (capped), else full-jitter exponential backoff (D36). */
export const retryDelayMs = (retry: number, failure: AttemptFailure, random: number): number => {
  if (failure.kind === 'rate-limited' && failure.retryAfterMs !== undefined) {
    return Math.min(Math.max(failure.retryAfterMs, 0), GOOGLE_TASKS_RETRY_AFTER_CAP_MS);
  }
  const ceiling = Math.min(GOOGLE_TASKS_RETRY_MAX_DELAY_MS, GOOGLE_TASKS_RETRY_BASE_DELAY_MS * 2 ** retry);
  return Math.floor(random * ceiling);
};

/** Parses a Retry-After header (delta-seconds or HTTP-date) relative to `nowMs`. */
export const parseRetryAfterMs = (header: string | null, nowMs: number): number | undefined => {
  if (header === null) return undefined;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return undefined;
  return Math.max(at - nowMs, 0);
};

export const classifyHttpFailure = (
  status: number,
  body: GoogleErrorBody | undefined,
  retryAfterMs: number | undefined,
): AttemptFailure => {
  const rateLimitedBy403 =
    status === 403 &&
    (body?.error?.status === 'RESOURCE_EXHAUSTED' ||
      (body?.error?.errors ?? []).some((e) => e.reason !== undefined && RATE_LIMIT_REASONS.has(e.reason)));
  if (status === 429 || rateLimitedBy403) {
    return { kind: 'rate-limited', ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) };
  }
  if (status >= 500 && status <= 599) return { kind: 'server-error' };
  return { kind: 'final' };
};
