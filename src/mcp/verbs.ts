import { z } from 'zod';
import { isDisallowedIdSegment } from '../shared/ids.ts';
import { err, ok, type Result, TaskId, TaskListId } from '../shared/types.ts';
import {
  MCP_RESOURCE_URI_PREFIX,
  MCP_TOOL_NAMES,
  type McpError,
  type McpToolCall,
  type McpToolName,
  type ResourceCursor,
  type TaskResourceUri,
} from './nouns.ts';

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

const cursorSchema = z
  .object({
    l: z.number().int().min(0),
    t: z.string().min(1).optional(),
  })
  .strict();

const optStr = z.exactOptional(z.string());
const optBool = z.exactOptional(z.boolean());
const optNum = z.exactOptional(z.number());
const optNullableStr = z.exactOptional(z.union([z.string(), z.null()]));

const oneTaskSchema = z.object({ taskListId: optStr, taskId: z.string() }).strict();

const toolSchemas = {
  tasklists_list: z
    .object({
      maxResults: optNum,
      pageToken: optStr,
    })
    .strict(),
  tasklists_get: z
    .object({
      taskListId: z.string(),
    })
    .strict(),
  tasklists_create: z
    .object({
      title: z.string(),
    })
    .strict(),
  tasklists_update: z
    .object({
      taskListId: z.string(),
      title: z.string(),
    })
    .strict(),
  tasklists_delete: z
    .object({
      taskListId: z.string(),
    })
    .strict(),
  tasks_list: z
    .object({
      taskListId: optStr,
      allLists: optBool,
      includeCompleted: optBool,
      showDeleted: optBool,
      showAssigned: optBool,
      maxResults: optNum,
      pageToken: optStr,
      dueMin: optStr,
      dueMax: optStr,
      completedMin: optStr,
      completedMax: optStr,
      updatedMin: optStr,
    })
    .strict(),
  tasks_get: oneTaskSchema,
  tasks_search: z
    .object({
      query: z.string(),
      taskListId: optStr,
      allLists: optBool,
      includeCompleted: optBool,
      maxResults: optNum,
    })
    .strict(),
  tasks_tree: z
    .object({
      taskListId: optStr,
      allLists: optBool,
      includeCompleted: optBool,
    })
    .strict(),
  tasks_create: z
    .object({
      taskListId: optStr,
      title: z.string(),
      notes: optStr,
      due: optStr,
      deadline: optStr,
      parent: optStr,
      previous: optStr,
    })
    .strict(),
  tasks_update: z
    .object({
      taskListId: optStr,
      taskId: z.string(),
      title: optStr,
      notes: optNullableStr,
      due: optNullableStr,
      deadline: optNullableStr,
      status: z.exactOptional(z.enum(['needsAction', 'completed'])),
    })
    .strict(),
  tasks_move: z
    .object({
      taskListId: optStr,
      taskId: z.string(),
      destinationTasklist: optStr,
      parent: optStr,
      previous: optStr,
    })
    .strict(),
  tasks_delete: oneTaskSchema,
  tasks_clear: z
    .object({
      taskListId: optStr,
    })
    .strict(),
  tasks_move_tree: z
    .object({
      taskListId: optStr,
      taskId: z.string(),
      destinationTasklist: z.string(),
      previous: optStr,
    })
    .strict(),
  tasks_complete_tree: oneTaskSchema,
  tasks_undelete: oneTaskSchema,
  accounts_list: z.object({}).strict(),
  tasks_create_many: z.object({ taskListId: optStr, outline: z.string() }).strict(),
} satisfies Readonly<Record<McpToolName, z.ZodObject<z.ZodRawShape>>>;

const MCP_TOOL_NAME_SET: ReadonlySet<string> = new Set(MCP_TOOL_NAMES);
const isMcpToolName = (name: string): name is McpToolName => MCP_TOOL_NAME_SET.has(name);

const formatZodIssues = (issues: readonly z.core.$ZodIssue[]): string => {
  return issues
    .map((issue) => {
      if (issue.code === 'unrecognized_keys' && 'keys' in issue && Array.isArray(issue.keys)) {
        return `unrecognized key(s) in object: ${issue.keys.join(', ')}`;
      }
      const path = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
      return `${path}${issue.message}`;
    })
    .join('; ');
};

/** Drops explicit `undefined` values for known schema keys while keeping unknown keys intact for `.strict()`. */
const omitUndefinedKnownKeys = (
  argsInput: object,
  shape: Readonly<Record<string, unknown>>,
): Record<string, unknown> => {
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(argsInput)) {
    if (value === undefined && Object.hasOwn(shape, key)) continue;
    cleaned[key] = value;
  }
  return cleaned;
};

const parseToolArgs = <T>(
  name: McpToolName,
  schema: z.ZodType<T> & { readonly shape: Readonly<Record<string, unknown>> },
  argsInput: object,
  build: (args: T) => McpToolCall,
): Result<McpToolCall, McpError> => {
  const parsed = schema.safeParse(omitUndefinedKnownKeys(argsInput, schema.shape));
  if (!parsed.success) {
    return err({
      code: 'invalid_request',
      message: `Invalid arguments for ${name}: ${formatZodIssues(parsed.error.issues)}`,
    });
  }
  return ok(build(parsed.data));
};

const toolParsers: Readonly<Record<McpToolName, (argsInput: object) => Result<McpToolCall, McpError>>> = {
  tasklists_list: (a) =>
    parseToolArgs('tasklists_list', toolSchemas.tasklists_list, a, (args) => ({ tool: 'tasklists_list', args })),
  tasklists_get: (a) =>
    parseToolArgs('tasklists_get', toolSchemas.tasklists_get, a, (args) => ({ tool: 'tasklists_get', args })),
  tasklists_create: (a) =>
    parseToolArgs('tasklists_create', toolSchemas.tasklists_create, a, (args) => ({ tool: 'tasklists_create', args })),
  tasklists_update: (a) =>
    parseToolArgs('tasklists_update', toolSchemas.tasklists_update, a, (args) => ({ tool: 'tasklists_update', args })),
  tasklists_delete: (a) =>
    parseToolArgs('tasklists_delete', toolSchemas.tasklists_delete, a, (args) => ({ tool: 'tasklists_delete', args })),
  tasks_list: (a) => parseToolArgs('tasks_list', toolSchemas.tasks_list, a, (args) => ({ tool: 'tasks_list', args })),
  tasks_get: (a) => parseToolArgs('tasks_get', toolSchemas.tasks_get, a, (args) => ({ tool: 'tasks_get', args })),
  tasks_search: (a) =>
    parseToolArgs('tasks_search', toolSchemas.tasks_search, a, (args) => ({ tool: 'tasks_search', args })),
  tasks_tree: (a) => parseToolArgs('tasks_tree', toolSchemas.tasks_tree, a, (args) => ({ tool: 'tasks_tree', args })),
  tasks_create: (a) =>
    parseToolArgs('tasks_create', toolSchemas.tasks_create, a, (args) => ({ tool: 'tasks_create', args })),
  tasks_update: (a) =>
    parseToolArgs('tasks_update', toolSchemas.tasks_update, a, (args) => ({ tool: 'tasks_update', args })),
  tasks_move: (a) => parseToolArgs('tasks_move', toolSchemas.tasks_move, a, (args) => ({ tool: 'tasks_move', args })),
  tasks_delete: (a) =>
    parseToolArgs('tasks_delete', toolSchemas.tasks_delete, a, (args) => ({ tool: 'tasks_delete', args })),
  tasks_clear: (a) =>
    parseToolArgs('tasks_clear', toolSchemas.tasks_clear, a, (args) => ({ tool: 'tasks_clear', args })),
  tasks_move_tree: (a) =>
    parseToolArgs('tasks_move_tree', toolSchemas.tasks_move_tree, a, (args) => ({ tool: 'tasks_move_tree', args })),
  tasks_complete_tree: (a) =>
    parseToolArgs('tasks_complete_tree', toolSchemas.tasks_complete_tree, a, (args) => ({
      tool: 'tasks_complete_tree',
      args,
    })),
  tasks_undelete: (a) =>
    parseToolArgs('tasks_undelete', toolSchemas.tasks_undelete, a, (args) => ({ tool: 'tasks_undelete', args })),
  accounts_list: (a) =>
    parseToolArgs('accounts_list', toolSchemas.accounts_list, a, () => ({ tool: 'accounts_list', args: {} })),
  tasks_create_many: (a) =>
    parseToolArgs('tasks_create_many', toolSchemas.tasks_create_many, a, (args) => ({
      tool: 'tasks_create_many',
      args,
    })),
};

/** Parses gtasks:///lists/<taskListId>/tasks/<taskId> strictly at the edge (D9). */
export const parseTaskResourceUri = (uri: string): Result<TaskResourceUri, McpError> => {
  const invalid = (): Result<TaskResourceUri, McpError> =>
    err({
      code: 'invalid_request',
      message: `Invalid Task Resource URI "${uri}": expected gtasks:///lists/<taskListId>/tasks/<taskId>`,
    });

  if (!uri.startsWith(MCP_RESOURCE_URI_PREFIX) || uri.includes('?') || uri.includes('#')) {
    return invalid();
  }
  const rest = uri.slice(MCP_RESOURCE_URI_PREFIX.length);
  const parts = rest.split('/');
  if (parts.length !== 3) return invalid();

  const [rawList, literalTasks, rawTask] = parts;
  if (!rawList || literalTasks !== 'tasks' || !rawTask) return invalid();

  let listId: string;
  let taskId: string;
  try {
    listId = decodeURIComponent(rawList).trim();
    taskId = decodeURIComponent(rawTask).trim();
  } catch {
    return invalid();
  }

  // A "." or ".." id is a path segment a URL would collapse (D34).
  if (isDisallowedIdSegment(listId) || isDisallowedIdSegment(taskId)) return invalid();
  return ok({ taskListId: TaskListId(listId), taskId: TaskId(taskId) });
};

/** Decodes an opaque base64url composite cursor (D9). */
export const decodeResourceCursor = (raw: string): Result<ResourceCursor, McpError> => {
  if (raw.length === 0 || !BASE64URL_RE.test(raw)) {
    return err({ code: 'invalid_request', message: 'Invalid resource cursor' });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    return err({ code: 'invalid_request', message: 'Invalid resource cursor' });
  }
  const validated = cursorSchema.safeParse(parsed);
  if (!validated.success) {
    return err({ code: 'invalid_request', message: 'Invalid resource cursor' });
  }
  return ok({
    l: validated.data.l,
    ...(validated.data.t !== undefined ? { t: validated.data.t } : {}),
  });
};

/** Strictly parses an incoming MCP tool invocation against the 19 canonical schemas (D8, D12, D24). */
export const parseMcpToolCall = (name: string, rawArgs: unknown): Result<McpToolCall, McpError> => {
  if (!isMcpToolName(name)) {
    return err({ code: 'unknown_tool', message: `Unknown tool: ${name}` });
  }
  const argsInput = rawArgs === undefined ? {} : rawArgs;
  if (typeof argsInput !== 'object' || argsInput === null || Array.isArray(argsInput)) {
    return err({
      code: 'invalid_request',
      message: `Invalid arguments for ${name}: expected an object`,
    });
  }
  return toolParsers[name](argsInput);
};
