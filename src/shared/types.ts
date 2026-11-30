/** What a verb or a port returns instead of throwing. */
export type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const err = <E>(error: E): Result<never, E> => ({ ok: false, error });

/**
 * A value of `T` that is also known to be a `Kind`, so one kind can't be passed for another:
 * `Nominal<string, 'OrderId'>` is a string, but a plain string isn't an `OrderId`.
 */
export type Nominal<T, Kind extends string> = T & { readonly __nominal: Kind };

/**
 * Ids, one type per noun in REQUIREMENTS.md → Terminology, each with a constructor of the same name. Make one only where
 * a string is known to be that id: assigned by a mock or an external system, typed into the harness (parsed at the
 * edge), or in fixtures and tests.
 *
 *   export type OrderId = Nominal<string, 'OrderId'>;
 *   export const OrderId = (id: string) => id as OrderId;
 */
