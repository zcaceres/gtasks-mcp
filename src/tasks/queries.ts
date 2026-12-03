import {
  type AssignmentInfo,
  MAX_SEARCH_SCAN_PAGES,
  MAX_TASKS_RESULTS,
  type Task,
  type TaskPage,
  type TaskSearchResult,
} from './nouns.ts';

const formatAssignmentInfo = (info: AssignmentInfo): string => {
  const parts: string[] = [];
  if (info.surfaceType) parts.push(`surface=${info.surfaceType}`);
  if (info.driveResourceInfo?.driveFileId) parts.push(`driveFileId=${info.driveResourceInfo.driveFileId}`);
  if (info.spaceInfo?.space) parts.push(`space=${info.spaceInfo.space}`);
  if (info.linkToTask) parts.push(`link=${info.linkToTask}`);
  return parts.join(' ');
};

const formatTaskSummary = (task: Task, includeListId = false): string => {
  const check = task.status === 'completed' ? 'x' : ' ';
  const meta: string[] = [`id: ${task.id}`];
  if (includeListId) meta.push(`list: ${task.taskListId}`);
  if (task.due) meta.push(`due: ${task.due.slice(0, 10)}`);
  if (task.parent) meta.push(`parent: ${task.parent}`);
  return `- [${check}] ${task.title} (${meta.join(', ')})`;
};

/** Formats a TaskPage into clean structured text lines (D10). */
export const formatTaskPage = (
  page: TaskPage,
  options: { readonly includeListId?: boolean } = {},
): readonly string[] => {
  if (page.items.length === 0) {
    return ['No tasks found.'];
  }
  const noun = page.items.length === 1 ? 'task' : 'tasks';
  const includeListId = options.includeListId ?? false;
  const lines: string[] = [
    `Found ${page.items.length} ${noun}:`,
    ...page.items.map((item) => formatTaskSummary(item, includeListId)),
  ];
  if (page.nextPageToken !== undefined) {
    lines.push(`nextPageToken: ${page.nextPageToken}`);
  }
  return lines;
};

/** Formats one Task into clean key-value lines omitting unset fields (D8, D10). */
export const formatTaskDetail = (task: Task): readonly string[] => {
  const lines: string[] = [
    `title: ${task.title}`,
    `id: ${task.id}`,
    `taskListId: ${task.taskListId}`,
    `status: ${task.status}`,
  ];
  if (task.due !== undefined) lines.push(`due: ${task.due.slice(0, 10)}`);
  if (task.notes !== undefined) lines.push(`notes: ${task.notes}`);
  if (task.completed !== undefined) lines.push(`completed: ${task.completed}`);
  if (task.parent !== undefined) lines.push(`parent: ${task.parent}`);
  if (task.webViewLink !== undefined) lines.push(`webViewLink: ${task.webViewLink}`);
  if (task.assignmentInfo !== undefined) {
    const formatted = formatAssignmentInfo(task.assignmentInfo);
    if (formatted.length > 0) lines.push(`assignmentInfo: ${formatted}`);
  }
  if (task.updated !== undefined) lines.push(`updated: ${task.updated}`);
  return lines;
};

/** Filters tasks case-insensitively across title and notes, capped at maxResults (D8, D20). */
export const filterTasksByQuery = (tasks: readonly Task[], query: string, maxResults: number): readonly Task[] => {
  const needle = query.toLowerCase();
  const matched: Task[] = [];
  for (const task of tasks) {
    const inTitle = task.title.toLowerCase().includes(needle);
    const inNotes = task.notes?.toLowerCase().includes(needle) ?? false;
    if (inTitle || inNotes) {
      matched.push(task);
      if (matched.length >= maxResults) break;
    }
  }
  return matched;
};

const SEARCH_TRUNCATION_NOTE = `Note: Search reached the ${MAX_SEARCH_SCAN_PAGES}-page (${(MAX_SEARCH_SCAN_PAGES * MAX_TASKS_RESULTS).toLocaleString('en-US')}-task) per-list scan limit; additional tasks were not scanned.`;

/** Formats TaskSearchResult with exact matched count and optional scan-cap truncation note (D8, D10, D20). */
export const formatSearchResult = (
  result: TaskSearchResult,
  options: { readonly includeListId?: boolean } = {},
): readonly string[] => {
  const lines: string[] =
    result.items.length === 0
      ? [`No tasks matching "${result.query}".`]
      : [
          `Found ${result.items.length} matching ${result.items.length === 1 ? 'task' : 'tasks'} for "${result.query}":`,
          ...result.items.map((item) => formatTaskSummary(item, options.includeListId ?? false)),
        ];
  if (result.truncated === true) {
    lines.push(SEARCH_TRUNCATION_NOTE);
  }
  return lines;
};
