import { err, ok, type TaskListId } from '../../src/shared/types.ts';
import { MAX_SEARCH_SCAN_PAGES, type Task, type TaskStatus } from '../../src/tasks/nouns.ts';
import { filterTasksByQuery, formatSearchResult, formatTaskDetail, formatTaskPage } from '../../src/tasks/queries.ts';
import {
  mapTaskApiError,
  validateClearTasksRequest,
  validateCreateTaskRequest,
  validateDeleteTaskRequest,
  validateGetTaskRequest,
  validateListTasksRequest,
  validateMoveTaskRequest,
  validateSearchTasksRequest,
  validateUpdateTaskRequest,
} from '../../src/tasks/verbs.ts';
import type { Command } from '../command.ts';

export const listTasksCommand: Command = {
  kind: 'domain',
  usage:
    'list-tasks [--list <id>] [--all-lists] [--include-completed] [--show-assigned] [--show-deleted] [--max-results <n>] [--page-token <t>] [--due-min <d>] [--due-max <d>]',
  summary: 'list Google Tasks with safe defaults and optional filters',
  run: async (args, world) => {
    let taskListId: string | undefined;
    let allLists = false;
    let includeCompleted = false;
    let showAssigned = false;
    let showDeleted = false;
    let maxResults: number | undefined;
    let pageToken: string | undefined;
    let dueMin: string | undefined;
    let dueMax: string | undefined;

    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--all-lists') {
        allLists = true;
      } else if (arg === '--include-completed') {
        includeCompleted = true;
      } else if (arg === '--show-assigned') {
        showAssigned = true;
      } else if (arg === '--show-deleted') {
        showDeleted = true;
      } else if (arg === '--list') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${listTasksCommand.usage}`);
        taskListId = val;
      } else if (arg === '--max-results') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${listTasksCommand.usage}`);
        maxResults = Number(val);
      } else if (arg === '--page-token') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${listTasksCommand.usage}`);
        pageToken = val;
      } else if (arg === '--due-min') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${listTasksCommand.usage}`);
        dueMin = val;
      } else if (arg === '--due-max') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${listTasksCommand.usage}`);
        dueMax = val;
      } else {
        return err(`usage: ${listTasksCommand.usage}`);
      }
    }

    const validated = validateListTasksRequest({
      ...(taskListId !== undefined ? { taskListId } : {}),
      ...(allLists ? { allLists } : {}),
      ...(includeCompleted ? { includeCompleted } : {}),
      ...(showAssigned ? { showAssigned } : {}),
      ...(showDeleted ? { showDeleted } : {}),
      ...(maxResults !== undefined ? { maxResults } : {}),
      ...(pageToken !== undefined ? { pageToken } : {}),
      ...(dueMin !== undefined ? { dueMin } : {}),
      ...(dueMax !== undefined ? { dueMax } : {}),
    });
    if (!validated.ok) return err(validated.error.message);

    const req = validated.value;
    switch (req.kind) {
      case 'single-list': {
        const page = await world.gtasks.listTasks(req);
        if (!page.ok) return err(mapTaskApiError(page.error, req.taskListId, 'task-list').message);
        return ok(formatTaskPage(page.value));
      }
      case 'all-lists': {
        const listsRes = await world.gtasks.listTaskLists({ maxResults: 100 });
        if (!listsRes.ok) return err(mapTaskApiError(listsRes.error).message);
        const combined: Task[] = [];
        for (const list of listsRes.value.items) {
          const remaining = req.maxResults - combined.length;
          if (remaining <= 0) break;
          const page = await world.gtasks.listTasks({
            ...req,
            taskListId: list.id,
            maxResults: remaining,
          });
          if (!page.ok) return err(mapTaskApiError(page.error).message);
          combined.push(...page.value.items);
        }
        return ok(formatTaskPage({ items: combined }, { includeListId: true }));
      }
      default:
        return req satisfies never;
    }
  },
};

export const getTaskCommand: Command = {
  kind: 'domain',
  usage: 'get-task <taskId> [--list <id>]',
  summary: 'get a single Google Task by ID',
  run: async (args, world) => {
    let taskId: string | undefined;
    let taskListId: string | undefined;

    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--list') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${getTaskCommand.usage}`);
        taskListId = val;
      } else if (taskId === undefined && arg !== undefined) {
        taskId = arg;
      } else {
        return err(`usage: ${getTaskCommand.usage}`);
      }
    }

    if (taskId === undefined) return err(`usage: ${getTaskCommand.usage}`);
    const validated = validateGetTaskRequest({
      taskId,
      ...(taskListId !== undefined ? { taskListId } : {}),
    });
    if (!validated.ok) return err(validated.error.message);

    const found = await world.gtasks.getTask(validated.value.taskListId, validated.value.taskId);
    if (!found.ok) return err(mapTaskApiError(found.error, validated.value.taskId).message);
    return ok(formatTaskDetail(found.value));
  },
};

export const searchTasksCommand: Command = {
  kind: 'domain',
  usage: 'search-tasks <query> [--list <id>] [--all-lists] [--include-completed] [--max-results <n>]',
  summary: 'search Google Tasks by title and notes with accurate match count',
  run: async (args, world) => {
    let query: string | undefined;
    let taskListId: string | undefined;
    let allLists = false;
    let includeCompleted = false;
    let maxResults: number | undefined;

    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--all-lists') {
        allLists = true;
      } else if (arg === '--include-completed') {
        includeCompleted = true;
      } else if (arg === '--list') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${searchTasksCommand.usage}`);
        taskListId = val;
      } else if (arg === '--max-results') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${searchTasksCommand.usage}`);
        maxResults = Number(val);
      } else if (query === undefined && arg !== undefined) {
        query = arg;
      } else {
        return err(`usage: ${searchTasksCommand.usage}`);
      }
    }

    if (query === undefined) return err(`usage: ${searchTasksCommand.usage}`);
    const validated = validateSearchTasksRequest({
      query,
      ...(taskListId !== undefined ? { taskListId } : {}),
      ...(allLists ? { allLists } : {}),
      ...(includeCompleted ? { includeCompleted } : {}),
      ...(maxResults !== undefined ? { maxResults } : {}),
    });
    if (!validated.ok) return err(validated.error.message);

    const req = validated.value;
    const collectMatchesInList = async (
      listId: TaskListId,
      remaining: number,
    ): Promise<
      | { ok: true; value: { readonly items: readonly Task[]; readonly truncated: boolean } }
      | { ok: false; error: string }
    > => {
      const found: Task[] = [];
      let pageToken: string | undefined;
      let truncated = false;
      for (let pageIndex = 0; pageIndex < MAX_SEARCH_SCAN_PAGES; pageIndex++) {
        const page = await world.gtasks.listTasks({
          taskListId: listId,
          maxResults: 100,
          showCompleted: req.includeCompleted,
          showHidden: req.includeCompleted,
          showDeleted: false,
          showAssigned: false,
          ...(pageToken !== undefined ? { pageToken } : {}),
        });
        if (!page.ok) return err(mapTaskApiError(page.error, listId, 'task-list').message);
        const pageMatches = filterTasksByQuery(page.value.items, req.query, remaining - found.length);
        found.push(...pageMatches);
        if (found.length >= remaining || page.value.nextPageToken === undefined) break;
        if (pageIndex === MAX_SEARCH_SCAN_PAGES - 1) {
          truncated = true;
          break;
        }
        pageToken = page.value.nextPageToken;
      }
      return ok({ items: found, truncated });
    };

    switch (req.kind) {
      case 'single-list': {
        const matched = await collectMatchesInList(req.taskListId, req.maxResults);
        if (!matched.ok) return matched;
        return ok(
          formatSearchResult({
            query: req.query,
            items: matched.value.items,
            ...(matched.value.truncated ? { truncated: true } : {}),
          }),
        );
      }
      case 'all-lists': {
        const listsRes = await world.gtasks.listTaskLists({ maxResults: 100 });
        if (!listsRes.ok) return err(mapTaskApiError(listsRes.error).message);
        const matched: Task[] = [];
        let truncated = false;
        for (const list of listsRes.value.items) {
          const remaining = req.maxResults - matched.length;
          if (remaining <= 0) break;
          const listMatches = await collectMatchesInList(list.id, remaining);
          if (!listMatches.ok) return listMatches;
          matched.push(...listMatches.value.items);
          if (listMatches.value.truncated) truncated = true;
        }
        return ok(
          formatSearchResult(
            { query: req.query, items: matched, ...(truncated ? { truncated: true } : {}) },
            { includeListId: true },
          ),
        );
      }
      default:
        return req satisfies never;
    }
  },
};

export const clearCompletedTasksCommand: Command = {
  kind: 'domain',
  usage: 'clear-completed-tasks [--list <id>]',
  summary: 'clear completed tasks from a Google Task List (default @default)',
  run: async (args, world) => {
    let taskListId: string | undefined;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--list') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${clearCompletedTasksCommand.usage}`);
        taskListId = val;
      } else {
        return err(`usage: ${clearCompletedTasksCommand.usage}`);
      }
    }

    const validated = validateClearTasksRequest({
      ...(taskListId !== undefined ? { taskListId } : {}),
    });
    if (!validated.ok) return err(validated.error.message);

    const cleared = await world.gtasks.clearTasks(validated.value.taskListId);
    if (!cleared.ok) return err(mapTaskApiError(cleared.error, validated.value.taskListId, 'task-list').message);
    return ok([`cleared completed tasks from ${validated.value.taskListId}`]);
  },
};

export const createTaskCommand: Command = {
  kind: 'domain',
  usage: 'create-task <title> [--list <id>] [--notes <text>] [--due <date>] [--parent <id>] [--previous <id>]',
  summary: 'create a Google Task or subtask',
  run: async (args, world) => {
    let title: string | undefined;
    let taskListId: string | undefined;
    let notes: string | undefined;
    let due: string | undefined;
    let parent: string | undefined;
    let previous: string | undefined;

    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--list') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${createTaskCommand.usage}`);
        taskListId = val;
      } else if (arg === '--notes') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${createTaskCommand.usage}`);
        notes = val;
      } else if (arg === '--due') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${createTaskCommand.usage}`);
        due = val;
      } else if (arg === '--parent') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${createTaskCommand.usage}`);
        parent = val;
      } else if (arg === '--previous') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${createTaskCommand.usage}`);
        previous = val;
      } else if (title === undefined && arg !== undefined) {
        title = arg;
      } else {
        return err(`usage: ${createTaskCommand.usage}`);
      }
    }

    if (title === undefined) return err(`usage: ${createTaskCommand.usage}`);
    const validated = validateCreateTaskRequest({
      title,
      ...(taskListId !== undefined ? { taskListId } : {}),
      ...(notes !== undefined ? { notes } : {}),
      ...(due !== undefined ? { due } : {}),
      ...(parent !== undefined ? { parent } : {}),
      ...(previous !== undefined ? { previous } : {}),
    });
    if (!validated.ok) return err(validated.error.message);

    const created = await world.gtasks.createTask(validated.value);
    if (!created.ok) return err(mapTaskApiError(created.error, validated.value.taskListId, 'task-list').message);
    return ok([`created ${created.value.title} (id: ${created.value.id})`]);
  },
};

export const updateTaskCommand: Command = {
  kind: 'domain',
  usage:
    'update-task <taskId> [--list <id>] [--title <t>] [--notes <t>] [--clear-notes] [--due <d>] [--clear-due] [--status <needsAction|completed>]',
  summary: 'partially update a Google Task via PATCH',
  run: async (args, world) => {
    let taskId: string | undefined;
    let taskListId: string | undefined;
    let title: string | undefined;
    let notes: string | null | undefined;
    let due: string | null | undefined;
    let status: TaskStatus | undefined;

    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--list') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${updateTaskCommand.usage}`);
        taskListId = val;
      } else if (arg === '--title') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${updateTaskCommand.usage}`);
        title = val;
      } else if (arg === '--notes') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${updateTaskCommand.usage}`);
        notes = val;
      } else if (arg === '--clear-notes') {
        notes = null;
      } else if (arg === '--due') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${updateTaskCommand.usage}`);
        due = val;
      } else if (arg === '--clear-due') {
        due = null;
      } else if (arg === '--status') {
        const val = args[++i];
        if (val !== 'needsAction' && val !== 'completed') {
          return err('status must be needsAction or completed');
        }
        status = val;
      } else if (taskId === undefined && arg !== undefined) {
        taskId = arg;
      } else {
        return err(`usage: ${updateTaskCommand.usage}`);
      }
    }

    if (taskId === undefined) return err(`usage: ${updateTaskCommand.usage}`);
    const validated = validateUpdateTaskRequest({
      taskId,
      ...(taskListId !== undefined ? { taskListId } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(notes !== undefined ? { notes } : {}),
      ...(due !== undefined ? { due } : {}),
      ...(status !== undefined ? { status } : {}),
    });
    if (!validated.ok) return err(validated.error.message);

    const updated = await world.gtasks.updateTask(validated.value);
    if (!updated.ok) return err(mapTaskApiError(updated.error, validated.value.taskId).message);
    return ok([`updated ${updated.value.title} (id: ${updated.value.id})`]);
  },
};

export const moveTaskCommand: Command = {
  kind: 'domain',
  usage: 'move-task <taskId> [--list <id>] [--destination-list <id>] [--parent <id>] [--previous <id>]',
  summary: 'move or reorder a Google Task within or across task lists',
  run: async (args, world) => {
    let taskId: string | undefined;
    let taskListId: string | undefined;
    let destinationTasklist: string | undefined;
    let parent: string | undefined;
    let previous: string | undefined;

    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--list') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${moveTaskCommand.usage}`);
        taskListId = val;
      } else if (arg === '--destination-list') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${moveTaskCommand.usage}`);
        destinationTasklist = val;
      } else if (arg === '--parent') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${moveTaskCommand.usage}`);
        parent = val;
      } else if (arg === '--previous') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${moveTaskCommand.usage}`);
        previous = val;
      } else if (taskId === undefined && arg !== undefined) {
        taskId = arg;
      } else {
        return err(`usage: ${moveTaskCommand.usage}`);
      }
    }

    if (taskId === undefined) return err(`usage: ${moveTaskCommand.usage}`);
    const validated = validateMoveTaskRequest({
      taskId,
      ...(taskListId !== undefined ? { taskListId } : {}),
      ...(destinationTasklist !== undefined ? { destinationTasklist } : {}),
      ...(parent !== undefined ? { parent } : {}),
      ...(previous !== undefined ? { previous } : {}),
    });
    if (!validated.ok) return err(validated.error.message);

    const moved = await world.gtasks.moveTask(validated.value);
    if (!moved.ok) return err(mapTaskApiError(moved.error, validated.value.taskId).message);
    return ok([`moved ${moved.value.id} list=${moved.value.taskListId} parent=${moved.value.parent ?? 'none'}`]);
  },
};

export const deleteTaskCommand: Command = {
  kind: 'domain',
  usage: 'delete-task <taskId> [--list <id>]',
  summary: 'delete a Google Task',
  run: async (args, world) => {
    let taskId: string | undefined;
    let taskListId: string | undefined;

    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--list') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${deleteTaskCommand.usage}`);
        taskListId = val;
      } else if (taskId === undefined && arg !== undefined) {
        taskId = arg;
      } else {
        return err(`usage: ${deleteTaskCommand.usage}`);
      }
    }

    if (taskId === undefined) return err(`usage: ${deleteTaskCommand.usage}`);
    const validated = validateDeleteTaskRequest({
      taskId,
      ...(taskListId !== undefined ? { taskListId } : {}),
    });
    if (!validated.ok) return err(validated.error.message);

    const deleted = await world.gtasks.deleteTask(validated.value.taskListId, validated.value.taskId);
    if (!deleted.ok) return err(mapTaskApiError(deleted.error, validated.value.taskId).message);
    return ok([`deleted ${validated.value.taskId}`]);
  },
};
