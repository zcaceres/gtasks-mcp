import type { TaskList, TaskListPage } from './nouns.ts';

/** Formats a TaskListPage into clean, secret-free structured text lines (D10, D18). */
export const formatTaskListPage = (page: TaskListPage): readonly string[] => {
  if (page.items.length === 0) {
    return ['No task lists found.'];
  }
  const noun = page.items.length === 1 ? 'task list' : 'task lists';
  const lines: string[] = [
    `Found ${page.items.length} ${noun}:`,
    ...page.items.map((item) => `- ${item.title} (id: ${item.id})`),
  ];
  if (page.nextPageToken !== undefined) {
    lines.push(`nextPageToken: ${page.nextPageToken}`);
  }
  return lines;
};

/** Formats a single TaskList into clean key-value lines, omitting unset fields (D10). */
export const formatTaskListDetail = (list: TaskList): readonly string[] => {
  const lines: string[] = [`title: ${list.title}`, `id: ${list.id}`];
  if (list.updated !== undefined) lines.push(`updated: ${list.updated}`);
  if (list.selfLink !== undefined) lines.push(`selfLink: ${list.selfLink}`);
  return lines;
};
