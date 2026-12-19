import { describe, expect, it } from 'bun:test';
import { TaskId, TaskListId } from '../shared/types.ts';
import type { Task } from './nouns.ts';
import {
  filterTasksByQuery,
  formatSearchResult,
  formatTaskDetail,
  formatTaskPage,
  formatTaskTree,
  taskTree,
} from './queries.ts';
import {
  mapTaskApiError,
  parseDeadline,
  parseDueDate,
  parseTaskOutline,
  planCompleteTree,
  planIndent,
  planMoveTree,
  planOutdent,
  validateClearTasksRequest,
  validateCreateTaskRequest,
  validateDeleteTaskRequest,
  validateGetTaskRequest,
  validateListTasksRequest,
  validateMoveTaskRequest,
  validateSearchTasksRequest,
  validateTaskTreeRequest,
  validateUpdateTaskRequest,
} from './verbs.ts';

describe('Calendar-date Due Date parsing (TK-4, D10)', () => {
  it('preserves literal calendar date without local-timezone drift', () => {
    expect(parseDueDate('2026-03-19')).toEqual({ ok: true, value: '2026-03-19T00:00:00.000Z' });
    expect(parseDueDate('2026-03-19T23:45:00')).toEqual({ ok: true, value: '2026-03-19T00:00:00.000Z' });
    expect(parseDueDate('2026-03-19T23:45:00-07:00')).toEqual({ ok: true, value: '2026-03-19T00:00:00.000Z' });
    expect(parseDueDate('2026-03-19T00:00:00.000Z')).toEqual({ ok: true, value: '2026-03-19T00:00:00.000Z' });
    expect(parseDueDate('2024-02-29')).toEqual({ ok: true, value: '2024-02-29T00:00:00.000Z' });
  });

  it('rejects impossible calendar dates and malformed strings', () => {
    for (const bad of ['', '   ', 'not-a-date', '2026-02-30', '2025-02-29', '2026-13-01', '2026-03-19 garbage']) {
      const res = parseDueDate(bad);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.message).toBe(`Invalid due date "${bad}": expected YYYY-MM-DD or ISO 8601 date`);
      }
    }
  });
});

describe('List & Get task validation (TK-1, TK-2, D7, D22)', () => {
  it('defaults to @default, includeCompleted=false (showCompleted=false, showHidden=false), maxResults=20', () => {
    const res = validateListTasksRequest({});
    expect(res).toEqual({
      ok: true,
      value: {
        kind: 'single-list',
        taskListId: TaskListId('@default'),
        maxResults: 20,
        showCompleted: false,
        showHidden: false,
        showDeleted: false,
        showAssigned: false,
      },
    });
  });

  it('sets both showCompleted and showHidden when includeCompleted=true and parses all timestamp filters', () => {
    const res = validateListTasksRequest({
      includeCompleted: true,
      showAssigned: true,
      dueMin: '2026-01-10',
      dueMax: '2026-01-10',
      completedMin: '2026-01-01',
      completedMax: '2026-01-31',
      updatedMin: '2026-01-05T08:00:00Z',
    });
    expect(res).toEqual({
      ok: true,
      value: {
        kind: 'single-list',
        taskListId: TaskListId('@default'),
        maxResults: 20,
        showCompleted: true,
        showHidden: true,
        showDeleted: false,
        showAssigned: true,
        dueMin: '2026-01-10T00:00:00.000Z',
        dueMax: '2026-01-10T23:59:59.999Z',
        completedMin: '2026-01-01T00:00:00.000Z',
        completedMax: '2026-01-31T23:59:59.999Z',
        updatedMin: '2026-01-05T08:00:00Z',
      },
    });

    const badUpdated = validateListTasksRequest({ updatedMin: 'not-a-timestamp' });
    expect(badUpdated.ok).toBe(false);
    if (!badUpdated.ok) {
      expect(badUpdated.error.message).toBe(
        'Invalid updatedMin timestamp "not-a-timestamp": expected YYYY-MM-DD or RFC 3339 timestamp',
      );
    }
  });

  it('supports opt-in allLists and refuses conflicting taskListId, or a pageToken from another read (D61)', () => {
    const okAll = validateListTasksRequest({ allLists: true, maxResults: 50 });
    expect(okAll).toEqual({
      ok: true,
      value: {
        kind: 'all-lists',
        maxResults: 50,
        showCompleted: false,
        showHidden: false,
        showDeleted: false,
        showAssigned: false,
      },
    });

    const badList = validateListTasksRequest({ allLists: true, taskListId: 'list_work' });
    expect(badList.ok).toBe(false);
    if (!badList.ok) expect(badList.error.message).toBe('Cannot combine allLists with taskListId');

    const badToken = validateListTasksRequest({ allLists: true, pageToken: 'page_1' });
    expect(badToken.ok).toBe(false);
    if (!badToken.ok) expect(badToken.error.message).toContain('not from an allLists=true read');

    const forged = validateListTasksRequest({ allLists: true, pageToken: 'al1.not-json' });
    expect(forged.ok).toBe(false);
    if (!forged.ok) expect(forged.error.message).toBe('pageToken is not valid');
  });

  it('validates get task request and defaults taskListId to @default', () => {
    expect(validateGetTaskRequest({ taskId: 'task_1' })).toEqual({
      ok: true,
      value: { taskListId: TaskListId('@default'), taskId: TaskId('task_1') },
    });
    const blankTask = validateGetTaskRequest({ taskId: '  ' });
    expect(blankTask.ok).toBe(false);
    if (!blankTask.ok) expect(blankTask.error.message).toBe('taskId must not be blank');
  });
});

describe('Task error mapping & clean formatting (TK-2, TK-8, D8, D10, D19, I6)', () => {
  it('maps HTTP errors with secret redaction and preserves specific 404 resource details', () => {
    expect(mapTaskApiError({ kind: 'http', status: 404, message: 'Not Found' }, 'task_9')).toEqual({
      code: 'not_found',
      message: 'Task not found: task_9',
    });
    expect(mapTaskApiError({ kind: 'http', status: 404, message: 'Not Found' }, 'list_missing', 'task-list')).toEqual({
      code: 'not_found',
      message: 'Task list not found: list_missing',
    });
    expect(
      mapTaskApiError(
        { kind: 'http', status: 404, message: 'Parent task not found: task_missing' },
        '@default',
        'task-list',
      ),
    ).toEqual({
      code: 'not_found',
      message: 'Parent task not found: task_missing',
    });
    expect(
      mapTaskApiError({ kind: 'http', status: 404, message: 'Task list not found: list_missing' }, 'task_1'),
    ).toEqual({
      code: 'not_found',
      message: 'Task list not found: list_missing',
    });
    const red = mapTaskApiError({ kind: 'http', status: 500, message: 'err Bearer ya29.secret' });
    expect(red.message).toBe('Google Tasks API error: err Bearer [REDACTED]');

    expect(mapTaskApiError({ kind: 'http', status: 400, message: 'bad parent Bearer ya29.tok' })).toEqual({
      code: 'invalid_request',
      message: 'Google Tasks API rejected request: bad parent Bearer [REDACTED]',
    });
    expect(mapTaskApiError({ kind: 'http', status: 401, message: 'Unauthorized' })).toEqual({
      code: 'unauthorized',
      message: 'Unauthorized: Google Tasks API rejected credentials. Run `gtasks auth login` to re-authenticate.',
    });
    expect(mapTaskApiError({ kind: 'http', status: 403, message: 'Forbidden' })).toEqual({
      code: 'forbidden',
      message: 'Forbidden: insufficient Google Tasks API permissions',
    });
    expect(mapTaskApiError({ kind: 'http', status: 429, message: 'Quota exceeded' })).toEqual({
      code: 'rate_limited',
      message: 'Rate limited by Google Tasks API: try again later',
    });
    expect(mapTaskApiError({ kind: 'timeout', message: 'aborted' })).toEqual({
      code: 'timeout',
      message: 'Google Tasks API request timed out after 30s',
    });
    expect(mapTaskApiError({ kind: 'parse', message: 'unexpected token Bearer ya29.p' })).toEqual({
      code: 'upstream_error',
      message: 'Google Tasks API error: unexpected token Bearer [REDACTED]',
    });
    expect(mapTaskApiError({ kind: 'auth', message: 'No OAuth credentials found' })).toEqual({
      code: 'unauthorized',
      message: 'No OAuth credentials found',
    });
  });

  it('formats tasks cleanly with webViewLink and assignmentInfo without undefined', () => {
    expect(formatTaskPage({ items: [] })).toEqual(['No tasks found.']);

    const lines = formatTaskDetail({
      id: TaskId('task_4'),
      taskListId: TaskListId('list_default'),
      title: 'Review Q1 doc',
      status: 'needsAction',
      webViewLink: 'https://docs.google.com/document/d/doc_1',
      assignmentInfo: {
        surfaceType: 'DOCUMENT',
        linkToTask: 'https://docs.google.com/document/d/doc_1',
        driveResourceInfo: { driveFileId: 'doc_1' },
      },
    });
    expect(lines).toEqual([
      'title: Review Q1 doc',
      'id: task_4',
      'taskListId: list_default',
      'status: needsAction',
      'webViewLink: https://docs.google.com/document/d/doc_1',
      'assignmentInfo: surface=DOCUMENT driveFileId=doc_1 link=https://docs.google.com/document/d/doc_1',
    ]);
    expect(lines.join('\n')).not.toContain('undefined');
    expect(lines.join('\n')).not.toContain('[object Object]');
  });
});

describe('Search & Clear tasks (TK-3, TK-7, D8, D20)', () => {
  it('validates search query, defaults, and allLists conflict', () => {
    expect(validateSearchTasksRequest({ query: '  milk  ' })).toEqual({
      ok: true,
      value: {
        kind: 'single-list',
        taskListId: TaskListId('@default'),
        query: 'milk',
        includeCompleted: false,
        maxResults: 20,
      },
    });

    const blank = validateSearchTasksRequest({ query: '   ' });
    expect(blank.ok).toBe(false);
    if (!blank.ok) expect(blank.error.message).toBe('Search query must not be blank');

    const conflict = validateSearchTasksRequest({ query: 'milk', allLists: true, taskListId: 'list_work' });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.error.message).toBe('Cannot combine allLists with taskListId');
  });

  it('matches case-insensitively across title and notes, caps at maxResults, and formats exact count', () => {
    const sample = [
      { id: TaskId('t1'), taskListId: TaskListId('l1'), title: 'Buy Milk', status: 'needsAction' as const },
      {
        id: TaskId('t2'),
        taskListId: TaskListId('l1'),
        title: 'Run errands',
        notes: 'get oat MILK',
        status: 'needsAction' as const,
      },
      { id: TaskId('t3'), taskListId: TaskListId('l1'), title: 'Call mom', status: 'needsAction' as const },
    ];

    const matched = filterTasksByQuery(sample, 'milk', 10);
    expect(matched.map((t) => t.id)).toEqual([TaskId('t1'), TaskId('t2')]);
    expect(filterTasksByQuery(sample, 'milk', 1).map((t) => t.id)).toEqual([TaskId('t1')]);

    expect(formatSearchResult({ query: 'milk', items: matched })).toEqual([
      'Found 2 matching tasks for "milk":',
      '- [ ] Buy Milk (id: t1)',
      '- [ ] Run errands (id: t2)',
    ]);
    expect(formatSearchResult({ query: 'milk', items: matched, truncated: 'scan-cap' })).toEqual([
      'Found 2 matching tasks for "milk":',
      '- [ ] Buy Milk (id: t1)',
      '- [ ] Run errands (id: t2)',
      'Note: Search reached the 20-page (2,000-task) per-list scan limit; additional tasks were not scanned.',
    ]);
    expect(formatSearchResult({ query: 'milk', items: matched, truncated: 'max-results' })).toEqual([
      'Found 2 matching tasks for "milk":',
      '- [ ] Buy Milk (id: t1)',
      '- [ ] Run errands (id: t2)',
      'Note: Search stopped at maxResults=2 matches; other tasks were not searched. Raise maxResults or narrow the query to see more.',
    ]);
    expect(formatSearchResult({ query: 'zzz', items: [] })).toEqual(['No tasks matching "zzz".']);
    expect(formatSearchResult({ query: 'zzz', items: [], truncated: 'scan-cap' })).toEqual([
      'No tasks matching "zzz".',
      'Note: Search reached the 20-page (2,000-task) per-list scan limit; additional tasks were not scanned.',
    ]);
  });

  it('validates clear completed tasks request', () => {
    expect(validateClearTasksRequest({})).toEqual({
      ok: true,
      value: { taskListId: TaskListId('@default') },
    });
    const blank = validateClearTasksRequest({ taskListId: ' ' });
    expect(blank.ok).toBe(false);
    if (!blank.ok) expect(blank.error.message).toBe('taskListId must not be blank');
  });
});

describe('Create, Update, Move & Delete tasks validation (TK-4..TK-7, D10, D21, D22)', () => {
  it('validates create task title, notes length, calendar due date, and parent/previous', () => {
    const okCreate = validateCreateTaskRequest({
      title: '  Ship v2  ',
      notes: 'Checklist',
      due: '2026-03-19T22:00:00',
      parent: 'task_1',
      previous: 'task_0',
    });
    expect(okCreate).toEqual({
      ok: true,
      value: {
        taskListId: TaskListId('@default'),
        title: 'Ship v2',
        notes: 'Checklist',
        due: '2026-03-19T00:00:00.000Z',
        parent: TaskId('task_1'),
        previous: TaskId('task_0'),
      },
    });

    const emptyTitle = validateCreateTaskRequest({ title: '  ' });
    expect(emptyTitle.ok).toBe(false);
    if (!emptyTitle.ok) expect(emptyTitle.error.message).toBe('Task title must not be empty');

    const longTitle = validateCreateTaskRequest({ title: 'x'.repeat(1025) });
    expect(longTitle.ok).toBe(false);
    if (!longTitle.ok) expect(longTitle.error.message).toBe('Task title must be at most 1024 characters');

    const longNotes = validateCreateTaskRequest({ title: 'Ok', notes: 'n'.repeat(8193) });
    expect(longNotes.ok).toBe(false);
    if (!longNotes.ok) expect(longNotes.error.message).toBe('Task notes must be at most 8192 characters');

    const blankParent = validateCreateTaskRequest({ title: 'Ok', parent: '  ' });
    expect(blankParent.ok).toBe(false);
    if (!blankParent.ok) expect(blankParent.error.message).toBe('parent must not be blank');

    const blankPrev = validateCreateTaskRequest({ title: 'Ok', previous: ' ' });
    expect(blankPrev.ok).toBe(false);
    if (!blankPrev.ok) expect(blankPrev.error.message).toBe('previous must not be blank');
  });

  it('validates partial update, explicit clearing via "" or null, needsAction clearing completed, and empty update refusal', () => {
    const emptyUpdate = validateUpdateTaskRequest({ taskId: 'task_1' });
    expect(emptyUpdate.ok).toBe(false);
    if (!emptyUpdate.ok) {
      expect(emptyUpdate.error.message).toBe(
        'At least one field (title, notes, due, deadline, or status) must be provided to update a task',
      );
    }

    const longTitle = validateUpdateTaskRequest({ taskId: 'task_1', title: 't'.repeat(1025) });
    expect(longTitle.ok).toBe(false);
    if (!longTitle.ok) expect(longTitle.error.message).toBe('Task title must be at most 1024 characters');

    const longNotes = validateUpdateTaskRequest({ taskId: 'task_1', notes: 'n'.repeat(8193) });
    expect(longNotes.ok).toBe(false);
    if (!longNotes.ok) expect(longNotes.error.message).toBe('Task notes must be at most 8192 characters');

    const badDue = validateUpdateTaskRequest({ taskId: 'task_1', due: '2026-02-30' });
    expect(badDue.ok).toBe(false);
    if (!badDue.ok) {
      expect(badDue.error.message).toBe('Invalid due date "2026-02-30": expected YYYY-MM-DD or ISO 8601 date');
    }

    const cleared = validateUpdateTaskRequest({
      taskId: 'task_1',
      notes: '',
      due: null,
      status: 'needsAction',
    });
    expect(cleared).toEqual({
      ok: true,
      value: {
        taskListId: TaskListId('@default'),
        taskId: TaskId('task_1'),
        patch: {
          notes: null,
          due: null,
          status: 'needsAction',
          completed: null,
        },
      },
    });
  });

  it('validates move task targets, allows empty move (top-level first), and blocks self-parenting', () => {
    expect(validateMoveTaskRequest({ taskId: 'task_1' })).toEqual({
      ok: true,
      value: { taskListId: TaskListId('@default'), taskId: TaskId('task_1') },
    });

    const selfParent = validateMoveTaskRequest({ taskId: 'task_1', parent: 'task_1' });
    expect(selfParent.ok).toBe(false);
    if (!selfParent.ok) expect(selfParent.error.message).toBe('Cannot move a task under itself as parent');

    const blankDest = validateMoveTaskRequest({ taskId: 'task_1', destinationTasklist: '  ' });
    expect(blankDest.ok).toBe(false);
    if (!blankDest.ok) expect(blankDest.error.message).toBe('destinationTasklist must not be blank');

    const blankParent = validateMoveTaskRequest({ taskId: 'task_1', parent: ' ' });
    expect(blankParent.ok).toBe(false);
    if (!blankParent.ok) expect(blankParent.error.message).toBe('parent must not be blank');

    const blankPrevious = validateMoveTaskRequest({ taskId: 'task_1', previous: '' });
    expect(blankPrevious.ok).toBe(false);
    if (!blankPrevious.ok) expect(blankPrevious.error.message).toBe('previous must not be blank');

    expect(
      validateMoveTaskRequest({
        taskListId: 'list_default',
        taskId: 'task_6',
        destinationTasklist: 'list_work',
      }),
    ).toEqual({
      ok: true,
      value: {
        taskListId: TaskListId('list_default'),
        taskId: TaskId('task_6'),
        destinationTasklist: TaskListId('list_work'),
      },
    });

    expect(validateDeleteTaskRequest({ taskId: 'task_6', taskListId: 'list_work' })).toEqual({
      ok: true,
      value: { taskListId: TaskListId('list_work'), taskId: TaskId('task_6') },
    });

    const blankDeleteTask = validateDeleteTaskRequest({ taskId: ' ' });
    expect(blankDeleteTask.ok).toBe(false);
    if (!blankDeleteTask.ok) expect(blankDeleteTask.error.message).toBe('taskId must not be blank');

    const blankDeleteList = validateDeleteTaskRequest({ taskId: 'task_6', taskListId: ' ' });
    expect(blankDeleteList.ok).toBe(false);
    if (!blankDeleteList.ok) expect(blankDeleteList.error.message).toBe('taskListId must not be blank');
  });
});
describe('Dot-segment ids (D44)', () => {
  const refused = (res: {
    readonly ok: boolean;
    readonly error?: { readonly code: string; readonly message: string };
  }) => (res.ok ? undefined : res.error);

  it('refuses "." and ".." as task list and task ids on every verb', () => {
    for (const dot of ['.', '..', ' .. ']) {
      const field = dot.trim();
      expect(refused(validateListTasksRequest({ taskListId: dot }))).toEqual({
        code: 'invalid_request',
        message: `taskListId must not be "${field}"`,
      });
      expect(refused(validateGetTaskRequest({ taskListId: dot, taskId: 't_1' }))?.message).toBe(
        `taskListId must not be "${field}"`,
      );
      expect(refused(validateGetTaskRequest({ taskId: dot }))?.message).toBe(`taskId must not be "${field}"`);
      expect(refused(validateSearchTasksRequest({ query: 'x', taskListId: dot }))?.message).toBe(
        `taskListId must not be "${field}"`,
      );
      expect(refused(validateClearTasksRequest({ taskListId: dot }))?.message).toBe(
        `taskListId must not be "${field}"`,
      );
      expect(refused(validateCreateTaskRequest({ taskListId: dot, title: 'x' }))?.message).toBe(
        `taskListId must not be "${field}"`,
      );
      expect(refused(validateCreateTaskRequest({ title: 'x', parent: dot }))?.message).toBe(
        `parent must not be "${field}"`,
      );
      expect(refused(validateCreateTaskRequest({ title: 'x', previous: dot }))?.message).toBe(
        `previous must not be "${field}"`,
      );
      expect(refused(validateUpdateTaskRequest({ taskId: dot, title: 'x' }))?.message).toBe(
        `taskId must not be "${field}"`,
      );
      expect(refused(validateMoveTaskRequest({ taskId: 't_1', destinationTasklist: dot }))?.message).toBe(
        `destinationTasklist must not be "${field}"`,
      );
      expect(refused(validateMoveTaskRequest({ taskId: 't_1', parent: dot }))?.message).toBe(
        `parent must not be "${field}"`,
      );
      expect(refused(validateMoveTaskRequest({ taskId: 't_1', previous: dot }))?.message).toBe(
        `previous must not be "${field}"`,
      );
      expect(refused(validateDeleteTaskRequest({ taskListId: dot, taskId: 't_1' }))?.message).toBe(
        `taskListId must not be "${field}"`,
      );
      expect(refused(validateTaskTreeRequest({ taskListId: dot }))?.message).toBe(`taskListId must not be "${field}"`);
    }
  });

  it('keeps @default and ids that merely contain dots', () => {
    expect(validateGetTaskRequest({ taskId: 'a.b' }).ok).toBe(true);
    expect(validateGetTaskRequest({ taskListId: '...', taskId: '.x' }).ok).toBe(true);
    expect(validateClearTasksRequest({ taskListId: '@default' }).ok).toBe(true);
  });
});

describe('Task Tree (D36)', () => {
  const t = (id: string, position: string, extra: Partial<Pick<Task, 'parent' | 'status' | 'due'>> = {}): Task => ({
    id: TaskId(id),
    taskListId: TaskListId('l1'),
    title: `Task ${id}`,
    status: 'needsAction',
    position,
    ...(extra.parent !== undefined ? { parent: extra.parent } : {}),
    ...(extra.status !== undefined ? { status: extra.status } : {}),
    ...(extra.due !== undefined ? { due: extra.due } : {}),
  });

  it('nests subtasks under their parent, both levels in position order', () => {
    const tree = taskTree([
      t('b', '002'),
      t('b2', '002', { parent: TaskId('b') }),
      t('a', '001'),
      t('b1', '001', { parent: TaskId('b') }),
    ]);
    expect(tree.map((n) => n.task.id)).toEqual([TaskId('a'), TaskId('b')]);
    expect(tree[1]?.subtasks.map((n) => n.task.id)).toEqual([TaskId('b1'), TaskId('b2')]);
    expect(tree[0]?.subtasks).toEqual([]);
  });

  it('shows a subtask whose parent was not read at the top level, and survives a self-parent', () => {
    const tree = taskTree([
      t('orphan', '001', { parent: TaskId('gone') }),
      t('self', '002', { parent: TaskId('self') }),
    ]);
    expect(tree.map((n) => n.task.id)).toEqual([TaskId('orphan'), TaskId('self')]);
  });

  it('formats an indented outline per task list, noting empty and truncated lists', () => {
    const tree = taskTree([
      t('a', '001', { due: '2026-02-01T00:00:00.000Z' }),
      t('a1', '001', { parent: TaskId('a'), status: 'completed' }),
    ]);
    expect(
      formatTaskTree([
        { taskList: { id: 'l1', title: 'Home' }, nodes: tree, truncated: true },
        { taskList: { id: 'l2', title: 'Empty' }, nodes: [], truncated: false },
      ]),
    ).toEqual([
      'Home (id: l1)',
      '- [ ] Task a (id: a, due: 2026-02-01)',
      '  - [x] Task a1 (id: a1, parent: a)',
      '(stopped after 2000 tasks)',
      'Empty (id: l2)',
      'No tasks found.',
    ]);
  });

  it('validates the request: @default by default, allLists alone, no blank id', () => {
    expect(validateTaskTreeRequest({})).toEqual({
      ok: true,
      value: { kind: 'single-list', taskListId: TaskListId('@default'), includeCompleted: false },
    });
    expect(validateTaskTreeRequest({ allLists: true, includeCompleted: true })).toEqual({
      ok: true,
      value: { kind: 'all-lists', includeCompleted: true },
    });
    expect(validateTaskTreeRequest({ allLists: true, taskListId: 'x' }).ok).toBe(false);
    expect(validateTaskTreeRequest({ taskListId: ' ' }).ok).toBe(false);
  });
});

describe('Subtask plans (D37-D40)', () => {
  const t = (id: string, position: string, extra: Partial<Pick<Task, 'parent' | 'status'>> = {}): Task => ({
    id: TaskId(id),
    taskListId: TaskListId('l1'),
    title: `Task ${id}`,
    status: extra.status ?? 'needsAction',
    position,
    ...(extra.parent !== undefined ? { parent: extra.parent } : {}),
  });
  const list = [
    t('a', '001'),
    t('a1', '001', { parent: TaskId('a') }),
    t('a2', '002', { parent: TaskId('a') }),
    t('done', '002', { status: 'completed' }),
    t('b', '003'),
    t('c', '004'),
  ];

  it('indents under the open task above, after its last subtask, skipping completed tasks', () => {
    expect(planIndent(list, TaskId('b'))).toEqual({ ok: true, value: { parent: TaskId('a'), previous: TaskId('a2') } });
    expect(planIndent(list, TaskId('c'))).toEqual({ ok: true, value: { parent: TaskId('b') } });
  });

  it('refuses to indent a subtask, a task with subtasks, the first task, or a missing task', () => {
    expect(planIndent(list, TaskId('a1')).ok).toBe(false);
    expect(planIndent(list, TaskId('a'))).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('has subtasks') },
    });
    expect(planIndent([t('x', '001')], TaskId('x'))).toMatchObject({ ok: false, error: { code: 'invalid_request' } });
    expect(planIndent(list, TaskId('zz'))).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('outdents a subtask to right after its parent, and refuses a top-level task', () => {
    expect(planOutdent(list, TaskId('a2'))).toEqual({ ok: true, value: { previous: TaskId('a') } });
    expect(planOutdent(list, TaskId('b')).ok).toBe(false);
  });

  it('plans a tree move for a top-level task only, with its subtasks in order', () => {
    const plan = planMoveTree(list, TaskId('a'));
    expect(plan.ok && plan.value.map((x) => x.id)).toEqual([TaskId('a1'), TaskId('a2')]);
    expect(planMoveTree(list, TaskId('a1')).ok).toBe(false);
  });

  it('completes open subtasks first, then the task, and refuses when all are done', () => {
    const withDone = [...list, t('a3', '003', { parent: TaskId('a'), status: 'completed' })];
    const plan = planCompleteTree(withDone, TaskId('a'));
    expect(plan.ok && plan.value.map((x) => x.id)).toEqual([TaskId('a1'), TaskId('a2'), TaskId('a')]);
    expect(planCompleteTree(list, TaskId('done')).ok).toBe(false);
  });

  it('parses an outline: indented lines are subtasks, bullets dropped, blanks skipped', () => {
    expect(parseTaskOutline('- Groceries\n    - Milk\n\t[ ] Eggs\n\n* Call plumber\n')).toEqual({
      ok: true,
      value: [
        { title: 'Groceries', subtasks: ['Milk', 'Eggs'] },
        { title: 'Call plumber', subtasks: [] },
      ],
    });
  });

  it('refuses an empty outline, a leading indented line, and more than 50 tasks', () => {
    expect(parseTaskOutline('  \n')).toMatchObject({ ok: false, error: { message: 'Outline has no tasks' } });
    expect(parseTaskOutline('  orphan\nTop')).toMatchObject({
      ok: false,
      error: { message: 'Outline line 1 is indented but has no task above it' },
    });
    const tooMany = Array.from({ length: 51 }, (_, i) => `Task ${i}`).join('\n');
    expect(parseTaskOutline(tooMany).ok).toBe(false);
  });
});

describe('Deadline (D41)', () => {
  it('parses a calendar date and refuses anything else', () => {
    expect(parseDeadline('2026-03-27')).toEqual({ ok: true, value: '2026-03-27' });
    expect(parseDeadline('2026-03-27T15:00:00Z')).toEqual({ ok: true, value: '2026-03-27' });
    expect(parseDeadline('2026-02-30')).toMatchObject({
      ok: false,
      error: { message: 'Invalid deadline "2026-02-30": expected YYYY-MM-DD or ISO 8601 date' },
    });
  });

  it('sets and clears a deadline on create and update', () => {
    const created = validateCreateTaskRequest({ title: 'Report', deadline: '2026-03-27' });
    expect(created.ok && created.value.deadline).toBe('2026-03-27');
    const cleared = validateUpdateTaskRequest({ taskId: 't1', deadline: '' });
    expect(cleared.ok && cleared.value.patch).toEqual({ deadline: null });
  });
});
