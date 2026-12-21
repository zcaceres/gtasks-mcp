import { err, type GTasksApiError, ok, type Result, type TaskListId } from '../shared/types.ts';
import type { ListTasksRequest, TaskPage } from '../tasks/nouns.ts';
import type { ListTasksPort } from '../tasks/ports.ts';
import { allListsFilterKey, allListsPageToken } from '../tasks/queries.ts';

/** Why an all-lists page could not be read: Google refused one list, or the resumed list is gone. */
export type AllListsPageError =
  | { readonly kind: 'api'; readonly taskListId: TaskListId; readonly error: GTasksApiError }
  | { readonly kind: 'list-gone'; readonly taskListId: TaskListId };

/**
 * One page of tasks across every Task List, in list order (D35): up to maxResults, following each list's own pages,
 * with a nextPageToken whenever anything is left unread, so a caller paging on until there is none has read it all.
 */
export const readAllListsPage = async (
  req: Extract<ListTasksRequest, { readonly kind: 'all-lists' }>,
  lists: readonly { readonly id: TaskListId }[],
  listTasks: ListTasksPort,
): Promise<Result<TaskPage, AllListsPageError>> => {
  const { kind: _kind, resume, ...filters } = req;
  const filterKey = allListsFilterKey(req);
  let start = 0;
  if (resume !== undefined) {
    start = lists.findIndex((list) => list.id === resume.taskListId);
    if (start < 0) return err({ kind: 'list-gone', taskListId: resume.taskListId });
  }
  const items: TaskPage['items'][number][] = [];
  for (let i = start; i < lists.length; i++) {
    const list = lists[i];
    if (list === undefined) break;
    const remaining = req.maxResults - items.length;
    if (remaining <= 0) {
      return ok({ items, nextPageToken: allListsPageToken({ taskListId: list.id }, filterKey) });
    }
    const pageToken = i === start ? resume?.pageToken : undefined;
    const page = await listTasks({
      ...filters,
      taskListId: list.id,
      maxResults: remaining,
      ...(pageToken !== undefined ? { pageToken } : {}),
    });
    if (!page.ok) return err({ kind: 'api', taskListId: list.id, error: page.error });
    items.push(...page.value.items);
    if (page.value.nextPageToken !== undefined) {
      return ok({
        items,
        nextPageToken: allListsPageToken({ taskListId: list.id, pageToken: page.value.nextPageToken }, filterKey),
      });
    }
  }
  return ok({ items });
};
