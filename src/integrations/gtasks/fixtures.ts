import { TaskId, TaskListId } from '../../shared/types.ts';
import type { AssignmentInfo, TaskStatus } from '../../tasks/nouns.ts';

export type MutableTaskList = {
  id: TaskListId;
  title: string;
  updated: string;
};

export type MutableTask = {
  id: TaskId;
  taskListId: TaskListId;
  title: string;
  notes?: string;
  status: TaskStatus;
  due?: string;
  deadline?: string;
  completed?: string;
  parent?: TaskId;
  position: string;
  hidden?: boolean;
  deleted?: boolean;
  webViewLink?: string;
  assignmentInfo?: AssignmentInfo;
  updated: string;
};

export const defaultListFixtures = (): MutableTaskList[] => [
  { id: TaskListId('list_default'), title: 'My Tasks', updated: '2026-01-05T08:00:00.000Z' },
  { id: TaskListId('list_work'), title: 'Work', updated: '2026-01-05T08:15:00.000Z' },
  { id: TaskListId('list_groceries'), title: 'Groceries', updated: '2026-01-05T08:30:00.000Z' },
];

export const defaultTaskFixtures = (): MutableTask[] => [
  {
    id: TaskId('task_1'),
    taskListId: TaskListId('list_default'),
    title: 'Buy milk',
    notes: 'Whole milk',
    status: 'needsAction',
    due: '2026-01-10T00:00:00.000Z',
    position: '00000000000000000001',
    webViewLink: 'https://tasks.google.com/task/task_1',
    updated: '2026-01-05T08:05:00.000Z',
  },
  {
    id: TaskId('task_2'),
    taskListId: TaskListId('list_default'),
    title: 'Pay rent',
    status: 'completed',
    completed: '2026-01-04T15:00:00.000Z',
    hidden: true,
    position: '00000000000000000002',
    updated: '2026-01-04T15:00:00.000Z',
  },
  {
    id: TaskId('task_3'),
    taskListId: TaskListId('list_default'),
    title: 'Check pantry',
    status: 'needsAction',
    parent: TaskId('task_1'),
    position: '00000000000000000001',
    updated: '2026-01-05T08:06:00.000Z',
  },
  {
    id: TaskId('task_4'),
    taskListId: TaskListId('list_default'),
    title: 'Review Q1 doc',
    status: 'needsAction',
    position: '00000000000000000003',
    webViewLink: 'https://docs.google.com/document/d/doc_1',
    assignmentInfo: {
      surfaceType: 'DOCUMENT',
      linkToTask: 'https://docs.google.com/document/d/doc_1',
      driveResourceInfo: { driveFileId: 'doc_1', resourceKey: 'rk_1' },
    },
    updated: '2026-01-05T08:07:00.000Z',
  },
  {
    id: TaskId('task_w1'),
    taskListId: TaskListId('list_work'),
    title: 'Ship v2 release',
    notes: 'Coordinate milk-run smoke check',
    status: 'needsAction',
    due: '2026-01-15T00:00:00.000Z',
    position: '00000000000000000001',
    webViewLink: 'https://tasks.google.com/task/task_w1',
    updated: '2026-01-05T08:20:00.000Z',
  },
  {
    id: TaskId('task_g1'),
    taskListId: TaskListId('list_groceries'),
    title: 'Oat milk',
    status: 'needsAction',
    position: '00000000000000000001',
    updated: '2026-01-05T08:35:00.000Z',
  },
];
