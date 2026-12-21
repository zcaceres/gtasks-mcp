import { describe, expect, it } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpService } from '../../app/mcp-service.ts';
import { createGTasksMock } from '../gtasks/mock.ts';
import { createGTasksMcpServer } from './server.ts';

const FORBIDDEN_SCHEMA_KEYS = new Set([
  '$ref',
  '$defs',
  'definitions',
  'oneOf',
  'anyOf',
  'allOf',
  'not',
  'patternProperties',
  'additionalItems',
]);

const TOOL_NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;

const walkSchemaKeys = (node: unknown, path = '$'): string[] => {
  if (typeof node !== 'object' || node === null) return [];
  const violations: string[] = [];
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      violations.push(...walkSchemaKeys(node[i], `${path}[${i}]`));
    }
    return violations;
  }
  for (const [key, value] of Object.entries(node)) {
    if (FORBIDDEN_SCHEMA_KEYS.has(key)) {
      violations.push(`Forbidden JSON Schema keyword "${key}" at ${path}`);
    }
    if (key === 'type' && Array.isArray(value)) {
      violations.push(`Union array "type" at ${path}: ${JSON.stringify(value)}`);
    }
    violations.push(...walkSchemaKeys(value, `${path}.${key}`));
  }
  return violations;
};

describe('Cross-vendor MCP 2025-11-25 conformance (MC-6, D9, D12, D23, D24, I3, I6)', () => {
  it('passes Claude, Gemini, and OpenAI JSON Schema and annotation requirements for all 19 tools', async () => {
    const mock = createGTasksMock();
    const service = createMcpService({ gtasks: mock });
    const server = createGTasksMcpServer(service);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'conformance-client', version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const { tools } = await client.listTools();
      expect(tools.length).toBe(19);

      const names = new Set<string>();
      const readOnlyNames = new Set([
        'tasklists_list',
        'tasklists_get',
        'tasks_list',
        'tasks_get',
        'tasks_search',
        'tasks_tree',
        'accounts_list',
      ]);
      const destructiveNames = new Set(['tasklists_delete', 'tasks_delete', 'tasks_clear']);
      const nonIdempotentNames = new Set(['tasklists_create', 'tasks_create', 'tasks_create_many']);

      for (const tool of tools) {
        expect(TOOL_NAME_RE.test(tool.name)).toBe(true);
        expect(names.has(tool.name)).toBe(false);
        names.add(tool.name);

        expect(typeof tool.description).toBe('string');
        expect((tool.description ?? '').trim().length).toBeGreaterThan(10);

        const schema = tool.inputSchema;
        expect(schema.type).toBe('object');
        expect(schema.additionalProperties).toBe(false);
        expect(walkSchemaKeys(schema)).toEqual([]);

        const properties = schema.properties ?? {};
        for (const reqKey of schema.required ?? []) {
          expect(Object.hasOwn(properties, reqKey)).toBe(true);
        }
        for (const [propName, propDef] of Object.entries(properties)) {
          expect(typeof propDef).toBe('object');
          expect(propDef).not.toBeNull();
          if (typeof propDef === 'object' && propDef !== null) {
            const typeVal = 'type' in propDef ? propDef.type : undefined;
            const descVal = 'description' in propDef ? propDef.description : undefined;
            expect(['string', 'number', 'integer', 'boolean']).toContain(String(typeVal));
            expect(typeof descVal).toBe('string');
            expect(String(descVal).trim().length).toBeGreaterThan(3);
            if ('enum' in propDef) {
              expect(typeVal).toBe('string');
              expect(Array.isArray(propDef.enum)).toBe(true);
            }
          }
          expect(propName.length).toBeGreaterThan(0);
        }

        const ann = tool.annotations;
        expect(ann?.readOnlyHint).toBe(readOnlyNames.has(tool.name));
        expect(ann?.destructiveHint).toBe(destructiveNames.has(tool.name));
        expect(ann?.idempotentHint).toBe(!nonIdempotentNames.has(tool.name));
        expect(ann?.openWorldHint).toBe(true);
      }

      // Reject unknown tool & extra keys on every tool without crashing
      const unknown = await client.callTool({ name: 'nonexistent_tool', arguments: {} });
      expect(unknown.isError).toBe(true);

      for (const tool of tools) {
        const extra = await client.callTool({ name: tool.name, arguments: { __unexpected__: 1 } });
        expect(extra.isError).toBe(true);
        const text =
          Array.isArray(extra.content) && extra.content[0] && 'text' in extra.content[0] ? extra.content[0].text : '';
        expect(text).toContain('unrecognized key(s)');

        if (Array.isArray(tool.inputSchema.required) && tool.inputSchema.required.length > 0) {
          const missing = await client.callTool({ name: tool.name, arguments: {} });
          expect(missing.isError).toBe(true);
        }
      }

      // tasks_update accepts both "" and null at runtime while advertising flat string schema (D24)
      const clearViaEmpty = await client.callTool({
        name: 'tasks_update',
        arguments: { taskId: 'task_1', notes: '', due: '' },
      });
      expect(clearViaEmpty.isError).toBe(false);

      const clearViaNull = await client.callTool({
        name: 'tasks_update',
        arguments: { taskId: 'task_1', notes: null, due: null },
      });
      expect(clearViaNull.isError).toBe(false);

      // Secret redaction on upstream failures (I6)
      mock.failNext({ kind: 'http', status: 500, message: 'failed Authorization: Bearer ya29.super-secret-leak' });
      const failed = await client.callTool({ name: 'tasks_list', arguments: {} });
      expect(failed.isError).toBe(true);
      const errText =
        Array.isArray(failed.content) && failed.content[0] && 'text' in failed.content[0] ? failed.content[0].text : '';
      expect(errText).not.toContain('ya29.super-secret-leak');
      expect(errText).toContain('[REDACTED]');

      // resources/list omits nextCursor on completion and never emits nextCursor: null (D9, #23)
      const allResources = await client.listResources();
      expect(allResources.nextCursor).toBeUndefined();
      expect('nextCursor' in allResources).toBe(false);
    } finally {
      await client.close();
      await server.close();
    }
  });
});

describe('Structured Content and outputSchema (D37)', () => {
  it('advertises a portable outputSchema on every tool and returns Structured Content the SDK client validates', async () => {
    const mock = createGTasksMock();
    const service = createMcpService({ gtasks: mock });
    const server = createGTasksMcpServer(service);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'structured-client', version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const { tools } = await client.listTools();
      for (const tool of tools) {
        expect(tool.outputSchema?.type).toBe('object');
        expect(walkSchemaKeys(tool.outputSchema)).toEqual([]);
      }

      // The SDK client validates structuredContent against the advertised outputSchema and throws on mismatch.
      const lists = await client.callTool({ name: 'tasklists_list', arguments: {} });
      expect(lists.isError).toBe(false);
      expect(lists.structuredContent).toMatchObject({ taskLists: expect.any(Array) });

      const tasks = await client.callTool({
        name: 'tasks_list',
        arguments: { allLists: true, includeCompleted: true },
      });
      expect(tasks.isError).toBe(false);
      expect(tasks.structuredContent).toMatchObject({ tasks: expect.any(Array) });

      const created = await client.callTool({ name: 'tasks_create', arguments: { title: 'Structured' } });
      expect(created.structuredContent).toMatchObject({ task: { title: 'Structured', status: 'needsAction' } });

      const tree = await client.callTool({ name: 'tasks_tree', arguments: { includeCompleted: true } });
      expect(tree.isError).toBe(false);
      expect(tree.structuredContent).toMatchObject({
        taskLists: [{ taskList: { id: 'list_default', title: 'My Tasks' }, truncated: false }],
      });
      const treeText = tree.content;
      expect(JSON.stringify(tree.structuredContent)).toContain(
        '"subtasks":[{"id":"task_3","taskListId":"list_default","title":"Check pantry"',
      );
      expect(Array.isArray(treeText)).toBe(true);

      const failed = await client.callTool({ name: 'tasks_get', arguments: { taskId: 'nope' } });
      expect(failed.isError).toBe(true);
      expect(failed.structuredContent).toBeUndefined();
    } finally {
      await client.close();
      await server.close();
    }
  });
});
