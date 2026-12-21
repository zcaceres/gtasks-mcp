import {
  type AllListsPosition,
  type AssignmentInfo,
  MAX_SEARCH_SCAN_PAGES,
  MAX_TASKS_RESULTS,
  type Task,
  type TaskListFilterOptions,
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

/** Marks a page token from an all-lists read (D35), so one from a single list is never taken for it. */
export const ALL_LISTS_PAGE_TOKEN_PREFIX = 'al1.';

/**
 * The filters an all-lists page token belongs to (D35): every filter except maxResults, so a caller cannot change
 * them half-way and get a mix of two reads.
 */
export const allListsFilterKey = (filters: Omit<TaskListFilterOptions, 'maxResults'>): string => {
  const entries: [string, unknown][] = [
    ['showAssigned', filters.showAssigned],
    ['showCompleted', filters.showCompleted],
    ['showDeleted', filters.showDeleted],
    ['showHidden', filters.showHidden],
  ];
  if (filters.completedMax !== undefined) entries.push(['completedMax', filters.completedMax]);
  if (filters.completedMin !== undefined) entries.push(['completedMin', filters.completedMin]);
  if (filters.dueMax !== undefined) entries.push(['dueMax', filters.dueMax]);
  if (filters.dueMin !== undefined) entries.push(['dueMin', filters.dueMin]);
  if (filters.updatedMin !== undefined) entries.push(['updatedMin', filters.updatedMin]);
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const text = JSON.stringify(entries);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
};

/** The page token that resumes an all-lists read at `position` (D35). Opaque to callers. */
export const allListsPageToken = (position: AllListsPosition, filterKey: string): string =>
  ALL_LISTS_PAGE_TOKEN_PREFIX +
  Buffer.from(
    JSON.stringify({
      l: position.taskListId,
      ...(position.pageToken !== undefined ? { t: position.pageToken } : {}),
      f: filterKey,
    }),
  ).toString('base64url');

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
  switch (result.truncated) {
    case undefined:
      break;
    case 'scan-cap':
      lines.push(SEARCH_TRUNCATION_NOTE);
      break;
    case 'max-results':
      lines.push(
        `Note: Search stopped at maxResults=${result.items.length} matches; other tasks were not searched. Raise maxResults or narrow the query to see more.`,
      );
      break;
    default:
      return result.truncated satisfies never;
  }
  return lines;
};
