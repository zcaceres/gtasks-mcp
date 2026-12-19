import { parseAccountName } from '../../src/auth/verbs.ts';
import { createGTasksMock } from '../../src/integrations/gtasks/mock.ts';
import { err, type GTasksApiError, ok } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

export const gtasks: Command = {
  kind: 'world',
  usage:
    'gtasks fail-next <400|401|403|404|429|500|timeout> [detail...] | gtasks clear-lists | gtasks add-account <name> | gtasks endless-pages | gtasks slow <seconds>s',
  summary: 'control how the mocked Google Tasks API v1 server responds',
  run: async ([action, code, ...rest], world) => {
    if (action === 'add-account' && code) {
      // A second Google account signs in: its own Google Tasks, starting with one empty "My Tasks" (D43).
      const account = parseAccountName(code);
      if (!account.ok) return err(account.error.message);
      const mock = createGTasksMock(world.clock.now);
      mock.clearLists();
      const created = await mock.createTaskList({ title: 'My Tasks' });
      if (!created.ok) return err(created.error.message);
      world.gtasksAccounts.set(account.value, mock);
      return ok([`account ${account.value} signed in with an empty "My Tasks" (id: ${created.value.id})`]);
    }
    if (action === 'slow' && code) {
      // Each Google Tasks API call now takes this long on the world clock (D45).
      const match = /^(\d+)s$/.exec(code);
      if (!match?.[1]) return err(`usage: ${gtasks.usage}`);
      world.gtasksLatency.ms = Number.parseInt(match[1], 10) * 1000;
      return ok([`each gtasks call now takes ${match[1]}s`]);
    }
    if (action === 'endless-pages') {
      // Google keeps answering tasks.list with an empty page that names a next one (D20, D36).
      world.gtasks.endlessEmptyPages();
      return ok(['every tasks.list page is now empty with a next page token']);
    }
    if (action === 'clear-lists') {
      world.gtasks.clearLists();
      return ok(['cleared all task lists']);
    }
    if (action === 'fail-next' && code) {
      const detail = rest.join(' ');
      let failure: GTasksApiError;
      if (code === 'timeout') {
        failure = { kind: 'timeout', message: detail || 'Request timed out' };
      } else {
        const status = Number.parseInt(code, 10);
        if (![400, 401, 403, 404, 429, 500].includes(status)) {
          return err(`usage: ${gtasks.usage}`);
        }
        failure = { kind: 'http', status, message: detail || `HTTP ${status}` };
      }
      world.gtasks.failNext(failure);
      return ok([`next gtasks call will fail: ${code}`]);
    }
    return err(`usage: ${gtasks.usage}`);
  },
};
