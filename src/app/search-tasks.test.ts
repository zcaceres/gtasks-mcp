import { describe, expect, it } from 'bun:test';
import { createGTasksMock } from '../integrations/gtasks/mock.ts';
import type { SearchTasksRequest } from '../tasks/nouns.ts';
import { searchTasks } from './search-tasks.ts';

const account = async (perList: Record<string, readonly string[]>) => {
  const gtasks = createGTasksMock();
  for (const [title, tasks] of Object.entries(perList)) {
    const list = await gtasks.createTaskList({ title });
    if (!list.ok) throw new Error(list.error.message);
    for (const task of tasks) await gtasks.createTask({ taskListId: list.value.id, title: task });
  }
  const lists = await gtasks.listTaskLists({ maxResults: 100 });
  if (!lists.ok) throw new Error(lists.error.message);
  return { gtasks, lists: lists.value.items };
};

const everywhere = (query: string, maxResults: number): SearchTasksRequest => ({
  kind: 'all-lists',
  query,
  includeCompleted: false,
  maxResults,
});

describe('tasks_search never stops silently (D20, D35)', () => {
  it('reading every list with room to spare is complete', async () => {
    const { gtasks, lists } = await account({ A: ['zebra one'], B: [], C: ['zebra two'] });
    const found = await searchTasks(everywhere('zebra', 10), lists, gtasks.listTasks);
    expect(found.ok && found.value.items.map((t) => t.title)).toEqual(['zebra one', 'zebra two']);
    expect(found.ok && found.value.truncated).toBeUndefined();
  });

  it('says so when maxResults matches stop it with lists left unsearched', async () => {
    const { gtasks, lists } = await account({ A: ['zebra one', 'zebra two'], C: ['zebra three'] });
    const found = await searchTasks(everywhere('zebra', 2), lists, gtasks.listTasks);
    expect(found.ok && found.value.items.length).toBe(2);
    expect(found.ok && found.value.truncated).toBe('max-results');
  });

  it('says so when maxResults matches stop it part-way through a list', async () => {
    const { gtasks, lists } = await account({ A: ['zebra one', 'zebra two', 'zebra three'] });
    const found = await searchTasks(everywhere('zebra', 2), lists, gtasks.listTasks);
    expect(found.ok && found.value.truncated).toBe('max-results');
  });

  it('is complete when exactly maxResults match and nothing is left', async () => {
    const { gtasks } = await account({ A: ['zebra one', 'zebra two'] });
    const only = await gtasks.listTaskLists({ maxResults: 100 });
    if (!only.ok) throw new Error('lists');
    const last = only.value.items.filter((list) => list.title === 'A');
    const found = await searchTasks(everywhere('zebra', 2), last, gtasks.listTasks);
    expect(found.ok && found.value.items.length).toBe(2);
    expect(found.ok && found.value.truncated).toBeUndefined();
  });
});
