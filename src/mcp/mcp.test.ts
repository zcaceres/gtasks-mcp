import { describe, expect, it } from 'bun:test';
import { createMcpService } from '../app/mcp-service.ts';
import { createGTasksMock } from '../integrations/gtasks/mock.ts';
import { TaskId, TaskListId } from '../shared/types.ts';
import { encodeResourceCursor, formatTaskResourceUri, getMcpResourceTemplate, listMcpTools } from './queries.ts';
import { decodeResourceCursor, parseMcpToolCall, parseTaskResourceUri } from './verbs.ts';

describe('MCP tool catalog & resource template (MC-1, D8, D9, D12, D24)', () => {
  it('exposes all 13 Terminology-aligned tools with flat additionalProperties:false schemas and annotations', () => {
    const tools = listMcpTools();
    expect(tools.map((t) => t.name)).toEqual([
      'tasklists_list',
      'tasklists_get',
      'tasklists_create',
      'tasklists_update',
      'tasklists_delete',
      'tasks_list',
      'tasks_get',
      'tasks_search',
      'tasks_create',
      'tasks_update',
      'tasks_move',
      'tasks_delete',
      'tasks_clear',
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

    expect(getMcpResourceTemplate()).toEqual({
      uriTemplate: 'gtasks:///lists/{taskListId}/tasks/{taskId}',
      name: 'Google Task',
      description: 'Read a Google Task directly by taskListId and taskId',
      mimeType: 'text/plain',
    });
  });
});

describe('Task Resource URI & composite cursor parsing (MC-4, MC-5, D9, D25)', () => {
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
    expect(createdList).toEqual({ isError: false, text: 'created Books (id: list_4)' });

    const readRes = await service.readTaskResource('gtasks:///lists/list_work/tasks/task_w1');
    expect(readRes.ok).toBe(true);
    if (readRes.ok) {
      expect(readRes.value.mimeType).toBe('text/plain');
      expect(readRes.value.text).toContain('title: Ship v2 release');
      expect(readRes.value.text).toContain('webViewLink: https://tasks.google.com/task/task_w1');
    }
  });
});
