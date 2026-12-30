/**
 * Returns true when a trimmed id is blank or a "." / ".." path segment a URL would collapse (D18, D22, D34).
 */
export const isDisallowedIdSegment = (trimmed: string): boolean =>
  trimmed.length === 0 || trimmed === '.' || trimmed === '..';

/**
 * Why a trimmed id (task list, task, parent, previous, destination) is refused: blank, or a "." / ".." path
 * segment a URL would collapse (D18, D22, D34). Undefined when it is usable.
 */
export const refuseIdSegment = (
  trimmed: string,
  field: string,
): { readonly code: 'invalid_request'; readonly message: string } | undefined => {
  if (trimmed.length === 0) return { code: 'invalid_request', message: `${field} must not be blank` };
  if (trimmed === '.' || trimmed === '..') {
    return { code: 'invalid_request', message: `${field} must not be "${trimmed}"` };
  }
  return undefined;
};
