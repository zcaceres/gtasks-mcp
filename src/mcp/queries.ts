import type { TaskId, TaskListId } from '../shared/types.ts';
import {
  MCP_RESOURCE_TEMPLATE_URI,
  MCP_RESOURCE_URI_PREFIX,
  MCP_TOOL_CALL_DEADLINE_MS,
  type McpOutputSchemaNode,
  type McpToolDefinition,
  type McpToolName,
  type McpToolOutputSchema,
  type ResourceCursor,
  type TaskListTitleArg,
  type TaskResourceTemplate,
} from './nouns.ts';

const STR: McpOutputSchemaNode = { type: 'string' };

const TASK_LIST_SCHEMA: McpOutputSchemaNode = {
  type: 'object',
  description: 'A Google Task List.',
  properties: { id: STR, title: STR, updated: STR, selfLink: STR, etag: STR },
  required: ['id', 'title'],
};

const TASK_PROPERTIES: Readonly<Record<string, McpOutputSchemaNode>> = {
  id: STR,
  taskListId: STR,
  title: STR,
  notes: STR,
  status: { type: 'string', enum: ['needsAction', 'completed'] },
  due: STR,
  deadline: { type: 'string', description: 'Deadline as a calendar date YYYY-MM-DD (distinct from due).' },
  completed: STR,
  parent: { type: 'string', description: 'ID of the parent task when this is a subtask.' },
  position: STR,
  hidden: { type: 'boolean' },
  deleted: { type: 'boolean' },
  links: {
    type: 'array',
    items: { type: 'object', properties: { type: STR, description: STR, link: STR } },
  },
  webViewLink: STR,
  assignmentInfo: { type: 'object', properties: { surfaceType: STR, linkToTask: STR } },
  updated: STR,
  etag: STR,
};

const TASK_SCHEMA: McpOutputSchemaNode = {
  type: 'object',
  description: 'A Google Task. Unset fields are omitted; due is a calendar date at midnight UTC.',
  properties: TASK_PROPERTIES,
  required: ['id', 'taskListId', 'title', 'status'],
};

const NEXT_PAGE_TOKEN: McpOutputSchemaNode = {
  type: 'string',
  description: 'Pass as pageToken to fetch the next page; absent on the last page.',
};

const TASK_LIST_PAGE_OUTPUT: McpToolOutputSchema = {
  type: 'object',
  properties: { taskLists: { type: 'array', items: TASK_LIST_SCHEMA }, nextPageToken: NEXT_PAGE_TOKEN },
  required: ['taskLists'],
};
const ONE_TASK_LIST_OUTPUT: McpToolOutputSchema = {
  type: 'object',
  properties: { taskList: TASK_LIST_SCHEMA },
  required: ['taskList'],
};
const ONE_TASK_OUTPUT: McpToolOutputSchema = { type: 'object', properties: { task: TASK_SCHEMA }, required: ['task'] };

/** The Structured Content each tool returns on success (D34). */
const OUTPUT_SCHEMAS: Readonly<Record<McpToolName, McpToolOutputSchema>> = {
  tasklists_list: TASK_LIST_PAGE_OUTPUT,
  tasklists_get: ONE_TASK_LIST_OUTPUT,
  tasklists_create: ONE_TASK_LIST_OUTPUT,
  tasklists_update: ONE_TASK_LIST_OUTPUT,
  tasklists_delete: {
    type: 'object',
    properties: { deleted: { type: 'object', properties: { taskListId: STR }, required: ['taskListId'] } },
    required: ['deleted'],
  },
  tasks_list: {
    type: 'object',
    properties: { tasks: { type: 'array', items: TASK_SCHEMA }, nextPageToken: NEXT_PAGE_TOKEN },
    required: ['tasks'],
  },
  tasks_get: ONE_TASK_OUTPUT,
  tasks_search: {
    type: 'object',
    properties: {
      query: STR,
      tasks: { type: 'array', items: TASK_SCHEMA },
      truncated: {
        type: 'boolean',
        description: 'True when the search stopped before reading every task; tasks were left unsearched.',
      },
      stoppedBy: {
        type: 'string',
        enum: ['scan-cap', 'max-results'],
        description: 'When truncated: the per-list scan cap, or maxResults matches found with tasks left unread.',
      },
    },
    required: ['query', 'tasks', 'truncated'],
  },
  tasks_tree: {
    type: 'object',
    properties: {
      taskLists: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            taskList: TASK_LIST_SCHEMA,
            tasks: {
              type: 'array',
              description: 'Top-level tasks in position order; each carries its subtasks under "subtasks".',
              items: {
                type: 'object',
                properties: {
                  ...TASK_PROPERTIES,
                  subtasks: {
                    type: 'array',
                    description: 'Subtasks in position order, shaped like their parent task.',
                    items: { type: 'object', properties: TASK_PROPERTIES },
                  },
                },
                required: ['id', 'taskListId', 'title', 'status', 'subtasks'],
              },
            },
            truncated: { type: 'boolean', description: 'True when the list had more tasks than were read.' },
          },
          required: ['taskList', 'tasks', 'truncated'],
        },
      },
    },
    required: ['taskLists'],
  },
  tasks_create: ONE_TASK_OUTPUT,
  tasks_update: ONE_TASK_OUTPUT,
  tasks_move: ONE_TASK_OUTPUT,
  tasks_delete: {
    type: 'object',
    properties: {
      deleted: { type: 'object', properties: { taskListId: STR, taskId: STR }, required: ['taskListId', 'taskId'] },
    },
    required: ['deleted'],
  },
  tasks_clear: {
    type: 'object',
    properties: { cleared: { type: 'object', properties: { taskListId: STR }, required: ['taskListId'] } },
    required: ['cleared'],
  },
  tasks_indent: ONE_TASK_OUTPUT,
  tasks_outdent: ONE_TASK_OUTPUT,
  tasks_move_tree: {
    type: 'object',
    properties: {
      task: TASK_SCHEMA,
      subtasks: { type: 'array', description: 'The moved subtasks, in order.', items: TASK_SCHEMA },
    },
    required: ['task', 'subtasks'],
  },
  tasks_undelete: ONE_TASK_OUTPUT,
  accounts_list: {
    type: 'object',
    properties: {
      accounts: {
        type: 'array',
        description: 'Accounts with stored sign-ins; "default" is used when a tool gets no account.',
        items: {
          type: 'object',
          properties: { name: STR, isDefault: { type: 'boolean' } },
          required: ['name', 'isDefault'],
        },
      },
    },
    required: ['accounts'],
  },
  tasks_complete_tree: {
    type: 'object',
    properties: {
      tasks: { type: 'array', description: 'The tasks completed by this call: subtasks first.', items: TASK_SCHEMA },
    },
    required: ['tasks'],
  },
  tasks_create_many: {
    type: 'object',
    properties: {
      tasks: {
        type: 'array',
        description: 'The created top-level tasks in order, each with its created subtasks.',
        items: {
          type: 'object',
          properties: { ...TASK_PROPERTIES, subtasks: { type: 'array', items: TASK_SCHEMA } },
          required: ['id', 'taskListId', 'title', 'status', 'subtasks'],
        },
      },
    },
    required: ['tasks'],
  },
};

const BASE_TOOL_CATALOG: readonly Omit<McpToolDefinition, 'outputSchema'>[] = [
  {
    name: 'tasklists_list',
    description: 'List Google Task Lists with bounded pagination (default maxResults=20).',
    inputSchema: {
      type: 'object',
      properties: {
        maxResults: {
          type: 'integer',
          description: 'Maximum number of task lists to return (1-100, default 20).',
          minimum: 1,
          maximum: 100,
        },
        pageToken: {
          type: 'string',
          description: 'Opaque page token returned by a previous tasklists_list call.',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'tasklists_get',
    description: 'Get details for a single Google Task List by ID (supports @default).',
    inputSchema: {
      type: 'object',
      properties: {
        taskListId: {
          type: 'string',
          description: 'Task list ID (or "@default").',
        },
      },
      required: ['taskListId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'tasklists_create',
    description: 'Create a new Google Task List.',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Title of the new task list (1-1024 characters).',
        },
      },
      required: ['title'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'tasklists_update',
    description: 'Rename an existing Google Task List.',
    inputSchema: {
      type: 'object',
      properties: {
        taskListId: {
          type: 'string',
          description: 'Task list ID (or "@default").',
        },
        title: {
          type: 'string',
          description: 'New title for the task list (1-1024 characters).',
        },
      },
      required: ['taskListId', 'title'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'tasklists_delete',
    description: 'Delete a Google Task List (the @default task list cannot be deleted).',
    inputSchema: {
      type: 'object',
      properties: {
        taskListId: {
          type: 'string',
          description: 'ID of the task list to delete (cannot be "@default").',
        },
      },
      required: ['taskListId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'tasks_list',
    description:
      'List Google Tasks in @default (or a specific list, or allLists=true). Hides completed tasks by default (maxResults=20). Pages: while nextPageToken is present, more tasks are left; pass it back as pageToken with the same arguments.',
    inputSchema: {
      type: 'object',
      properties: {
        taskListId: {
          type: 'string',
          description: 'Task list ID (defaults to "@default"). Cannot be combined with allLists=true.',
        },
        allLists: {
          type: 'boolean',
          description:
            'Set true to list tasks across all task lists, list by list. Pages like a single list: follow nextPageToken to read every task. Cannot combine with taskListId.',
        },
        includeCompleted: {
          type: 'boolean',
          description: 'Include completed and hidden completed tasks (default false).',
        },
        showDeleted: {
          type: 'boolean',
          description: 'Include deleted tasks (default false).',
        },
        showAssigned: {
          type: 'boolean',
          description: 'Include externally assigned Workspace Docs/Chat tasks (default false).',
        },
        maxResults: {
          type: 'integer',
          description: 'Maximum number of tasks to return (1-100, default 20).',
          minimum: 1,
          maximum: 100,
        },
        pageToken: {
          type: 'string',
          description: 'Opaque nextPageToken from a previous tasks_list call with the same arguments.',
        },
        dueMin: {
          type: 'string',
          description: 'Lower bound for due date (YYYY-MM-DD or RFC 3339 timestamp).',
        },
        dueMax: {
          type: 'string',
          description: 'Upper bound for due date (YYYY-MM-DD or RFC 3339 timestamp).',
        },
        completedMin: {
          type: 'string',
          description: 'Lower bound for completion timestamp (YYYY-MM-DD or RFC 3339 timestamp).',
        },
        completedMax: {
          type: 'string',
          description: 'Upper bound for completion timestamp (YYYY-MM-DD or RFC 3339 timestamp).',
        },
        updatedMin: {
          type: 'string',
          description: 'Lower bound for last updated timestamp (YYYY-MM-DD or RFC 3339 timestamp).',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'tasks_get',
    description: 'Get details for a single Google Task including webViewLink and assignmentInfo.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: {
          type: 'string',
          description: 'Task ID.',
        },
        taskListId: {
          type: 'string',
          description: 'Task list ID (defaults to "@default").',
        },
      },
      required: ['taskId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'tasks_search',
    description:
      'Search Google Tasks case-insensitively across title and notes (defaults to @default, hides completed tasks).',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Non-blank search query matched against task title and notes.',
        },
        taskListId: {
          type: 'string',
          description: 'Task list ID (defaults to "@default"). Cannot combine with allLists=true.',
        },
        allLists: {
          type: 'boolean',
          description: 'Set true to search across all task lists.',
        },
        includeCompleted: {
          type: 'boolean',
          description: 'Include completed tasks in search results (default false).',
        },
        maxResults: {
          type: 'integer',
          description: 'Maximum number of matching tasks to return (1-100, default 20).',
          minimum: 1,
          maximum: 100,
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'tasks_tree',
    description:
      'Show a task list (default @default, or allLists=true) as an indented outline: each top-level task with its subtasks under it, in the order Google Tasks shows them. Hides completed tasks by default.',
    inputSchema: {
      type: 'object',
      properties: {
        taskListId: {
          type: 'string',
          description: 'Task list ID (defaults to "@default"). Cannot be combined with allLists=true.',
        },
        allLists: {
          type: 'boolean',
          description: 'Set true to outline every task list, one section each. Cannot combine with taskListId.',
        },
        includeCompleted: {
          type: 'boolean',
          description: 'Include completed and hidden completed tasks (default false).',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'tasks_create',
    description: 'Create a new Google Task or 1-level subtask with optional calendar due date and positioning.',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Task title (1-1024 characters).',
        },
        taskListId: {
          type: 'string',
          description: 'Task list ID (defaults to "@default").',
        },
        notes: {
          type: 'string',
          description: 'Optional task notes (at most 8192 characters).',
        },
        due: {
          type: 'string',
          description: 'Optional calendar due date (YYYY-MM-DD or ISO 8601 date).',
        },
        deadline: {
          type: 'string',
          description:
            'Optional deadline date (YYYY-MM-DD): when the task must be done by, distinct from due (when it is planned). Not allowed on recurring tasks.',
        },
        parent: {
          type: 'string',
          description: 'Optional parent task ID to create a subtask.',
        },
        previous: {
          type: 'string',
          description: 'Optional previous sibling task ID to position after.',
        },
      },
      required: ['title'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'tasks_update',
    description:
      'Partially update a Google Task via PATCH. Omitted fields remain unchanged; pass empty string "" for notes or due to clear.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: {
          type: 'string',
          description: 'Task ID to update.',
        },
        taskListId: {
          type: 'string',
          description: 'Task list ID (defaults to "@default").',
        },
        title: {
          type: 'string',
          description: 'Updated task title (1-1024 characters).',
        },
        notes: {
          type: 'string',
          description: 'Updated task notes (at most 8192 characters). Pass empty string "" to clear.',
        },
        due: {
          type: 'string',
          description: 'Updated calendar due date (YYYY-MM-DD or ISO 8601). Pass empty string "" to clear.',
        },
        deadline: {
          type: 'string',
          description: 'Updated deadline date (YYYY-MM-DD), distinct from due. Pass empty string "" to clear.',
        },
        status: {
          type: 'string',
          description: 'Task status ("needsAction" clears completed timestamp, or "completed").',
          enum: ['needsAction', 'completed'],
        },
      },
      required: ['taskId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'tasks_move',
    description:
      'Move, reorder, nest, un-nest, or transfer a Google Task to another list. Omitting targets moves to top-level first.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: {
          type: 'string',
          description: 'Task ID to move.',
        },
        taskListId: {
          type: 'string',
          description: 'Source task list ID (defaults to "@default").',
        },
        destinationTasklist: {
          type: 'string',
          description: 'Optional destination task list ID to transfer the task into.',
        },
        parent: {
          type: 'string',
          description: 'Optional new parent task ID (omit to make top-level).',
        },
        previous: {
          type: 'string',
          description: 'Optional previous sibling task ID to position after.',
        },
      },
      required: ['taskId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'tasks_delete',
    description: 'Delete a Google Task from a task list.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: {
          type: 'string',
          description: 'Task ID to delete.',
        },
        taskListId: {
          type: 'string',
          description: 'Task list ID (defaults to "@default").',
        },
      },
      required: ['taskId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'tasks_clear',
    description: 'Clear (hide) all completed tasks from a Google Task List (defaults to "@default").',
    inputSchema: {
      type: 'object',
      properties: {
        taskListId: {
          type: 'string',
          description: 'Task list ID (defaults to "@default").',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'tasks_indent',
    description:
      'Make a top-level task a subtask of the open task directly above it, as its last subtask (like Tab in Google Tasks). Refused for a subtask or a task that has subtasks: Google Tasks nests one level.',
    inputSchema: {
      type: 'object',
      properties: {
        taskListId: { type: 'string', description: 'Task list ID (defaults to "@default").' },
        taskId: { type: 'string', description: 'ID of the task to indent.' },
      },
      required: ['taskId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'tasks_outdent',
    description: 'Promote a subtask to a top-level task, placed right after its former parent (like Shift+Tab).',
    inputSchema: {
      type: 'object',
      properties: {
        taskListId: { type: 'string', description: 'Task list ID (defaults to "@default").' },
        taskId: { type: 'string', description: 'ID of the subtask to outdent.' },
      },
      required: ['taskId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'tasks_move_tree',
    description:
      'Move a top-level task together with its subtasks to another task list, keeping them nested under it in the same order (tasks_move moves one task only).',
    inputSchema: {
      type: 'object',
      properties: {
        taskListId: { type: 'string', description: 'Source task list ID (defaults to "@default").' },
        taskId: { type: 'string', description: 'ID of the top-level task to move with its subtasks.' },
        destinationTasklist: { type: 'string', description: 'ID of the task list to move it to.' },
        previous: {
          type: 'string',
          description: 'Optional top-level task in the destination to place it after (default: first).',
        },
      },
      required: ['taskId', 'destinationTasklist'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'tasks_complete_tree',
    description: 'Mark a task and all its open subtasks completed in one call (subtasks first, then the task).',
    inputSchema: {
      type: 'object',
      properties: {
        taskListId: { type: 'string', description: 'Task list ID (defaults to "@default").' },
        taskId: { type: 'string', description: 'ID of the task to complete with its subtasks.' },
      },
      required: ['taskId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'tasks_create_many',
    description:
      'Create up to 50 tasks in one call from an outline: one title per line, in order; an indented line becomes a subtask of the line above it. Leading "- ", "* " or "[ ] " is ignored. Example: "Groceries\\n  Milk\\n  Eggs\\nCall plumber".',
    inputSchema: {
      type: 'object',
      properties: {
        taskListId: { type: 'string', description: 'Task list ID (defaults to "@default").' },
        outline: {
          type: 'string',
          description: 'Newline-separated task titles; indent a line (spaces or tab) to make it a subtask.',
        },
      },
      required: ['outline'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'tasks_undelete',
    description:
      'Restore a deleted task (find its id with tasks_list showDeleted: true). Works until Google purges it; restores that one task only, not its subtasks.',
    inputSchema: {
      type: 'object',
      properties: {
        taskListId: { type: 'string', description: 'Task list ID (defaults to "@default").' },
        taskId: { type: 'string', description: 'ID of the deleted task to restore.' },
      },
      required: ['taskId'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'accounts_list',
    description:
      'List the Google accounts this server can use. Pass one as "account" to any other tool; without it, tools use "default".',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
];

const LIST_TITLE: TaskListTitleArg = { titleArg: 'taskListTitle', idArg: 'taskListId' };
const DESTINATION_TITLE: TaskListTitleArg = { titleArg: 'destinationTasklistTitle', idArg: 'destinationTasklist' };

/** Which title arguments each tool accepts in place of a task list id (D35). */
const TITLE_ARGS: Readonly<Record<McpToolName, readonly TaskListTitleArg[]>> = {
  tasklists_list: [],
  tasklists_get: [LIST_TITLE],
  tasklists_create: [],
  tasklists_update: [LIST_TITLE],
  tasklists_delete: [LIST_TITLE],
  tasks_list: [LIST_TITLE],
  tasks_get: [LIST_TITLE],
  tasks_search: [LIST_TITLE],
  tasks_tree: [LIST_TITLE],
  tasks_create: [LIST_TITLE],
  tasks_update: [LIST_TITLE],
  tasks_move: [LIST_TITLE, DESTINATION_TITLE],
  tasks_delete: [LIST_TITLE],
  tasks_clear: [LIST_TITLE],
  tasks_indent: [LIST_TITLE],
  tasks_outdent: [LIST_TITLE],
  tasks_move_tree: [LIST_TITLE, DESTINATION_TITLE],
  tasks_complete_tree: [LIST_TITLE],
  tasks_create_many: [LIST_TITLE],
  tasks_undelete: [LIST_TITLE],
  accounts_list: [],
};

const TITLE_ARG_DESCRIPTIONS: Readonly<Record<TaskListTitleArg['titleArg'], string>> = {
  taskListTitle:
    'Task list title, instead of taskListId: an exact match ignoring case and surrounding spaces. Refused if no list or several lists have that title.',
  destinationTasklistTitle:
    'Destination task list title, instead of destinationTasklist: an exact match ignoring case and surrounding spaces.',
};

/** Returns the title arguments a tool accepts in place of a task list id (D35). */
export const taskListTitleArgs = (tool: McpToolName): readonly TaskListTitleArg[] => TITLE_ARGS[tool];

const ACCOUNT_ARG_DESCRIPTION =
  'Optional account name from accounts_list (default: "default"), to act on another signed-in Google account.';

const withTitleArgs = (tool: Omit<McpToolDefinition, 'outputSchema'>): McpToolDefinition['inputSchema'] => {
  const extra = Object.fromEntries(
    TITLE_ARGS[tool.name].map((arg) => [
      arg.titleArg,
      { type: 'string' as const, description: TITLE_ARG_DESCRIPTIONS[arg.titleArg] },
    ]),
  );
  // A title stands in for the id, so the id is no longer required when the tool takes a title.
  const titled = new Set(TITLE_ARGS[tool.name].map((arg) => arg.idArg));
  const required = (tool.inputSchema.required ?? []).filter((key) => key !== 'taskListId' || !titled.has(key));
  // Every tool but accounts_list can act as another signed-in Account (D43).
  const account =
    tool.name === 'accounts_list' ? {} : { account: { type: 'string' as const, description: ACCOUNT_ARG_DESCRIPTION } };
  return {
    type: 'object',
    properties: { ...tool.inputSchema.properties, ...extra, ...account },
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
};

const MCP_TOOL_CATALOG: readonly McpToolDefinition[] = BASE_TOOL_CATALOG.map((tool) => ({
  ...tool,
  inputSchema: withTitleArgs(tool),
  outputSchema: OUTPUT_SCHEMAS[tool.name],
}));

const TASK_RESOURCE_TEMPLATE: TaskResourceTemplate = {
  uriTemplate: MCP_RESOURCE_TEMPLATE_URI,
  name: 'Google Task',
  description: 'Read a Google Task directly by taskListId and taskId',
  mimeType: 'text/plain',
};

const READ_ONLY_TOOL_CATALOG: readonly McpToolDefinition[] = MCP_TOOL_CATALOG.filter(
  (tool) => tool.annotations.readOnlyHint,
);

const MUTATING_TOOL_NAMES: ReadonlySet<McpToolName> = new Set(
  MCP_TOOL_CATALOG.filter((tool) => !tool.annotations.readOnlyHint).map((tool) => tool.name),
);

/** Returns the derived MCP Tool Catalog (7 read-only tools when readOnly=true, all 21 otherwise) (D8, D12, D24, D30, D32). */
export const mcpToolCatalog = (options: { readonly readOnly?: boolean } = {}): readonly McpToolDefinition[] =>
  options.readOnly === true ? READ_ONLY_TOOL_CATALOG : MCP_TOOL_CATALOG;

/** Returns true iff the MCP tool mutates Google Tasks state (D30, I1). */
export const isMutatingMcpTool = (name: McpToolName): boolean => MUTATING_TOOL_NAMES.has(name);

/** Returns the Task Resource Template (D9). */
export const taskResourceTemplate = (): TaskResourceTemplate => TASK_RESOURCE_TEMPLATE;

/** Formats a Task Resource URI gtasks:///lists/<taskListId>/tasks/<taskId> (D9). */
export const formatTaskResourceUri = (taskListId: TaskListId, taskId: TaskId): string =>
  `${MCP_RESOURCE_URI_PREFIX}${encodeURIComponent(taskListId)}/tasks/${encodeURIComponent(taskId)}`;

/** Encodes a composite resources/list cursor as opaque base64url JSON (D25). */
export const encodeResourceCursor = (cursor: ResourceCursor): string => {
  const payload = cursor.t !== undefined ? { l: cursor.l, t: cursor.t } : { l: cursor.l };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
};

/** Whether a tool call started at `startedAt` may no longer call Google Tasks API at `now` (D45). */
export const toolCallDeadlinePassed = (startedAt: Date, now: Date): boolean =>
  now.getTime() - startedAt.getTime() >= MCP_TOOL_CALL_DEADLINE_MS;

/** What a tool call stopped by its deadline says, naming how many Google Tasks API calls it made (D45). */
export const toolCallDeadlineMessage = (googleCalls: number): string =>
  `Stopped: this tool call reached its ${MCP_TOOL_CALL_DEADLINE_MS / 1000}s limit after ${googleCalls} Google Tasks API call(s) and sent nothing more`;
