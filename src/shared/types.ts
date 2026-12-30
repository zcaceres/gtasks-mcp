/** What a verb or a port returns instead of throwing. */
export type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const err = <E>(error: E): Result<never, E> => ({ ok: false, error });

/**
 * A value of `T` that is also known to be a `Kind`, so one kind can't be passed for another:
 * `Nominal<string, 'TaskListId'>` is a string, but a plain string isn't a `TaskListId`.
 */
export type Nominal<T, Kind extends string> = T & { readonly __nominal: Kind };

export type TaskListId = Nominal<string, 'TaskListId'>;
export const TaskListId = (id: string): TaskListId => id as TaskListId;

export type TaskId = Nominal<string, 'TaskId'>;
export const TaskId = (id: string): TaskId => id as TaskId;

/** Access Mode for a Google Account or global server restriction (D30, D46, I1, I7). */
export type AccessMode = 'read-only' | 'read-write';

/** Upstream Google Tasks REST transport failure returned by integration ports (D19). */
export type GTasksApiError =
  | { readonly kind: 'auth'; readonly message: string }
  | { readonly kind: 'http'; readonly status: number; readonly message: string }
  | { readonly kind: 'timeout'; readonly message: string }
  | { readonly kind: 'network'; readonly message: string }
  | { readonly kind: 'parse'; readonly message: string }
  /** Not sent: the caller's own time limit had passed before this call (D44). */
  | { readonly kind: 'time_limit'; readonly message: string };
