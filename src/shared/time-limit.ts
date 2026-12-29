import { AsyncLocalStorage } from 'node:async_hooks';

const callTimeLimitStorage = new AsyncLocalStorage<number>();

/**
 * Runs `fn` with an active per-call wall-clock time limit (`epoch ms`) visible to downstream REST retries (D44).
 */
export const runWithCallTimeLimit = <T>(timeLimitAtMs: number, fn: () => Promise<T>): Promise<T> =>
  callTimeLimitStorage.run(timeLimitAtMs, fn);

/** Returns the active per-call time limit (`epoch ms`) if running inside `runWithCallTimeLimit` (D44). */
export const getActiveCallTimeLimitMs = (): number | undefined => callTimeLimitStorage.getStore();
