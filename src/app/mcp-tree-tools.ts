import type { McpStructuredContent, McpToolCall, McpToolResult } from '../mcp/nouns.ts';
import { err, ok, type Result, type TaskId, type TaskListId } from '../shared/types.ts';
import type { TaskList } from '../tasklists/nouns.ts';
import { mapTaskListApiError } from '../tasklists/verbs.ts';
import { MAX_SEARCH_SCAN_PAGES, MAX_TASKS_RESULTS, type Task, type TaskTreeNode } from '../tasks/nouns.ts';
import { formatTaskTree, subtasksOf, taskTree } from '../tasks/queries.ts';
import {
  mapTaskApiError,
  parseTaskOutline,
  planCompleteTree,
  planMoveTree,
  validateGetTaskRequest,
  validateMoveTaskRequest,
  validateTaskTreeRequest,
} from '../tasks/verbs.ts';
import type { GTasksClientPorts } from './mcp-service.ts';
import { listAllTaskLists, TASK_LIST_SCAN_TRUNCATION_WARNING } from './shared.ts';

const okResult = (lines: readonly string[], structured: McpStructuredContent): McpToolResult => ({
  isError: false,
  text: lines.join('\n'),
  structured,
});

const errText = (message: string): McpToolResult => ({
  isError: true,
  text: message,
});

export const describeTask = (task: Task): string => `${task.title} (id: ${task.id})`;

/**
 * Reads up to `MAX_SEARCH_SCAN_PAGES` pages of `MAX_TASKS_RESULTS` tasks from one list (D39, D40),
 * reporting `truncated: true` if more pages remain.
 */
const scanListTasks = async (
  gtasks: Pick<GTasksClientPorts, 'listTasks'>,
  taskListId: TaskListId,
  options: { readonly showCompleted: boolean; readonly showHidden: boolean },
): Promise<Result<{ readonly items: readonly Task[]; readonly truncated: boolean }, string>> => {
  const items: Task[] = [];
  let pageToken: string | undefined;
  for (let pageIdx = 0; pageIdx < MAX_SEARCH_SCAN_PAGES; pageIdx++) {
    const page = await gtasks.listTasks({
      taskListId,
      maxResults: MAX_TASKS_RESULTS,
      showCompleted: options.showCompleted,
      showHidden: options.showHidden,
      showDeleted: false,
      showAssigned: false,
      ...(pageToken !== undefined ? { pageToken } : {}),
    });
    if (!page.ok) return err(mapTaskApiError(page.error, taskListId, 'task-list').message);
    items.push(...page.value.items);
    if (page.value.nextPageToken === undefined) return ok({ items, truncated: false });
    pageToken = page.value.nextPageToken;
  }
  return ok({ items, truncated: true });
};

/** Reads every open and completed (not hidden) task of a list, refusing lists above the scan cap (D40). */
const readAllTasksForMutation = async (
  gtasks: Pick<GTasksClientPorts, 'listTasks'>,
  taskListId: TaskListId,
): Promise<Result<readonly Task[], string>> => {
  const scanned = await scanListTasks(gtasks, taskListId, { showCompleted: true, showHidden: false });
  if (!scanned.ok) return scanned;
  if (scanned.value.truncated) {
    return err(
      `Task list ${taskListId} has more than ${MAX_SEARCH_SCAN_PAGES} pages of tasks; too many to plan this change safely`,
    );
  }
  return ok(scanned.value.items);
};

export const handleTasksTree = async (
  args: Extract<McpToolCall, { readonly tool: 'tasks_tree' }>['args'],
  gtasks: Pick<GTasksClientPorts, 'listTaskLists' | 'getTaskList' | 'listTasks'>,
): Promise<McpToolResult> => {
  const validated = validateTaskTreeRequest(args);
  if (!validated.ok) return errText(validated.error.message);
  const req = validated.value;

  let lists: readonly TaskList[];
  let taskListsTruncated = false;
  switch (req.kind) {
    case 'single-list': {
      const found = await gtasks.getTaskList(req.taskListId);
      if (!found.ok) return errText(mapTaskListApiError(found.error, req.taskListId).message);
      lists = [found.value];
      break;
    }
    case 'all-lists': {
      const listed = await listAllTaskLists(gtasks.listTaskLists);
      if (!listed.ok) return errText(listed.error.message);
      lists = listed.value.items;
      taskListsTruncated = listed.value.truncated;
      break;
    }
    default:
      return req satisfies never;
  }

  const sections: {
    readonly taskList: TaskList;
    readonly nodes: readonly TaskTreeNode[];
    readonly truncated: boolean;
  }[] = [];
  for (const list of lists) {
    // Read through the list's own id: @default resolves to the real id in getTaskList.
    const read = await scanListTasks(gtasks, req.kind === 'single-list' ? req.taskListId : list.id, {
      showCompleted: req.includeCompleted,
      showHidden: req.includeCompleted,
    });
    if (!read.ok) return errText(read.error);
    sections.push({ taskList: list, nodes: taskTree(read.value.items), truncated: read.value.truncated });
  }

  const toJson = (node: TaskTreeNode): Readonly<Record<string, unknown>> => ({
    ...node.task,
    subtasks: node.subtasks.map(toJson),
  });
  const lines = formatTaskTree(sections);
  return okResult(taskListsTruncated ? [...lines, TASK_LIST_SCAN_TRUNCATION_WARNING] : lines, {
    taskLists: sections.map((section) => ({
      taskList: section.taskList,
      tasks: section.nodes.map(toJson),
      truncated: section.truncated,
    })),
    ...(taskListsTruncated ? { warning: TASK_LIST_SCAN_TRUNCATION_WARNING } : {}),
  });
};

export const handleTasksMoveTree = async (
  args: Extract<McpToolCall, { readonly tool: 'tasks_move_tree' }>['args'],
  gtasks: Pick<GTasksClientPorts, 'listTasks' | 'moveTask'>,
): Promise<McpToolResult> => {
  const validated = validateMoveTaskRequest(args);
  if (!validated.ok) return errText(validated.error.message);
  const { taskListId, taskId, destinationTasklist, previous } = validated.value;
  if (destinationTasklist === undefined) return errText('destinationTasklist is required');

  const all = await readAllTasksForMutation(gtasks, taskListId);
  if (!all.ok) return errText(all.error);
  const plan = planMoveTree(all.value, taskId);
  if (!plan.ok) return errText(plan.error.message);

  const moved = await gtasks.moveTask({
    taskListId,
    taskId,
    destinationTasklist,
    ...(previous !== undefined ? { previous } : {}),
  });
  if (!moved.ok) return errText(mapTaskApiError(moved.error, taskId).message);

  // Google may or may not carry subtasks along; whatever is still in the source list moves one by one.
  const after = await readAllTasksForMutation(gtasks, taskListId);
  if (!after.ok) {
    return errText(`Moved ${describeTask(moved.value)}, but could not check its subtasks: ${after.error}`);
  }
  const left = subtasksOf(after.value, taskId);
  const carried = plan.value.filter((child) => !left.some((l) => l.id === child.id));
  const movedChildren: Task[] = [];
  let lastId: TaskId | undefined;
  if (carried.length > 0) {
    const dest = await readAllTasksForMutation(gtasks, moved.value.taskListId);
    if (dest.ok) {
      const nested = subtasksOf(dest.value, moved.value.id);
      movedChildren.push(...nested);
      lastId = nested.at(-1)?.id;
    }
  }
  for (const [index, child] of left.entries()) {
    const res = await gtasks.moveTask({
      taskListId,
      taskId: child.id,
      destinationTasklist,
      parent: moved.value.id,
      ...(lastId !== undefined ? { previous: lastId } : {}),
    });
    if (!res.ok) {
      const stuck = left.slice(index).map(describeTask).join(', ');
      return errText(
        `Moved ${describeTask(moved.value)} and ${movedChildren.length} subtask(s) to ${moved.value.taskListId}, then failed: ${mapTaskApiError(res.error, child.id).message}. Still in ${taskListId}: ${stuck}.`,
      );
    }
    movedChildren.push(res.value);
    lastId = res.value.id;
  }
  return okResult(
    [`moved ${describeTask(moved.value)} with ${movedChildren.length} subtask(s) to ${moved.value.taskListId}`],
    { task: moved.value, subtasks: movedChildren },
  );
};

export const handleTasksCompleteTree = async (
  args: Extract<McpToolCall, { readonly tool: 'tasks_complete_tree' }>['args'],
  gtasks: Pick<GTasksClientPorts, 'listTasks' | 'updateTask'>,
): Promise<McpToolResult> => {
  const validated = validateGetTaskRequest(args);
  if (!validated.ok) return errText(validated.error.message);
  const { taskListId, taskId } = validated.value;

  const all = await readAllTasksForMutation(gtasks, taskListId);
  if (!all.ok) return errText(all.error);
  const plan = planCompleteTree(all.value, taskId);
  if (!plan.ok) return errText(plan.error.message);

  const done: Task[] = [];
  for (const [index, task] of plan.value.entries()) {
    const res = await gtasks.updateTask({ taskListId, taskId: task.id, patch: { status: 'completed' } });
    if (!res.ok) {
      const open = plan.value.slice(index).map(describeTask).join(', ');
      return errText(
        `Completed ${done.length} task(s), then failed: ${mapTaskApiError(res.error, task.id).message}. Still open: ${open}.`,
      );
    }
    done.push(res.value);
  }
  return okResult([`completed ${done.length} task(s): ${done.map(describeTask).join(', ')}`], {
    tasks: done,
  });
};

export const handleTasksCreateMany = async (
  args: Extract<McpToolCall, { readonly tool: 'tasks_create_many' }>['args'],
  gtasks: Pick<GTasksClientPorts, 'createTask'>,
): Promise<McpToolResult> => {
  const listRes = validateTaskTreeRequest({
    ...(args.taskListId !== undefined ? { taskListId: args.taskListId } : {}),
  });
  if (!listRes.ok) return errText(listRes.error.message);
  if (listRes.value.kind !== 'single-list') return errText('taskListId is required');
  const taskListId = listRes.value.taskListId;

  const outline = parseTaskOutline(args.outline);
  if (!outline.ok) return errText(outline.error.message);

  const created: { readonly task: Task; readonly subtasks: Task[] }[] = [];
  const lines: string[] = [];
  const createdCount = (): number => created.reduce((n, c) => n + 1 + c.subtasks.length, 0);
  const failed = (title: string, message: string): McpToolResult =>
    errText(
      [
        `Created ${createdCount()} task(s), then failed on "${title}": ${message}. Nothing after it was created.`,
        ...lines,
      ].join('\n'),
    );

  for (const item of outline.value) {
    const previous = created.at(-1)?.task.id;
    const top = await gtasks.createTask({
      taskListId,
      title: item.title,
      ...(previous !== undefined ? { previous } : {}),
    });
    if (!top.ok) return failed(item.title, mapTaskApiError(top.error, taskListId, 'task-list').message);
    const entry: { readonly task: Task; readonly subtasks: Task[] } = { task: top.value, subtasks: [] };
    created.push(entry);
    lines.push(`- ${describeTask(top.value)}`);
    for (const title of item.subtasks) {
      const prevSub = entry.subtasks.at(-1)?.id;
      const sub = await gtasks.createTask({
        taskListId,
        title,
        parent: top.value.id,
        ...(prevSub !== undefined ? { previous: prevSub } : {}),
      });
      if (!sub.ok) return failed(title, mapTaskApiError(sub.error, taskListId, 'task-list').message);
      entry.subtasks.push(sub.value);
      lines.push(`  - ${describeTask(sub.value)}`);
    }
  }
  return okResult([`created ${createdCount()} task(s):`, ...lines], {
    tasks: created.map((c) => ({ ...c.task, subtasks: c.subtasks })),
  });
};
