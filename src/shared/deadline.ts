import { AsyncLocalStorage } from 'node:async_hooks';

const callDeadlineStorage = new AsyncLocalStorage<number>();

/**
 * Runs `fn` with an active per-call wall-clock deadline (`epoch ms`) visible to downstream REST retries (D44).
 */
export const runWithCallDeadline = <T>(deadlineAtMs: number, fn: () => Promise<T>): Promise<T> =>
  callDeadlineStorage.run(deadlineAtMs, fn);

/** Returns the active per-call deadline (`epoch ms`) if running inside `runWithCallDeadline` (D44). */
export const getActiveCallDeadlineMs = (): number | undefined => callDeadlineStorage.getStore();
