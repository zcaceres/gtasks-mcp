import { err, ok, type Result } from '../shared/types.ts';
import type { Deadline, DueDate, TaskError } from './nouns.ts';

const ISO_DATE_PREFIX_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;
const RFC3339_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

const isValidCalendarDate = (year: number, month: number, day: number): boolean => {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return check.getUTCFullYear() === year && check.getUTCMonth() + 1 === month && check.getUTCDate() === day;
};

const isValidTime = (hour: number, minute: number, second: number): boolean =>
  hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second >= 0 && second <= 59;

const invalidDueDate = (raw: string): Result<DueDate, TaskError> =>
  err({
    code: 'invalid_request',
    message: `Invalid due date "${raw}": expected YYYY-MM-DD or ISO 8601 date`,
  });

/** Parses calendar Due Date (YYYY-MM-DD or ISO 8601 prefix) without local-timezone drift (D10). */
export const parseDueDate = (raw: string): Result<DueDate, TaskError> => {
  const trimmed = raw.trim();
  const match = ISO_DATE_PREFIX_RE.exec(trimmed);
  const yearStr = match?.[1];
  const monthStr = match?.[2];
  const dayStr = match?.[3];
  if (!yearStr || !monthStr || !dayStr) {
    return invalidDueDate(raw);
  }

  const year = Number.parseInt(yearStr, 10);
  const month = Number.parseInt(monthStr, 10);
  const day = Number.parseInt(dayStr, 10);
  if (!isValidCalendarDate(year, month, day)) {
    return invalidDueDate(raw);
  }

  if (match[4] !== undefined && match[5] !== undefined) {
    const hour = Number.parseInt(match[4], 10);
    const minute = Number.parseInt(match[5], 10);
    const second = match[6] !== undefined ? Number.parseInt(match[6], 10) : 0;
    if (!isValidTime(hour, minute, second)) {
      return invalidDueDate(raw);
    }
  }

  return ok(`${yearStr}-${monthStr}-${dayStr}T00:00:00.000Z`);
};

/** Parses a Deadline (YYYY-MM-DD or ISO 8601 prefix) into a calendar date (D41). */
export const parseDeadline = (raw: string): Result<Deadline, TaskError> => {
  const parsed = parseDueDate(raw);
  if (!parsed.ok) {
    return err({ code: 'invalid_request', message: `Invalid deadline "${raw}": expected YYYY-MM-DD or ISO 8601 date` });
  }
  return ok(parsed.value.slice(0, 10));
};

/** Parses a list filter timestamp (date-only or RFC 3339) for Google Tasks API query bounds. */
export const parseFilterTimestamp = (
  raw: string,
  field: string,
  dateOnlyBoundary: 'start' | 'end',
): Result<string, TaskError> => {
  const trimmed = raw.trim();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly?.[1] && dateOnly[2] && dateOnly[3]) {
    const year = Number.parseInt(dateOnly[1], 10);
    const month = Number.parseInt(dateOnly[2], 10);
    const day = Number.parseInt(dateOnly[3], 10);
    if (!isValidCalendarDate(year, month, day)) {
      return err({
        code: 'invalid_request',
        message: `Invalid ${field} timestamp "${raw}": expected YYYY-MM-DD or RFC 3339 timestamp`,
      });
    }
    const suffix = dateOnlyBoundary === 'start' ? 'T00:00:00.000Z' : 'T23:59:59.999Z';
    return ok(`${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}${suffix}`);
  }

  const rfc = RFC3339_RE.exec(trimmed);
  if (rfc?.[1] && rfc[2] && rfc[3] && rfc[4] && rfc[5] && rfc[6]) {
    const year = Number.parseInt(rfc[1], 10);
    const month = Number.parseInt(rfc[2], 10);
    const day = Number.parseInt(rfc[3], 10);
    const hour = Number.parseInt(rfc[4], 10);
    const minute = Number.parseInt(rfc[5], 10);
    const second = Number.parseInt(rfc[6], 10);
    if (isValidCalendarDate(year, month, day) && isValidTime(hour, minute, second)) {
      return ok(trimmed);
    }
  }

  return err({
    code: 'invalid_request',
    message: `Invalid ${field} timestamp "${raw}": expected YYYY-MM-DD or RFC 3339 timestamp`,
  });
};
