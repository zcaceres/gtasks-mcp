import { describe, expect, it } from 'bun:test';
import { createMcpService } from '../app/mcp-service.ts';
import { AccountName } from '../auth/nouns.ts';
import { createClockMock } from '../integrations/clock/mock.ts';
import { createGTasksMock } from '../integrations/gtasks/mock.ts';
import { TaskId, TaskListId } from '../shared/types.ts';
import { encodeResourceCursor, formatTaskResourceUri, mcpToolCatalog, taskResourceTemplate } from './queries.ts';
import { decodeResourceCursor, parseMcpToolCall, parseTaskResourceUri } from './verbs.ts';

describe('MCP tool catalog & resource template (MC-1, D8, D9, D12, D24)', () => {
  it('exposes all 19 Terminology-aligned tools with flat additionalProperties:false schemas and annotations', () => {
    const tools = mcpToolCatalog();
    expect(tools.map((t) => t.name)).toEqual([
      'tasklists_list',
      'tasklists_get',
      'tasklists_create',
      'tasklists_update',
      'tasklists_delete',
      'tasks_list',
      'tasks_get',
      'tasks_search',
      'tasks_tree',
      'tasks_create',
      'tasks_update',
      'tasks_move',
      'tasks_delete',
      'tasks_clear',
      'tasks_move_tree',
      'tasks_complete_tree',
      'tasks_create_many',
      'tasks_undelete',
      'accounts_list',
    ]);

    for (const tool of tools) {
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(typeof tool.annotations.readOnlyHint).toBe('boolean');
      expect(typeof tool.annotations.destructiveHint).toBe('boolean');
      expect(typeof tool.annotations.idempotentHint).toBe('boolean');
      expect(tool.annotations.openWorldHint).toBe(true);
    }

    const updateTool = tools.find((t) => t.name === 'tasks_update');
    expect(updateTool?.inputSchema.properties.notes?.type).toBe('string');
    expect(updateTool?.inputSchema.properties.due?.type).toBe('string');
    expect(updateTool?.inputSchema.properties.uri).toBeUndefined();

    expect(taskResourceTemplate()).toEqual({
      uriTemplate: 'gtasks:///lists/{taskListId}/tasks/{taskId}',
      name: 'Google Task',
      description: 'Read a Google Task directly by taskListId and taskId',
      mimeType: 'text/plain',
    });
  });
});

describe('Task Resource URI & composite cursor parsing (MC-4, MC-5, D9)', () => {
  it('formats and parses Task Resource URIs including URL-encoded IDs', () => {
    const uri = formatTaskResourceUri(TaskListId('@default'), TaskId('task/1'));
    expect(uri).toBe('gtasks:///lists/%40default/tasks/task%2F1');
    expect(parseTaskResourceUri(uri)).toEqual({
      ok: true,
      value: { taskListId: TaskListId('@default'), taskId: TaskId('task/1') },
    });

    expect(parseTaskResourceUri('gtasks:///lists/list_work/tasks/task_w1')).toEqual({
      ok: true,
      value: { taskListId: TaskListId('list_work'), taskId: TaskId('task_w1') },
    });

    for (const bad of [
      'gtasks:///task_1',
      'https://tasks.google.com/lists/a/tasks/b',
      'gtasks:///lists//tasks/task_1',
      'gtasks:///lists/list_1/tasks/',
      'gtasks:///lists/list_1/tasks/task_1?extra=1',
      'gtasks:///lists/list_1/other/task_1',
      // Dot segments, raw or percent-encoded (D34).
      'gtasks:///lists/../tasks/task_1',
      'gtasks:///lists/list_1/tasks/.',
      'gtasks:///lists/%2E%2E/tasks/task_1',
      'gtasks:///lists/list_1/tasks/%2e',
    ]) {
      const res = parseTaskResourceUri(bad);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.message).toBe(
          `Invalid Task Resource URI "${bad}": expected gtasks:///lists/<taskListId>/tasks/<taskId>`,
        );
      }
    }
  });

  it('encodes and decodes opaque base64url composite cursors and rejects malformed ones', () => {
    const c1 = encodeResourceCursor({ l: 1 });
    expect(c1).toBe('eyJsIjoxfQ');
    expect(decodeResourceCursor(c1)).toEqual({ ok: true, value: { l: 1 } });

    const c2 = encodeResourceCursor({ l: 0, t: 'page_2' });
    expect(decodeResourceCursor(c2)).toEqual({ ok: true, value: { l: 0, t: 'page_2' } });

    for (const bad of ['', 'not-valid-cursor', 'e30', Buffer.from('{"l":-1}').toString('base64url')]) {
      const res = decodeResourceCursor(bad);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.message).toBe('Invalid resource cursor');
    }
  });
});

describe('Strict MCP tool argument parsing (MC-2, MC-3, MC-6, D12, D24)', () => {
  it('rejects unknown tools and unknown keys, and accepts both "" and null on tasks_update', () => {
    const unknown = parseMcpToolCall('legacy_list', {});
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.error.code).toBe('unknown_tool');
      expect(unknown.error.message).toBe('Unknown tool: legacy_list');
    }

    const extra = parseMcpToolCall('tasklists_list', { unknownFlag: true });
    expect(extra.ok).toBe(false);
    if (!extra.ok) {
      expect(extra.error.message).toBe(
        'Invalid arguments for tasklists_list: unrecognized key(s) in object: unknownFlag',
      );
    }

    const updateNull = parseMcpToolCall('tasks_update', { taskId: 'task_1', notes: null, due: '' });
    expect(updateNull).toEqual({
      ok: true,
      value: {
        tool: 'tasks_update',
        args: { taskId: 'task_1', notes: null, due: '' },
      },
    });
  });
});

describe('App-level MCP service dispatch & resource pagination (MC-2..MC-5)', () => {
  it('dispatches tasklist & task tools and paginates resources across lists omitting final nextCursor', async () => {
    const mock = createGTasksMock();
    const service = createMcpService({ gtasks: mock });

    const deletedDefault = await service.callTool('tasklists_delete', { taskListId: '@default' });
    expect(deletedDefault).toEqual({ isError: true, text: 'Cannot delete the @default task list' });

    const page1 = await service.listTaskResources(undefined, 2);
    expect(page1.ok).toBe(true);
    if (page1.ok) {
      expect(page1.value.resources.map((r) => r.uri)).toEqual([
        'gtasks:///lists/list_default/tasks/task_1',
        'gtasks:///lists/list_default/tasks/task_3',
      ]);
      expect(page1.value.nextCursor).toBe('eyJsIjoxfQ');

      const page2 = await service.listTaskResources(page1.value.nextCursor, 2);
      expect(page2.ok).toBe(true);
      if (page2.ok) {
        expect(page2.value.resources.map((r) => r.uri)).toEqual([
          'gtasks:///lists/list_work/tasks/task_w1',
          'gtasks:///lists/list_groceries/tasks/task_g1',
        ]);
        expect('nextCursor' in page2.value).toBe(false);
      }
    }

    const createdList = await service.callTool('tasklists_create', { title: 'Books' });
    expect(createdList).toMatchObject({ isError: false, text: 'created Books (id: list_4)' });

    const fetchedList = await service.callTool('tasklists_get', { taskListId: 'list_4' });
    expect(fetchedList.isError).toBe(false);
    expect(fetchedList.text).toContain('title: Books');

    const renamedList = await service.callTool('tasklists_update', { taskListId: 'list_4', title: 'Reading' });
    expect(renamedList).toMatchObject({ isError: false, text: 'updated Reading (id: list_4)' });

    const createdTask = await service.callTool('tasks_create', {
      taskListId: 'list_4',
      title: 'Read DDD book',
      due: '2026-07-01',
    });
    expect(createdTask).toMatchObject({ isError: false, text: 'created Read DDD book (id: task_5)' });
    expect(createdTask).toMatchObject({
      structured: { task: { id: 'task_5', taskListId: 'list_4', title: 'Read DDD book', status: 'needsAction' } },
    });

    const searched = await service.callTool('tasks_search', { taskListId: 'list_4', query: 'ddd' });
    expect(searched.isError).toBe(false);
    expect(searched.text).toContain('Found 1 matching task for "ddd":');

    const moved = await service.callTool('tasks_move', {
      taskListId: 'list_4',
      taskId: 'task_5',
      destinationTasklist: 'list_work',
    });
    expect(moved).toMatchObject({ isError: false, text: 'moved task_5 list=list_work parent=none' });

    const deletedTask = await service.callTool('tasks_delete', { taskListId: 'list_work', taskId: 'task_5' });
    expect(deletedTask).toMatchObject({ isError: false, text: 'deleted task_5' });

    const cleared = await service.callTool('tasks_clear', { taskListId: '@default' });
    expect(cleared).toMatchObject({ isError: false, text: 'cleared completed tasks from @default' });

    const deletedList = await service.callTool('tasklists_delete', { taskListId: 'list_4' });
    expect(deletedList).toMatchObject({ isError: false, text: 'deleted list_4' });
    expect(deletedList).toMatchObject({ structured: { deleted: { taskListId: 'list_4' } } });
    expect(moved).toMatchObject({ structured: { task: { id: 'task_5', taskListId: 'list_work' } } });
    expect(searched).toMatchObject({ structured: { query: 'ddd', truncated: false } });

    const readRes = await service.readTaskResource('gtasks:///lists/list_work/tasks/task_w1');
    expect(readRes.ok).toBe(true);
    if (readRes.ok) {
      expect(readRes.value.mimeType).toBe('text/plain');
      expect(readRes.value.text).toContain('title: Ship v2 release');
      expect(readRes.value.text).toContain('webViewLink: https://tasks.google.com/task/task_w1');
    }

    const missingRes = await service.readTaskResource('gtasks:///lists/list_work/tasks/task_missing');
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) {
      expect(missingRes.error.code).toBe('not_found');
      expect(missingRes.error.message).toBe('Task not found: task_missing');
    }
  });
});

describe('Task lists by title (D38)', () => {
  it('advertises taskListTitle wherever a task list id is taken, and destinationTasklistTitle on tasks_move', () => {
    const catalog = mcpToolCatalog();
    const byName = new Map(catalog.map((tool) => [tool.name, tool]));
    for (const name of ['tasklists_get', 'tasks_list', 'tasks_create', 'tasks_clear'] as const) {
      expect(byName.get(name)?.inputSchema.properties.taskListTitle?.type).toBe('string');
    }
    expect(byName.get('tasklists_get')?.inputSchema.required).toBeUndefined();
    expect(byName.get('tasklists_update')?.inputSchema.required).toEqual(['title']);
    expect(byName.get('tasklists_create')?.inputSchema.properties.taskListTitle).toBeUndefined();
    expect(byName.get('tasks_move')?.inputSchema.properties.destinationTasklistTitle?.type).toBe('string');
  });

  it('resolves titles to ids, refusing unknown, ambiguous and doubled-up arguments', async () => {
    const service = createMcpService({ gtasks: createGTasksMock() });

    const listed = await service.callTool('tasks_list', { taskListTitle: 'work' });
    expect(listed).toMatchObject({ isError: false });
    expect(listed.text).toContain('Ship v2 release');

    const got = await service.callTool('tasklists_get', { taskListTitle: ' Groceries ' });
    expect(got).toMatchObject({ isError: false, structured: { taskList: { id: 'list_groceries' } } });

    const created = await service.callTool('tasks_create', { taskListTitle: 'Work', title: 'From title' });
    expect(created).toMatchObject({ isError: false, structured: { task: { taskListId: 'list_work' } } });

    const moved = await service.callTool('tasks_move', {
      taskListTitle: 'Work',
      taskId: 'task_w1',
      destinationTasklistTitle: 'groceries',
    });
    expect(moved).toMatchObject({ isError: false, structured: { task: { taskListId: 'list_groceries' } } });

    const unknown = await service.callTool('tasks_list', { taskListTitle: 'Wor' });
    expect(unknown).toEqual({
      isError: true,
      text: 'No task list titled "Wor". Available: "My Tasks", "Work", "Groceries".',
    });

    const both = await service.callTool('tasks_list', { taskListTitle: 'Work', taskListId: 'list_work' });
    expect(both).toEqual({ isError: true, text: 'Cannot combine taskListTitle with taskListId' });

    const notAccepted = await service.callTool('tasklists_create', { taskListTitle: 'Work', title: 'X' });
    expect(notAccepted.isError).toBe(true);
    expect(notAccepted.text).toContain('unrecognized key(s) in object: taskListTitle');

    await service.callTool('tasklists_create', { title: 'work' });
    const ambiguous = await service.callTool('tasks_list', { taskListTitle: 'Work' });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.text).toContain('matches 2 task lists');
  });

  it('refuses a mutation in read-only mode before looking up any title (I1)', async () => {
    const mock = createGTasksMock();
    let listCalls = 0;
    const service = createMcpService({
      gtasks: {
        ...mock,
        listTaskLists: async (req) => {
          listCalls += 1;
          return mock.listTaskLists(req);
        },
      },
      readOnly: true,
    });
    const refused = await service.callTool('tasks_create', { taskListTitle: 'Work', title: 'Nope' });
    expect(refused).toEqual({
      isError: true,
      text: 'Read-only mode is active: mutating operation "tasks_create" is refused.',
    });
    expect(listCalls).toBe(0);
  });

  it('validates arguments and allLists conflicts locally before calling listTaskLists (D38)', async () => {
    const mock = createGTasksMock();
    let listCalls = 0;
    const service = createMcpService({
      gtasks: {
        ...mock,
        listTaskLists: async (req) => {
          listCalls += 1;
          return mock.listTaskLists(req);
        },
      },
    });
    const extraKey = await service.callTool('tasks_list', { taskListTitle: 'Work', bogus: true });
    expect(extraKey.isError).toBe(true);
    expect(extraKey.text).toContain('unrecognized key(s)');

    const missingTitle = await service.callTool('tasks_create', { taskListTitle: 'Work' });
    expect(missingTitle.isError).toBe(true);

    const conflict = await service.callTool('tasks_list', { allLists: true, taskListTitle: 'Work' });
    expect(conflict).toEqual({ isError: true, text: 'Cannot combine allLists with taskListTitle' });

    const treeConflict = await service.callTool('tasks_tree', { allLists: true, taskListTitle: 'Work' });
    expect(treeConflict).toEqual({ isError: true, text: 'Cannot combine allLists with taskListTitle' });

    const blankTitle = await service.callTool('tasks_list', { taskListTitle: '   ' });
    expect(blankTitle).toEqual({ isError: true, text: 'taskListTitle must not be blank' });

    expect(listCalls).toBe(0);
  });

  it('does not require destinationTasklist in tasks_move_tree inputSchema when destinationTasklistTitle can stand in (D38, D40)', () => {
    const moveTree = mcpToolCatalog().find((tool) => tool.name === 'tasks_move_tree');
    expect(moveTree?.inputSchema.required).toEqual(['taskId']);
  });

  it('declares optional warning in outputSchema for every title/allLists tool and documents both scan caps on tasks_search (D35, D37)', () => {
    const catalog = mcpToolCatalog();
    const withTitleOrAllLists = catalog.filter((tool) => 'taskListTitle' in tool.inputSchema.properties);
    expect(withTitleOrAllLists.length).toBe(16);
    for (const tool of withTitleOrAllLists) {
      expect(tool.outputSchema.properties.warning).toMatchObject({ type: 'string' });
      expect(tool.outputSchema.required).not.toContain('warning');
    }
    const noTitleTools = catalog.filter((tool) => !('taskListTitle' in tool.inputSchema.properties));
    for (const tool of noTitleTools) {
      expect('warning' in tool.outputSchema.properties).toBe(false);
    }
    const search = catalog.find((tool) => tool.name === 'tasks_search');
    const stoppedBy = search?.outputSchema.properties.stoppedBy;
    expect(stoppedBy && 'description' in stoppedBy ? stoppedBy.description : '').toContain('task-list');
  });

  it('warns when internal task-list enumeration hits the 20-page cap across MCP tools and resources (D35)', async () => {
    const mock = createGTasksMock();
    let listPages = 0;
    const warnings: string[] = [];
    const cappedGTasks = {
      ...mock,
      listTaskLists: async () => {
        listPages += 1;
        return {
          ok: true as const,
          value: {
            items: [{ id: TaskListId(`list_${listPages}`), title: `List ${listPages}` }],
            nextPageToken: `page_${listPages + 1}`,
          },
        };
      },
      listTasks: async () => ({ ok: true as const, value: { items: [] } }),
    };
    const service = createMcpService({
      gtasks: cappedGTasks,
      onWarning: (message) => warnings.push(message),
    });

    const listed = await service.callTool('tasks_list', { allLists: true });
    expect(listPages).toBe(20);
    expect(listed.isError).toBe(false);
    expect(listed.text).toContain('20-page');
    if (!listed.isError) expect(listed.structured.warning).toContain('20-page');

    listPages = 0;
    const searched = await service.callTool('tasks_search', { query: 'x', allLists: true });
    expect(searched.isError).toBe(false);
    expect(searched.text).toContain('20-page');
    if (!searched.isError) {
      expect(searched.structured.truncated).toBe(true);
      expect(searched.structured.stoppedBy).toBe('scan-cap');
      expect(searched.structured.warning).toContain('20-page');
    }

    listPages = 0;
    const tree = await service.callTool('tasks_tree', { allLists: true });
    expect(tree.isError).toBe(false);
    expect(tree.text).toContain('20-page');
    if (!tree.isError) expect(tree.structured.warning).toContain('20-page');

    listPages = 0;
    const missingTitle = await service.callTool('tasks_list', { taskListTitle: 'Unlisted' });
    expect(missingTitle.isError).toBe(true);
    expect(missingTitle.text).toContain('20-page');

    listPages = 0;
    const foundTitle = await service.callTool('tasks_list', { taskListTitle: 'List 1' });
    expect(foundTitle.isError).toBe(false);
    expect(foundTitle.text).toContain('20-page');

    listPages = 0;
    const resPage = await service.listTaskResources();
    expect(resPage.ok).toBe(true);
    expect(warnings.some((w) => w.includes('20-page'))).toBe(true);
  });
});

describe('Paging caps (D20, D39)', () => {
  it('stops tasks_tree after 20 pages even when Google keeps sending empty pages with a next token', async () => {
    const mock = createGTasksMock();
    mock.endlessEmptyPages();
    let pages = 0;
    const service = createMcpService({
      gtasks: {
        ...mock,
        listTasks: async (query) => {
          pages += 1;
          return mock.listTasks(query);
        },
      },
    });
    const tree = await service.callTool('tasks_tree', { taskListId: 'list_work' });
    expect(pages).toBe(20);
    expect(tree).toMatchObject({
      isError: false,
      structured: { taskLists: [{ taskList: { id: 'list_work' }, tasks: [], truncated: true }] },
    });
    expect(tree.text).toContain('(stopped after 20 pages)');

    pages = 0;
    const searched = await service.callTool('tasks_search', { query: 'x', taskListId: 'list_work' });
    expect(pages).toBe(20);
    expect(searched).toMatchObject({ isError: false, structured: { truncated: true } });

    pages = 0;
    const completed = await service.callTool('tasks_complete_tree', { taskListId: 'list_work', taskId: 'task_w1' });
    expect(pages).toBe(20);
    expect(completed.isError).toBe(true);
  });
});

describe('Tool call time limit (D44)', () => {
  const limit = 'Stopped: this tool call reached its 120s limit';

  it('stops a fanned-out read between Google calls once 120s have passed, naming how far it got', async () => {
    const clock = createClockMock();
    const mock = createGTasksMock();
    const service = createMcpService({
      gtasks: {
        ...mock,
        listTasks: async (query) => {
          clock.advance({ ms: 70_000 });
          return mock.listTasks(query);
        },
      },
      now: clock.now,
    });
    // tasklists.list at 0s, list 1 at 0s, list 2 at 70s; list 3 would start at 140s.
    const tree = await service.callTool('tasks_tree', { allLists: true });
    expect(tree).toEqual({
      isError: true,
      text: `${limit} after 3 Google Tasks API call(s) and sent nothing more`,
    });
  });

  it('says what a multi-step tool finished before the time limit stopped it', async () => {
    const clock = createClockMock();
    const mock = createGTasksMock();
    const service = createMcpService({
      gtasks: {
        ...mock,
        updateTask: async (request) => {
          clock.advance({ ms: 130_000 });
          return mock.updateTask(request);
        },
      },
      now: clock.now,
    });
    const done = await service.callTool('tasks_complete_tree', { taskId: 'task_1' });
    expect(done).toEqual({
      isError: true,
      text: `Completed 1 task(s), then failed: ${limit} after 2 Google Tasks API call(s) and sent nothing more. Still open: Buy milk (id: task_1).`,
    });

    // The next call has its own 120s.
    const again = await service.callTool('tasks_get', { taskId: 'task_1' });
    expect(again.isError).toBe(false);
  });

  it('refuses unknown tools and server-level read-only writes before looking up accounts, and names the account on 401 (D43, I1)', async () => {
    let lookups = 0;
    const mock = createGTasksMock();
    const service = createMcpService({
      gtasks: mock,
      readOnly: true,
      accounts: {
        list: async () => ({ ok: true, value: ['default', 'work'] }),
        serviceFor: async () => {
          lookups += 1;
          return { ok: false, error: 'should not be called' };
        },
      },
    });
    const unknown = await service.callTool('bogus_tool', { account: 'missing' });
    expect(unknown).toEqual({ isError: true, text: 'Unknown tool: bogus_tool' });
    const blocked = await service.callTool('tasks_create', { account: 'missing', title: 'Nope' });
    expect(blocked).toEqual({
      isError: true,
      text: 'Read-only mode is active: mutating operation "tasks_create" is refused.',
    });
    expect(lookups).toBe(0);

    mock.failNext({ kind: 'http', status: 401, message: 'unauthorized' });
    const workService = createMcpService({ gtasks: mock, account: AccountName('work') });
    const unauth = await workService.callTool('tasks_list', {});
    expect(unauth.isError).toBe(true);
    expect(unauth.text).toContain('`gtasks auth login --account work`');
  });
});
