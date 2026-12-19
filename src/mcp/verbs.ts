import { z } from 'zod';
import { err, ok, type Result, TaskId, TaskListId } from '../shared/types.ts';
import {
  MCP_RESOURCE_URI_PREFIX,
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

const toolSchemas = {
  tasklists_list: z
    .object({
      maxResults: z.number().optional(),
      pageToken: z.string().optional(),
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
      taskListId: z.string().optional(),
      allLists: z.boolean().optional(),
      includeCompleted: z.boolean().optional(),
      showDeleted: z.boolean().optional(),
      showAssigned: z.boolean().optional(),
      maxResults: z.number().optional(),
      pageToken: z.string().optional(),
      dueMin: z.string().optional(),
      dueMax: z.string().optional(),
      completedMin: z.string().optional(),
      completedMax: z.string().optional(),
      updatedMin: z.string().optional(),
    })
    .strict(),
  tasks_get: z
    .object({
      taskListId: z.string().optional(),
      taskId: z.string(),
    })
    .strict(),
  tasks_search: z
    .object({
      query: z.string(),
      taskListId: z.string().optional(),
      allLists: z.boolean().optional(),
      includeCompleted: z.boolean().optional(),
      maxResults: z.number().optional(),
    })
    .strict(),
  tasks_tree: z
    .object({
      taskListId: z.string().optional(),
      allLists: z.boolean().optional(),
      includeCompleted: z.boolean().optional(),
    })
    .strict(),
  tasks_create: z
    .object({
      taskListId: z.string().optional(),
      title: z.string(),
      notes: z.string().optional(),
      due: z.string().optional(),
      deadline: z.string().optional(),
      parent: z.string().optional(),
      previous: z.string().optional(),
    })
    .strict(),
  tasks_update: z
    .object({
      taskListId: z.string().optional(),
      taskId: z.string(),
      title: z.string().optional(),
      notes: z.union([z.string(), z.null()]).optional(),
      due: z.union([z.string(), z.null()]).optional(),
      deadline: z.union([z.string(), z.null()]).optional(),
      status: z.enum(['needsAction', 'completed']).optional(),
    })
    .strict(),
  tasks_move: z
    .object({
      taskListId: z.string().optional(),
      taskId: z.string(),
      destinationTasklist: z.string().optional(),
      parent: z.string().optional(),
      previous: z.string().optional(),
    })
    .strict(),
  tasks_delete: z
    .object({
      taskListId: z.string().optional(),
      taskId: z.string(),
    })
    .strict(),
  tasks_clear: z
    .object({
      taskListId: z.string().optional(),
    })
    .strict(),
  tasks_indent: z.object({ taskListId: z.string().optional(), taskId: z.string() }).strict(),
  tasks_outdent: z.object({ taskListId: z.string().optional(), taskId: z.string() }).strict(),
  tasks_move_tree: z
    .object({
      taskListId: z.string().optional(),
      taskId: z.string(),
      destinationTasklist: z.string(),
      previous: z.string().optional(),
    })
    .strict(),
  tasks_complete_tree: z.object({ taskListId: z.string().optional(), taskId: z.string() }).strict(),
  tasks_undelete: z.object({ taskListId: z.string().optional(), taskId: z.string() }).strict(),
  accounts_list: z.object({}).strict(),
  tasks_create_many: z.object({ taskListId: z.string().optional(), outline: z.string() }).strict(),
} as const;

const isMcpToolName = (name: string): name is McpToolName => Object.hasOwn(toolSchemas, name);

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

  // A "." or ".." id is a path segment a URL would collapse (D44).
  const unusable = (id: string): boolean => id.length === 0 || id === '.' || id === '..';
  if (unusable(listId) || unusable(taskId)) return invalid();
  return ok({ taskListId: TaskListId(listId), taskId: TaskId(taskId) });
};

/** Decodes an opaque base64url composite cursor (D9, D25). */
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

/** Strictly parses an incoming MCP tool invocation against the 21 canonical schemas (D8, D12, D24). */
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

  switch (name) {
    case 'tasklists_list': {
      const parsed = toolSchemas.tasklists_list.safeParse(argsInput);
      if (!parsed.success) {
        return err({
          code: 'invalid_request',
          message: `Invalid arguments for ${name}: ${formatZodIssues(parsed.error.issues)}`,
        });
      }
      const d = parsed.data;
      return ok({
        tool: name,
        args: {
          ...(d.maxResults !== undefined ? { maxResults: d.maxResults } : {}),
          ...(d.pageToken !== undefined ? { pageToken: d.pageToken } : {}),
        },
      });
    }
    case 'tasklists_get': {
      const parsed = toolSchemas.tasklists_get.safeParse(argsInput);
      if (!parsed.success) {
        return err({
          code: 'invalid_request',
          message: `Invalid arguments for ${name}: ${formatZodIssues(parsed.error.issues)}`,
        });
      }
      return ok({ tool: name, args: parsed.data });
    }
    case 'tasklists_create': {
      const parsed = toolSchemas.tasklists_create.safeParse(argsInput);
      if (!parsed.success) {
        return err({
          code: 'invalid_request',
          message: `Invalid arguments for ${name}: ${formatZodIssues(parsed.error.issues)}`,
        });
      }
      return ok({ tool: name, args: parsed.data });
    }
    case 'tasklists_update': {
      const parsed = toolSchemas.tasklists_update.safeParse(argsInput);
      if (!parsed.success) {
        return err({
          code: 'invalid_request',
          message: `Invalid arguments for ${name}: ${formatZodIssues(parsed.error.issues)}`,
        });
      }
      return ok({ tool: name, args: parsed.data });
    }
    case 'tasklists_delete': {
      const parsed = toolSchemas.tasklists_delete.safeParse(argsInput);
      if (!parsed.success) {
        return err({
          code: 'invalid_request',
          message: `Invalid arguments for ${name}: ${formatZodIssues(parsed.error.issues)}`,
        });
      }
      return ok({ tool: name, args: parsed.data });
    }
    case 'tasks_list': {
      const parsed = toolSchemas.tasks_list.safeParse(argsInput);
      if (!parsed.success) {
        return err({
          code: 'invalid_request',
          message: `Invalid arguments for ${name}: ${formatZodIssues(parsed.error.issues)}`,
        });
      }
      const d = parsed.data;
      return ok({
        tool: name,
        args: {
          ...(d.taskListId !== undefined ? { taskListId: d.taskListId } : {}),
          ...(d.allLists !== undefined ? { allLists: d.allLists } : {}),
          ...(d.includeCompleted !== undefined ? { includeCompleted: d.includeCompleted } : {}),
          ...(d.showDeleted !== undefined ? { showDeleted: d.showDeleted } : {}),
          ...(d.showAssigned !== undefined ? { showAssigned: d.showAssigned } : {}),
          ...(d.maxResults !== undefined ? { maxResults: d.maxResults } : {}),
          ...(d.pageToken !== undefined ? { pageToken: d.pageToken } : {}),
          ...(d.dueMin !== undefined ? { dueMin: d.dueMin } : {}),
          ...(d.dueMax !== undefined ? { dueMax: d.dueMax } : {}),
          ...(d.completedMin !== undefined ? { completedMin: d.completedMin } : {}),
          ...(d.completedMax !== undefined ? { completedMax: d.completedMax } : {}),
          ...(d.updatedMin !== undefined ? { updatedMin: d.updatedMin } : {}),
        },
      });
    }
    case 'tasks_get': {
      const parsed = toolSchemas.tasks_get.safeParse(argsInput);
      if (!parsed.success) {
        return err({
          code: 'invalid_request',
          message: `Invalid arguments for ${name}: ${formatZodIssues(parsed.error.issues)}`,
        });
      }
      const d = parsed.data;
      return ok({
        tool: name,
        args: {
          taskId: d.taskId,
          ...(d.taskListId !== undefined ? { taskListId: d.taskListId } : {}),
        },
      });
    }
    case 'tasks_search': {
      const parsed = toolSchemas.tasks_search.safeParse(argsInput);
      if (!parsed.success) {
        return err({
          code: 'invalid_request',
          message: `Invalid arguments for ${name}: ${formatZodIssues(parsed.error.issues)}`,
        });
      }
      const d = parsed.data;
      return ok({
        tool: name,
        args: {
          query: d.query,
          ...(d.taskListId !== undefined ? { taskListId: d.taskListId } : {}),
          ...(d.allLists !== undefined ? { allLists: d.allLists } : {}),
          ...(d.includeCompleted !== undefined ? { includeCompleted: d.includeCompleted } : {}),
          ...(d.maxResults !== undefined ? { maxResults: d.maxResults } : {}),
        },
      });
    }
    case 'tasks_tree': {
      const parsed = toolSchemas.tasks_tree.safeParse(argsInput);
      if (!parsed.success) {
        return err({
          code: 'invalid_request',
          message: `Invalid arguments for ${name}: ${formatZodIssues(parsed.error.issues)}`,
        });
      }
      const d = parsed.data;
      return ok({
        tool: name,
        args: {
          ...(d.taskListId !== undefined ? { taskListId: d.taskListId } : {}),
          ...(d.allLists !== undefined ? { allLists: d.allLists } : {}),
          ...(d.includeCompleted !== undefined ? { includeCompleted: d.includeCompleted } : {}),
        },
      });
    }
    case 'tasks_create': {
      const parsed = toolSchemas.tasks_create.safeParse(argsInput);
      if (!parsed.success) {
        return err({
          code: 'invalid_request',
          message: `Invalid arguments for ${name}: ${formatZodIssues(parsed.error.issues)}`,
        });
      }
      const d = parsed.data;
      return ok({
        tool: name,
        args: {
          title: d.title,
          ...(d.taskListId !== undefined ? { taskListId: d.taskListId } : {}),
          ...(d.notes !== undefined ? { notes: d.notes } : {}),
          ...(d.due !== undefined ? { due: d.due } : {}),
          ...(d.deadline !== undefined ? { deadline: d.deadline } : {}),
          ...(d.parent !== undefined ? { parent: d.parent } : {}),
          ...(d.previous !== undefined ? { previous: d.previous } : {}),
        },
      });
    }
    case 'tasks_update': {
      const parsed = toolSchemas.tasks_update.safeParse(argsInput);
      if (!parsed.success) {
        return err({
          code: 'invalid_request',
          message: `Invalid arguments for ${name}: ${formatZodIssues(parsed.error.issues)}`,
        });
      }
      const d = parsed.data;
      return ok({
        tool: name,
        args: {
          taskId: d.taskId,
          ...(d.taskListId !== undefined ? { taskListId: d.taskListId } : {}),
          ...(d.title !== undefined ? { title: d.title } : {}),
          ...(d.notes !== undefined ? { notes: d.notes } : {}),
          ...(d.due !== undefined ? { due: d.due } : {}),
          ...(d.deadline !== undefined ? { deadline: d.deadline } : {}),
          ...(d.status !== undefined ? { status: d.status } : {}),
        },
      });
    }
    case 'tasks_move': {
      const parsed = toolSchemas.tasks_move.safeParse(argsInput);
      if (!parsed.success) {
        return err({
          code: 'invalid_request',
          message: `Invalid arguments for ${name}: ${formatZodIssues(parsed.error.issues)}`,
        });
      }
      const d = parsed.data;
      return ok({
        tool: name,
        args: {
          taskId: d.taskId,
          ...(d.taskListId !== undefined ? { taskListId: d.taskListId } : {}),
          ...(d.destinationTasklist !== undefined ? { destinationTasklist: d.destinationTasklist } : {}),
          ...(d.parent !== undefined ? { parent: d.parent } : {}),
          ...(d.previous !== undefined ? { previous: d.previous } : {}),
        },
      });
    }
    case 'tasks_delete': {
      const parsed = toolSchemas.tasks_delete.safeParse(argsInput);
      if (!parsed.success) {
        return err({
          code: 'invalid_request',
          message: `Invalid arguments for ${name}: ${formatZodIssues(parsed.error.issues)}`,
        });
      }
      const d = parsed.data;
      return ok({
        tool: name,
        args: {
          taskId: d.taskId,
          ...(d.taskListId !== undefined ? { taskListId: d.taskListId } : {}),
        },
      });
    }
    case 'tasks_clear': {
      const parsed = toolSchemas.tasks_clear.safeParse(argsInput);
      if (!parsed.success) {
        return err({
          code: 'invalid_request',
          message: `Invalid arguments for ${name}: ${formatZodIssues(parsed.error.issues)}`,
        });
      }
      const d = parsed.data;
      return ok({
        tool: name,
        args: {
          ...(d.taskListId !== undefined ? { taskListId: d.taskListId } : {}),
        },
      });
    }
    case 'tasks_indent':
    case 'tasks_outdent':
    case 'tasks_complete_tree':
    case 'tasks_undelete': {
      const parsed = toolSchemas[name].safeParse(argsInput);
      if (!parsed.success) {
        return err({
          code: 'invalid_request',
          message: `Invalid arguments for ${name}: ${formatZodIssues(parsed.error.issues)}`,
        });
      }
      const d = parsed.data;
      const args = { taskId: d.taskId, ...(d.taskListId !== undefined ? { taskListId: d.taskListId } : {}) };
      return ok(
        name === 'tasks_indent'
          ? { tool: name, args }
          : name === 'tasks_outdent'
            ? { tool: name, args }
            : name === 'tasks_complete_tree'
              ? { tool: name, args }
              : { tool: name, args },
      );
    }
    case 'accounts_list': {
      const parsed = toolSchemas.accounts_list.safeParse(argsInput);
      if (!parsed.success) {
        return err({
          code: 'invalid_request',
          message: `Invalid arguments for ${name}: ${formatZodIssues(parsed.error.issues)}`,
        });
      }
      return ok({ tool: name, args: {} });
    }
    case 'tasks_move_tree': {
      const parsed = toolSchemas.tasks_move_tree.safeParse(argsInput);
      if (!parsed.success) {
        return err({
          code: 'invalid_request',
          message: `Invalid arguments for ${name}: ${formatZodIssues(parsed.error.issues)}`,
        });
      }
      const d = parsed.data;
      return ok({
        tool: name,
        args: {
          taskId: d.taskId,
          destinationTasklist: d.destinationTasklist,
          ...(d.taskListId !== undefined ? { taskListId: d.taskListId } : {}),
          ...(d.previous !== undefined ? { previous: d.previous } : {}),
        },
      });
    }
    case 'tasks_create_many': {
      const parsed = toolSchemas.tasks_create_many.safeParse(argsInput);
      if (!parsed.success) {
        return err({
          code: 'invalid_request',
          message: `Invalid arguments for ${name}: ${formatZodIssues(parsed.error.issues)}`,
        });
      }
      const d = parsed.data;
      return ok({
        tool: name,
        args: { outline: d.outline, ...(d.taskListId !== undefined ? { taskListId: d.taskListId } : {}) },
      });
    }
    default:
      return name satisfies never;
  }
};
