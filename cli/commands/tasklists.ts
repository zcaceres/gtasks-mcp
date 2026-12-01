import { err, ok } from '../../src/shared/types.ts';
import { formatTaskListDetail, formatTaskListPage } from '../../src/tasklists/queries.ts';
import {
  mapTaskListApiError,
  validateCreateTaskListRequest,
  validateDeleteTaskListRequest,
  validateGetTaskListRequest,
  validateListTaskListsRequest,
  validateUpdateTaskListRequest,
} from '../../src/tasklists/verbs.ts';
import type { Command } from '../command.ts';

export const listTaskListsCommand: Command = {
  kind: 'domain',
  usage: 'list-task-lists [--max-results <n>] [--page-token <token>]',
  summary: 'list Google Task Lists with pagination',
  run: async (args, world) => {
    let maxResults: number | undefined;
    let pageToken: string | undefined;

    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--max-results') {
        const raw = args[i + 1];
        if (raw === undefined) return err(`usage: ${listTaskListsCommand.usage}`);
        maxResults = Number(raw);
        i++;
      } else if (arg === '--page-token') {
        const raw = args[i + 1];
        if (raw === undefined) return err(`usage: ${listTaskListsCommand.usage}`);
        pageToken = raw;
        i++;
      } else {
        return err(`usage: ${listTaskListsCommand.usage}`);
      }
    }

    const validated = validateListTaskListsRequest({
      ...(maxResults !== undefined ? { maxResults } : {}),
      ...(pageToken !== undefined ? { pageToken } : {}),
    });
    if (!validated.ok) return err(validated.error.message);

    const page = await world.gtasks.listTaskLists(validated.value);
    if (!page.ok) return err(mapTaskListApiError(page.error).message);
    return ok(formatTaskListPage(page.value));
  },
};

export const getTaskListCommand: Command = {
  kind: 'domain',
  usage: 'get-task-list <taskListId>',
  summary: 'get a single Google Task List by ID (including @default)',
  run: async (args, world) => {
    if (args.length !== 1 || args[0] === undefined) return err(`usage: ${getTaskListCommand.usage}`);
    const validated = validateGetTaskListRequest({ taskListId: args[0] });
    if (!validated.ok) return err(validated.error.message);

    const found = await world.gtasks.getTaskList(validated.value.taskListId);
    if (!found.ok) return err(mapTaskListApiError(found.error, validated.value.taskListId).message);
    return ok(formatTaskListDetail(found.value));
  },
};

export const createTaskListCommand: Command = {
  kind: 'domain',
  usage: 'create-task-list <title...>',
  summary: 'create a new Google Task List',
  run: async (args, world) => {
    const title = args.join(' ');
    const validated = validateCreateTaskListRequest({ title });
    if (!validated.ok) return err(validated.error.message);

    const created = await world.gtasks.createTaskList(validated.value);
    if (!created.ok) return err(mapTaskListApiError(created.error).message);
    return ok([`created ${created.value.title} (id: ${created.value.id})`]);
  },
};

export const updateTaskListCommand: Command = {
  kind: 'domain',
  usage: 'update-task-list <taskListId> <title...>',
  summary: 'rename an existing Google Task List via PATCH',
  run: async ([taskListId, ...titleParts], world) => {
    if (taskListId === undefined || titleParts.length === 0) return err(`usage: ${updateTaskListCommand.usage}`);
    const validated = validateUpdateTaskListRequest({ taskListId, title: titleParts.join(' ') });
    if (!validated.ok) return err(validated.error.message);

    const updated = await world.gtasks.updateTaskList(validated.value);
    if (!updated.ok) return err(mapTaskListApiError(updated.error, validated.value.taskListId).message);
    return ok([`updated ${updated.value.title} (id: ${updated.value.id})`]);
  },
};

export const deleteTaskListCommand: Command = {
  kind: 'domain',
  usage: 'delete-task-list <taskListId>',
  summary: 'delete a non-default Google Task List (refuses @default)',
  run: async (args, world) => {
    if (args.length !== 1 || args[0] === undefined) return err(`usage: ${deleteTaskListCommand.usage}`);
    const validated = validateDeleteTaskListRequest({ taskListId: args[0] });
    if (!validated.ok) return err(validated.error.message);

    const deleted = await world.gtasks.deleteTaskList(validated.value.taskListId);
    if (!deleted.ok) return err(mapTaskListApiError(deleted.error, validated.value.taskListId).message);
    return ok([`deleted ${validated.value.taskListId}`]);
  },
};
