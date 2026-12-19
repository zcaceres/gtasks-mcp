import type { TaskId, TaskListId } from '../shared/types.ts';

export const MCP_RESOURCE_URI_PREFIX = 'gtasks:///lists/' as const;
export const MCP_RESOURCE_TEMPLATE_URI = 'gtasks:///lists/{taskListId}/tasks/{taskId}' as const;
export const DEFAULT_RESOURCE_PAGE_SIZE = 20;
/** The longest one MCP tool call may keep calling Google Tasks API: checked before each call (D45). */
export const MCP_TOOL_CALL_DEADLINE_MS = 120_000;

export const MCP_TOOL_NAMES = [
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
  'tasks_indent',
  'tasks_outdent',
  'tasks_move_tree',
  'tasks_complete_tree',
  'tasks_create_many',
  'tasks_undelete',
  'accounts_list',
] as const;

export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

/** An argument naming a Task List by title, and the id argument it stands in for (D35). */
export type TaskListTitleArg =
  | { readonly titleArg: 'taskListTitle'; readonly idArg: 'taskListId' }
  | { readonly titleArg: 'destinationTasklistTitle'; readonly idArg: 'destinationTasklist' };

export type McpToolAnnotations = {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
};

export type McpJsonSchemaProperty = {
  readonly type: 'string' | 'number' | 'integer' | 'boolean';
  readonly description: string;
  readonly enum?: readonly string[];
  readonly minimum?: number;
  readonly maximum?: number;
};

export type McpToolInputSchema = {
  readonly type: 'object';
  readonly properties: Readonly<Record<string, McpJsonSchemaProperty>>;
  readonly required?: readonly string[];
  readonly additionalProperties: false;
};

/** A JSON Schema node describing part of a tool's Structured Content (D34). */
export type McpOutputSchemaNode =
  | {
      readonly type: 'string' | 'boolean' | 'integer';
      readonly description?: string;
      readonly enum?: readonly string[];
    }
  | { readonly type: 'array'; readonly description?: string; readonly items: McpOutputSchemaNode }
  | {
      readonly type: 'object';
      readonly description?: string;
      readonly properties: Readonly<Record<string, McpOutputSchemaNode>>;
      readonly required?: readonly string[];
    };

/** A tool's `outputSchema`: the shape of the Structured Content it returns on success (D34). */
export type McpToolOutputSchema = {
  readonly type: 'object';
  readonly properties: Readonly<Record<string, McpOutputSchemaNode>>;
  readonly required: readonly string[];
};

export type McpToolDefinition = {
  readonly name: McpToolName;
  readonly description: string;
  readonly inputSchema: McpToolInputSchema;
  readonly outputSchema: McpToolOutputSchema;
  readonly annotations: McpToolAnnotations;
};

export type TaskResourceTemplate = {
  readonly uriTemplate: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType: 'text/plain';
};

export type TaskResourceUri = {
  readonly taskListId: TaskListId;
  readonly taskId: TaskId;
};

export type ResourceCursor = {
  readonly l: number;
  readonly t?: string;
};

export type McpToolCall =
  | {
      readonly tool: 'tasklists_list';
      readonly args: { readonly maxResults?: number; readonly pageToken?: string };
    }
  | {
      readonly tool: 'tasklists_get';
      readonly args: { readonly taskListId: string };
    }
  | {
      readonly tool: 'tasklists_create';
      readonly args: { readonly title: string };
    }
  | {
      readonly tool: 'tasklists_update';
      readonly args: { readonly taskListId: string; readonly title: string };
    }
  | {
      readonly tool: 'tasklists_delete';
      readonly args: { readonly taskListId: string };
    }
  | {
      readonly tool: 'tasks_list';
      readonly args: {
        readonly taskListId?: string;
        readonly allLists?: boolean;
        readonly includeCompleted?: boolean;
        readonly showDeleted?: boolean;
        readonly showAssigned?: boolean;
        readonly maxResults?: number;
        readonly pageToken?: string;
        readonly dueMin?: string;
        readonly dueMax?: string;
        readonly completedMin?: string;
        readonly completedMax?: string;
        readonly updatedMin?: string;
      };
    }
  | {
      readonly tool: 'tasks_get';
      readonly args: { readonly taskListId?: string; readonly taskId: string };
    }
  | {
      readonly tool: 'tasks_search';
      readonly args: {
        readonly query: string;
        readonly taskListId?: string;
        readonly allLists?: boolean;
        readonly includeCompleted?: boolean;
        readonly maxResults?: number;
      };
    }
  | {
      readonly tool: 'tasks_tree';
      readonly args: { readonly taskListId?: string; readonly allLists?: boolean; readonly includeCompleted?: boolean };
    }
  | {
      readonly tool: 'tasks_create';
      readonly args: {
        readonly taskListId?: string;
        readonly title: string;
        readonly notes?: string;
        readonly due?: string;
        readonly deadline?: string;
        readonly parent?: string;
        readonly previous?: string;
      };
    }
  | {
      readonly tool: 'tasks_update';
      readonly args: {
        readonly taskListId?: string;
        readonly taskId: string;
        readonly title?: string;
        readonly notes?: string | null;
        readonly due?: string | null;
        readonly deadline?: string | null;
        readonly status?: 'needsAction' | 'completed';
      };
    }
  | {
      readonly tool: 'tasks_move';
      readonly args: {
        readonly taskListId?: string;
        readonly taskId: string;
        readonly destinationTasklist?: string;
        readonly parent?: string;
        readonly previous?: string;
      };
    }
  | {
      readonly tool: 'tasks_delete';
      readonly args: { readonly taskListId?: string; readonly taskId: string };
    }
  | {
      readonly tool: 'tasks_clear';
      readonly args: { readonly taskListId?: string };
    }
  | { readonly tool: 'tasks_indent'; readonly args: OneTaskArgs }
  | { readonly tool: 'tasks_outdent'; readonly args: OneTaskArgs }
  | {
      readonly tool: 'tasks_move_tree';
      readonly args: OneTaskArgs & { readonly destinationTasklist: string; readonly previous?: string };
    }
  | { readonly tool: 'tasks_complete_tree'; readonly args: OneTaskArgs }
  | { readonly tool: 'tasks_undelete'; readonly args: OneTaskArgs }
  | { readonly tool: 'accounts_list'; readonly args: Record<string, never> }
  | { readonly tool: 'tasks_create_many'; readonly args: { readonly taskListId?: string; readonly outline: string } };

/** Structured Content: the JSON object a successful tool call returns beside its text (D34). */
export type McpStructuredContent = Readonly<Record<string, unknown>>;

/** Arguments of the tools that act on one task by id (D37, D39). */
type OneTaskArgs = { readonly taskListId?: string; readonly taskId: string };

export type McpToolResult =
  | { readonly isError: false; readonly text: string; readonly structured: McpStructuredContent }
  | { readonly isError: true; readonly text: string };

export type TaskResourceItem = {
  readonly uri: string;
  readonly name: string;
  readonly mimeType: 'text/plain';
};

export type TaskResourcePage = {
  readonly resources: readonly TaskResourceItem[];
  readonly nextCursor?: string;
};

export type TaskResourceContent = {
  readonly uri: string;
  readonly mimeType: 'text/plain';
  readonly text: string;
};

export type McpErrorCode = 'invalid_request' | 'unknown_tool' | 'not_found' | 'unauthorized' | 'upstream_error';

export type McpError = {
  readonly code: McpErrorCode;
  readonly message: string;
};
