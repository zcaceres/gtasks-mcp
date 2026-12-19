import { err, type GTasksApiError, ok } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

export const gtasks: Command = {
  kind: 'world',
  usage: 'gtasks fail-next <400|401|403|404|429|500|timeout> [detail...] | gtasks clear-lists | gtasks endless-pages',
  summary: 'control how the mocked Google Tasks API v1 server responds',
  run: async ([action, code, ...rest], world) => {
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
