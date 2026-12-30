import { describe, expect, it } from 'bun:test';
import { TaskListId } from '../shared/types.ts';
import { formatTaskListDetail, formatTaskListPage } from './queries.ts';
import {
  mapTaskListApiError,
  resolveTaskListTitle,
  validateCreateTaskListRequest,
  validateDeleteTaskListRequest,
  validateGetTaskListRequest,
  validateListTaskListsRequest,
  validateUpdateTaskListRequest,
} from './verbs.ts';

describe('Task list read validation (TL-1, TL-2, D18)', () => {
  it('defaults maxResults to 20 and accepts valid integer bounds 1..100 with optional pageToken', () => {
    expect(validateListTaskListsRequest({})).toEqual({ ok: true, value: { maxResults: 20 } });
    expect(validateListTaskListsRequest({ maxResults: 1 })).toEqual({ ok: true, value: { maxResults: 1 } });
    expect(validateListTaskListsRequest({ maxResults: 100, pageToken: 'page_2' })).toEqual({
      ok: true,
      value: { maxResults: 100, pageToken: 'page_2' },
    });
  });

  it('refuses invalid maxResults or blank pageToken', () => {
    for (const maxResults of [0, -1, 101, 1.5, Number.NaN]) {
      const res = validateListTaskListsRequest({ maxResults });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.message).toBe('maxResults must be an integer between 1 and 100');
    }

    const blankToken = validateListTaskListsRequest({ pageToken: '   ' });
    expect(blankToken.ok).toBe(false);
    if (!blankToken.ok) expect(blankToken.error.message).toBe('pageToken must not be blank');
  });

  it('validates taskListId for get task list', () => {
    expect(validateGetTaskListRequest({ taskListId: '@default' })).toEqual({
      ok: true,
      value: { taskListId: TaskListId('@default') },
    });
    const blank = validateGetTaskListRequest({ taskListId: '   ' });
    expect(blank.ok).toBe(false);
    if (!blank.ok) expect(blank.error.message).toBe('taskListId must not be blank');
  });
});

describe('Task list upstream error mapping & formatting (TL-1, TL-2, TL-6, D10, D19, I6)', () => {
  it('maps HTTP statuses and timeouts and redacts secrets', () => {
    expect(mapTaskListApiError({ kind: 'http', status: 404, message: 'Not Found' }, 'list_x')).toEqual({
      code: 'not_found',
      message: 'Task list not found: list_x',
    });
    expect(mapTaskListApiError({ kind: 'http', status: 404, message: 'HTTP 404' }, 'list_x')).toEqual({
      code: 'not_found',
      message: 'Task list not found: list_x',
    });
    expect(
      mapTaskListApiError({ kind: 'http', status: 404, message: 'List purged Bearer ya29.secret-404' }, 'list_x'),
    ).toEqual({
      code: 'not_found',
      message: 'List purged Bearer [REDACTED]',
    });
    expect(mapTaskListApiError({ kind: 'http', status: 401, message: 'Invalid Credentials' })).toEqual({
      code: 'unauthorized',
      message: 'Unauthorized: Google Tasks API rejected credentials. Run `gtasks auth login` to re-authenticate.',
    });
    expect(mapTaskListApiError({ kind: 'http', status: 403, message: 'Forbidden' })).toEqual({
      code: 'forbidden',
      message: 'Forbidden: insufficient Google Tasks API permissions',
    });
    expect(mapTaskListApiError({ kind: 'http', status: 429, message: 'Too Many Requests' })).toEqual({
      code: 'rate_limited',
      message: 'Rate limited by Google Tasks API: try again later',
    });
    expect(mapTaskListApiError({ kind: 'timeout', message: 'aborted' })).toEqual({
      code: 'timeout',
      message: 'Google Tasks API request timed out after 30s',
    });

    const redacted = mapTaskListApiError({
      kind: 'http',
      status: 500,
      message: 'failed Bearer ya29.secret-tok client_secret=abc',
    });
    expect(redacted.code).toBe('upstream_error');
    expect(redacted.message).toBe('Google Tasks API error: failed Bearer [REDACTED] client_secret=[REDACTED]');
  });

  it('formats empty pages, single/multi pages with optional nextPageToken, and task list details cleanly', () => {
    expect(formatTaskListPage({ items: [] })).toEqual(['No task lists found.']);

    const page = formatTaskListPage({
      items: [
        { id: TaskListId('list_default'), title: 'My Tasks' },
        { id: TaskListId('list_work'), title: 'Work' },
      ],
      nextPageToken: 'page_2',
    });
    expect(page).toEqual([
      'Found 2 task lists:',
      '- My Tasks (id: list_default)',
      '- Work (id: list_work)',
      'nextPageToken: page_2',
    ]);

    expect(
      formatTaskListDetail({
        id: TaskListId('list_work'),
        title: 'Work',
        updated: '2026-01-05T08:15:00.000Z',
      }),
    ).toEqual(['title: Work', 'id: list_work', 'updated: 2026-01-05T08:15:00.000Z']);

    expect(formatTaskListDetail({ id: TaskListId('list_min'), title: 'Minimal' })).toEqual([
      'title: Minimal',
      'id: list_min',
    ]);
  });
});

describe('Task list mutations validation (TL-3, TL-4, TL-5, D18, I4)', () => {
  it('trims valid titles and enforces 1..1024 length on create and update', () => {
    expect(validateCreateTaskListRequest({ title: '  Reading List  ' })).toEqual({
      ok: true,
      value: { title: 'Reading List' },
    });

    const exact1024 = 'a'.repeat(1024);
    expect(validateCreateTaskListRequest({ title: exact1024 })).toEqual({
      ok: true,
      value: { title: exact1024 },
    });

    const empty = validateCreateTaskListRequest({ title: '   ' });
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error.message).toBe('Task list title must not be empty');

    const tooLong = validateCreateTaskListRequest({ title: 'a'.repeat(1025) });
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) expect(tooLong.error.message).toBe('Task list title must be at most 1024 characters');

    expect(validateUpdateTaskListRequest({ taskListId: ' list_work ', title: '  Deep Work ' })).toEqual({
      ok: true,
      value: { taskListId: TaskListId('list_work'), title: 'Deep Work' },
    });

    const badId = validateUpdateTaskListRequest({ taskListId: '  ', title: 'Valid' });
    expect(badId.ok).toBe(false);
    if (!badId.ok) expect(badId.error.message).toBe('taskListId must not be blank');
  });

  it('refuses blank IDs and literal @default on delete locally (I4)', () => {
    const blank = validateDeleteTaskListRequest({ taskListId: '  ' });
    expect(blank.ok).toBe(false);
    if (!blank.ok) expect(blank.error.message).toBe('taskListId must not be blank');

    const def = validateDeleteTaskListRequest({ taskListId: ' @default ' });
    expect(def.ok).toBe(false);
    if (!def.ok) expect(def.error.message).toBe('Cannot delete the @default task list');

    expect(validateDeleteTaskListRequest({ taskListId: 'list_work' })).toEqual({
      ok: true,
      value: { taskListId: TaskListId('list_work') },
    });
  });
});
describe('Dot-segment ids (D34)', () => {
  it('refuses "." and ".." as a task list id', () => {
    for (const dot of ['.', '..']) {
      for (const res of [
        validateGetTaskListRequest({ taskListId: dot }),
        validateUpdateTaskListRequest({ taskListId: dot, title: 'x' }),
        validateDeleteTaskListRequest({ taskListId: dot }),
      ]) {
        expect(res).toEqual({
          ok: false,
          error: { code: 'invalid_request', message: `taskListId must not be "${dot}"` },
        });
      }
    }
    expect(validateGetTaskListRequest({ taskListId: 'list.1' }).ok).toBe(true);
  });
});

describe('resolve task list title (D38)', () => {
  const lists = [
    { id: TaskListId('l_home'), title: 'Home' },
    { id: TaskListId('l_work'), title: 'Work Projects' },
    { id: TaskListId('l_dup1'), title: 'Errands' },
    { id: TaskListId('l_dup2'), title: 'errands ' },
  ];

  it('matches one title exactly, ignoring case and surrounding spaces', () => {
    expect(resolveTaskListTitle(lists, 'home')).toEqual({ ok: true, value: TaskListId('l_home') });
    expect(resolveTaskListTitle(lists, '  WORK projects ')).toEqual({ ok: true, value: TaskListId('l_work') });
  });

  it('refuses a blank title', () => {
    expect(resolveTaskListTitle(lists, '  ')).toEqual({
      ok: false,
      error: { code: 'invalid_request', message: 'taskListTitle must not be blank' },
    });
  });

  it('refuses an ambiguous title, naming each match with its id', () => {
    expect(resolveTaskListTitle(lists, 'Errands')).toEqual({
      ok: false,
      error: {
        code: 'invalid_request',
        message:
          'Task list title "Errands" matches 2 task lists: "Errands" (id: l_dup1), "errands " (id: l_dup2). Pass taskListId instead.',
      },
    });
  });

  it('refuses an unknown title, listing the available titles; partial matches do not count', () => {
    expect(resolveTaskListTitle(lists, 'Work')).toEqual({
      ok: false,
      error: {
        code: 'not_found',
        message: 'No task list titled "Work". Available: "Home", "Work Projects", "Errands", "errands ".',
      },
    });
  });
});
