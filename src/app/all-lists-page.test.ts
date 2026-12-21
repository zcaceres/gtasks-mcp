import { describe, expect, it } from 'bun:test';
import { createGTasksMock } from '../integrations/gtasks/mock.ts';
import { type TaskListId, TaskListId as toTaskListId } from '../shared/types.ts';
import type { ListTasksQuery } from '../tasks/ports.ts';
import { validateListTasksRequest } from '../tasks/verbs.ts';
import { readAllListsPage } from './all-lists-page.ts';

/** A mock account with a long list, an empty one and a short one, besides the fixtures. */
const accountWithManyTasks = async () => {
  const gtasks = createGTasksMock();
  const make = async (title: string, count: number): Promise<TaskListId> => {
    const list = await gtasks.createTaskList({ title });
    if (!list.ok) throw new Error(list.error.message);
    for (let i = 0; i < count; i++) {
      const task = await gtasks.createTask({ taskListId: list.value.id, title: `${title} ${i}` });
      if (!task.ok) throw new Error(task.error.message);
    }
    return list.value.id;
  };
  await make('Long', 230);
  await make('Empty', 0);
  await make('Short', 5);
  const lists = await gtasks.listTaskLists({ maxResults: 100 });
  if (!lists.ok) throw new Error(lists.error.message);
  return { gtasks, lists: lists.value.items };
};

/** Pages an all-lists read to the end, as a caller would, and returns every task id and the queries sent. */
const pageToTheEnd = async (args: Parameters<typeof validateListTasksRequest>[0]) => {
  const { gtasks, lists } = await accountWithManyTasks();
  const queries: ListTasksQuery[] = [];
  const listTasks = (query: ListTasksQuery) => {
    queries.push(query);
    return gtasks.listTasks(query);
  };
  const ids: string[] = [];
  let pageToken: string | undefined;
  let pages = 0;
  do {
    const req = validateListTasksRequest({
      ...args,
      allLists: true,
      ...(pageToken !== undefined ? { pageToken } : {}),
    });
    if (!req.ok || req.value.kind !== 'all-lists') throw new Error('expected an all-lists request');
    const page = await readAllListsPage(req.value, lists, listTasks);
    if (!page.ok) throw new Error(page.error.kind);
    expect(page.value.items.length).toBeLessThanOrEqual(req.value.maxResults);
    ids.push(...page.value.items.map((task) => task.id));
    pageToken = page.value.nextPageToken;
    pages++;
  } while (pageToken !== undefined && pages < 50);
  return { ids, queries, pages, gtasks, lists };
};

describe('tasks_list allLists=true pages through every task (D35)', () => {
  it('reads every task of every list, more than one page, past an empty list, none twice', async () => {
    const { ids, pages, gtasks, lists } = await pageToTheEnd({ maxResults: 100 });
    let expected = 0;
    for (const list of lists) {
      const all = await gtasks.listTasks({
        taskListId: list.id,
        maxResults: 100,
        showCompleted: false,
        showHidden: false,
        showDeleted: false,
        showAssigned: false,
      });
      if (!all.ok) throw new Error('list');
      let count = all.value.items.length;
      let token = all.value.nextPageToken;
      while (token !== undefined) {
        const next = await gtasks.listTasks({
          taskListId: list.id,
          maxResults: 100,
          showCompleted: false,
          showHidden: false,
          showDeleted: false,
          showAssigned: false,
          pageToken: token,
        });
        if (!next.ok) throw new Error('list');
        count += next.value.items.length;
        token = next.value.nextPageToken;
      }
      expected += count;
    }
    expect(expected).toBeGreaterThan(235);
    expect(ids.length).toBe(expected);
    expect(new Set(ids).size).toBe(ids.length);
    expect(pages).toBeGreaterThanOrEqual(3);
  });

  it('keeps the first page filters on every later page', async () => {
    const { queries } = await pageToTheEnd({ maxResults: 100, includeCompleted: true, dueMax: '2030-01-01' });
    expect(queries.length).toBeGreaterThan(3);
    for (const query of queries) {
      expect(query.showCompleted).toBe(true);
      expect(query.dueMax).toBe('2030-01-01T23:59:59.999Z');
    }
  });

  it('refuses to go on in a Task List deleted since the previous page', async () => {
    const { gtasks, lists } = await accountWithManyTasks();
    const first = validateListTasksRequest({ allLists: true, maxResults: 1 });
    if (!first.ok || first.value.kind !== 'all-lists') throw new Error('request');
    const page = await readAllListsPage(first.value, lists, gtasks.listTasks);
    if (!page.ok || page.value.nextPageToken === undefined) throw new Error('expected a next page');
    const again = validateListTasksRequest({ allLists: true, maxResults: 1, pageToken: page.value.nextPageToken });
    if (!again.ok || again.value.kind !== 'all-lists') throw new Error('request');
    const resumeAt = again.value.resume?.taskListId;
    const gone = await readAllListsPage(
      again.value,
      lists.filter((list) => list.id !== resumeAt),
      gtasks.listTasks,
    );
    expect(gone).toEqual({ ok: false, error: { kind: 'list-gone', taskListId: toTaskListId('list_default') } });
  });
});
