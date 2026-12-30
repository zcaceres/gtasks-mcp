import { z } from 'zod';
import { TaskId, TaskListId } from '../../shared/types.ts';
import type { TaskList } from '../../tasklists/nouns.ts';
import type { AssignmentInfo, Task, TaskLink } from '../../tasks/nouns.ts';

export const taskListWireSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  updated: z.string().optional(),
  selfLink: z.string().optional(),
  etag: z.string().optional(),
});

export const taskListsPageWireSchema = z.object({
  items: z.array(taskListWireSchema).optional(),
  nextPageToken: z.string().optional(),
});

const taskLinkWireSchema = z.object({
  type: z.string().optional(),
  description: z.string().optional(),
  link: z.string().optional(),
});

const assignmentInfoWireSchema = z.object({
  surfaceType: z.string().optional(),
  linkToTask: z.string().optional(),
  driveResourceInfo: z
    .object({
      driveFileId: z.string().optional(),
      resourceKey: z.string().optional(),
    })
    .optional(),
  spaceInfo: z
    .object({
      space: z.string().optional(),
    })
    .optional(),
});

export const taskWireSchema = z.object({
  id: z.string().min(1),
  title: z.string().optional(),
  notes: z.string().optional(),
  status: z.enum(['needsAction', 'completed']).optional(),
  due: z.string().optional(),
  deadline: z
    .object({
      date: z
        .object({ year: z.number().optional(), month: z.number().optional(), day: z.number().optional() })
        .optional(),
    })
    .optional(),
  completed: z.string().optional(),
  parent: z.string().min(1).optional(),
  position: z.string().optional(),
  hidden: z.boolean().optional(),
  deleted: z.boolean().optional(),
  links: z.array(taskLinkWireSchema).optional(),
  webViewLink: z.string().optional(),
  assignmentInfo: assignmentInfoWireSchema.optional(),
  updated: z.string().optional(),
  etag: z.string().optional(),
});

export const tasksPageWireSchema = z.object({
  items: z.array(taskWireSchema).optional(),
  nextPageToken: z.string().optional(),
});

export const googleErrorBodySchema = z.object({
  error: z
    .object({
      code: z.number().optional(),
      message: z.string().optional(),
      status: z.string().optional(),
      errors: z.array(z.object({ reason: z.string().optional() })).optional(),
    })
    .optional(),
});

export type GoogleErrorBody = z.infer<typeof googleErrorBodySchema>;

export const toTaskList = (raw: z.infer<typeof taskListWireSchema>): TaskList => ({
  id: TaskListId(raw.id),
  title: raw.title,
  ...(raw.updated !== undefined ? { updated: raw.updated } : {}),
  ...(raw.selfLink !== undefined ? { selfLink: raw.selfLink } : {}),
  ...(raw.etag !== undefined ? { etag: raw.etag } : {}),
});

const toTaskLink = (raw: z.infer<typeof taskLinkWireSchema>): TaskLink => ({
  ...(raw.type !== undefined ? { type: raw.type } : {}),
  ...(raw.description !== undefined ? { description: raw.description } : {}),
  ...(raw.link !== undefined ? { link: raw.link } : {}),
});

const toAssignmentInfo = (raw: z.infer<typeof assignmentInfoWireSchema>): AssignmentInfo => ({
  ...(raw.surfaceType !== undefined ? { surfaceType: raw.surfaceType } : {}),
  ...(raw.linkToTask !== undefined ? { linkToTask: raw.linkToTask } : {}),
  ...(raw.driveResourceInfo !== undefined
    ? {
        driveResourceInfo: {
          ...(raw.driveResourceInfo.driveFileId !== undefined
            ? { driveFileId: raw.driveResourceInfo.driveFileId }
            : {}),
          ...(raw.driveResourceInfo.resourceKey !== undefined
            ? { resourceKey: raw.driveResourceInfo.resourceKey }
            : {}),
        },
      }
    : {}),
  ...(raw.spaceInfo !== undefined
    ? {
        spaceInfo: {
          ...(raw.spaceInfo.space !== undefined ? { space: raw.spaceInfo.space } : {}),
        },
      }
    : {}),
});

const pad = (n: number, width: number): string => String(n).padStart(width, '0');

/** Google's `Deadline { date: { year, month, day } }` as a calendar date, when all three are set (D41). */
export const fromWireDeadline = (raw: z.infer<typeof taskWireSchema>['deadline']): string | undefined => {
  const date = raw?.date;
  if (date?.year === undefined || date.month === undefined || date.day === undefined) return undefined;
  return `${pad(date.year, 4)}-${pad(date.month, 2)}-${pad(date.day, 2)}`;
};

/**
 * A calendar date `YYYY-MM-DD` as Google's `Deadline`; `null` stays `null`, which is what clears it on `tasks.patch`
 * (an empty `{}` is ignored there, checked live 2026-12-19) (D41).
 */
export const toWireDeadline = (
  deadline: string | null,
): { readonly date: { readonly year: number; readonly month: number; readonly day: number } } | null => {
  if (deadline === null) return null;
  const [year, month, day] = deadline.split('-').map((part) => Number.parseInt(part, 10));
  if (year === undefined || month === undefined || day === undefined) return null;
  return { date: { year, month, day } };
};

export const toTask = (raw: z.infer<typeof taskWireSchema>, taskListId: TaskListId): Task => {
  const deadline = fromWireDeadline(raw.deadline);
  return {
    id: TaskId(raw.id),
    taskListId,
    title: raw.title ?? '',
    status: raw.status ?? 'needsAction',
    ...(raw.notes !== undefined ? { notes: raw.notes } : {}),
    ...(raw.due !== undefined ? { due: raw.due } : {}),
    ...(deadline !== undefined ? { deadline } : {}),
    ...(raw.completed !== undefined ? { completed: raw.completed } : {}),
    ...(raw.parent !== undefined ? { parent: TaskId(raw.parent) } : {}),
    ...(raw.position !== undefined ? { position: raw.position } : {}),
    ...(raw.hidden !== undefined ? { hidden: raw.hidden } : {}),
    ...(raw.deleted !== undefined ? { deleted: raw.deleted } : {}),
    ...(raw.links !== undefined ? { links: raw.links.map(toTaskLink) } : {}),
    ...(raw.webViewLink !== undefined ? { webViewLink: raw.webViewLink } : {}),
    ...(raw.assignmentInfo !== undefined ? { assignmentInfo: toAssignmentInfo(raw.assignmentInfo) } : {}),
    ...(raw.updated !== undefined ? { updated: raw.updated } : {}),
    ...(raw.etag !== undefined ? { etag: raw.etag } : {}),
  };
};
