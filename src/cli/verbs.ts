import { err, ok, type Result } from '../shared/types.ts';
import type { CliCommand } from './nouns.ts';

const INT_RE = /^-?\d+$/;

const parseIntFlag = (flag: string, raw: string | undefined): Result<number, string> => {
  if (raw === undefined) return err(`Flag ${flag} requires a value`);
  if (!INT_RE.test(raw)) return err(`Invalid integer for ${flag}: ${raw}`);
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed)) return err(`Invalid integer for ${flag}: ${raw}`);
  return ok(parsed);
};

const requireValue = (flag: string, raw: string | undefined): Result<string, string> => {
  if (raw === undefined) return err(`Flag ${flag} requires a value`);
  return ok(raw);
};

/** Parses `gtasks` CLI arguments into a typed CliCommand (D8, D13, D29). */
export const parseCliArgs = (argv: readonly string[]): Result<CliCommand, string> => {
  if (argv.length === 0) return ok({ kind: 'help' });
  const first = argv[0];
  if (first === '--help' || first === '-h' || first === 'help') return ok({ kind: 'help' });
  if (first === '--version' || first === '-v') return ok({ kind: 'version' });

  const sub = argv[1];
  const rest = argv.slice(2);

  if (first === 'mcp' && (sub === '--help' || sub === '-h')) {
    return ok({ kind: 'help' });
  }

  if (first === 'auth') {
    if (sub === '--help' || sub === '-h' || sub === undefined) return ok({ kind: 'help' });
    if (sub === 'login') {
      let noBrowser = false;
      let readOnly = false;
      let json = false;
      for (const arg of rest) {
        if (arg === '--no-browser') noBrowser = true;
        else if (arg === '--read-only') readOnly = true;
        else if (arg === '--json') json = true;
        else return err(`Unknown flag: ${arg}`);
      }
      return ok({ kind: 'auth-login', noBrowser, ...(readOnly ? { readOnly: true } : {}), json });
    }
    if (sub === 'status') {
      let readOnly = false;
      let json = false;
      for (const arg of rest) {
        if (arg === '--read-only') readOnly = true;
        else if (arg === '--json') json = true;
        else return err(`Unknown flag: ${arg}`);
      }
      return ok({ kind: 'auth-status', ...(readOnly ? { readOnly: true } : {}), json });
    }
    if (sub === 'logout') {
      let json = false;
      for (const arg of rest) {
        if (arg === '--json') json = true;
        else return err(`Unknown flag: ${arg}`);
      }
      return ok({ kind: 'auth-logout', json });
    }
    return err(`Unknown command: auth ${sub}`);
  }

  if (first === 'lists') {
    if (sub === '--help' || sub === '-h' || sub === undefined) return ok({ kind: 'help' });
    if (sub === 'list') {
      let maxResults: number | undefined;
      let pageToken: string | undefined;
      let readOnly = false;
      let json = false;
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i];
        if (arg === '--json') {
          json = true;
        } else if (arg === '--read-only') {
          readOnly = true;
        } else if (arg === '--max-results') {
          const v = parseIntFlag('--max-results', rest[++i]);
          if (!v.ok) return v;
          maxResults = v.value;
        } else if (arg === '--page-token') {
          const v = requireValue('--page-token', rest[++i]);
          if (!v.ok) return v;
          pageToken = v.value;
        } else {
          return err(`Unknown flag: ${arg ?? ''}`);
        }
      }
      return ok({
        kind: 'lists-list',
        ...(readOnly ? { readOnly: true } : {}),
        json,
        ...(maxResults !== undefined ? { maxResults } : {}),
        ...(pageToken !== undefined ? { pageToken } : {}),
      });
    }
    if (sub === 'get' || sub === 'delete') {
      let taskListId: string | undefined;
      let readOnly = false;
      let json = false;
      for (const arg of rest) {
        if (arg === '--json') json = true;
        else if (arg === '--read-only') readOnly = true;
        else if (arg.startsWith('-')) return err(`Unknown flag: ${arg}`);
        else if (taskListId === undefined) taskListId = arg;
        else return err(`Unexpected argument: ${arg}`);
      }
      if (taskListId === undefined) return err('Missing required argument: taskListId');
      return ok({
        kind: sub === 'get' ? 'lists-get' : 'lists-delete',
        taskListId,
        ...(readOnly ? { readOnly: true } : {}),
        json,
      });
    }
    if (sub === 'create') {
      let title: string | undefined;
      let readOnly = false;
      let json = false;
      for (const arg of rest) {
        if (arg === '--json') json = true;
        else if (arg === '--read-only') readOnly = true;
        else if (arg.startsWith('-')) return err(`Unknown flag: ${arg}`);
        else if (title === undefined) title = arg;
        else return err(`Unexpected argument: ${arg}`);
      }
      if (title === undefined) return err('Missing required argument: title');
      return ok({ kind: 'lists-create', title, ...(readOnly ? { readOnly: true } : {}), json });
    }
    if (sub === 'update') {
      let taskListId: string | undefined;
      let title: string | undefined;
      let readOnly = false;
      let json = false;
      for (const arg of rest) {
        if (arg === '--json') json = true;
        else if (arg === '--read-only') readOnly = true;
        else if (arg.startsWith('-')) return err(`Unknown flag: ${arg}`);
        else if (taskListId === undefined) taskListId = arg;
        else if (title === undefined) title = arg;
        else return err(`Unexpected argument: ${arg}`);
      }
      if (taskListId === undefined) return err('Missing required argument: taskListId');
      if (title === undefined) return err('Missing required argument: title');
      return ok({ kind: 'lists-update', taskListId, title, ...(readOnly ? { readOnly: true } : {}), json });
    }
    return err(`Unknown command: lists ${sub}`);
  }

  if (first === 'tasks') {
    if (sub === '--help' || sub === '-h' || sub === undefined) return ok({ kind: 'help' });
    if (sub === 'list') {
      let taskListId: string | undefined;
      let allLists = false;
      let includeCompleted = false;
      let showDeleted = false;
      let showAssigned = false;
      let maxResults: number | undefined;
      let pageToken: string | undefined;
      let dueMin: string | undefined;
      let dueMax: string | undefined;
      let completedMin: string | undefined;
      let completedMax: string | undefined;
      let updatedMin: string | undefined;
      let readOnly = false;
      let json = false;

      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i];
        if (arg === '--json') json = true;
        else if (arg === '--read-only') readOnly = true;
        else if (arg === '--all-lists') allLists = true;
        else if (arg === '--include-completed') includeCompleted = true;
        else if (arg === '--show-deleted') showDeleted = true;
        else if (arg === '--show-assigned') showAssigned = true;
        else if (arg === '--list') {
          const v = requireValue('--list', rest[++i]);
          if (!v.ok) return v;
          taskListId = v.value;
        } else if (arg === '--max-results') {
          const v = parseIntFlag('--max-results', rest[++i]);
          if (!v.ok) return v;
          maxResults = v.value;
        } else if (arg === '--page-token') {
          const v = requireValue('--page-token', rest[++i]);
          if (!v.ok) return v;
          pageToken = v.value;
        } else if (arg === '--due-min') {
          const v = requireValue('--due-min', rest[++i]);
          if (!v.ok) return v;
          dueMin = v.value;
        } else if (arg === '--due-max') {
          const v = requireValue('--due-max', rest[++i]);
          if (!v.ok) return v;
          dueMax = v.value;
        } else if (arg === '--completed-min') {
          const v = requireValue('--completed-min', rest[++i]);
          if (!v.ok) return v;
          completedMin = v.value;
        } else if (arg === '--completed-max') {
          const v = requireValue('--completed-max', rest[++i]);
          if (!v.ok) return v;
          completedMax = v.value;
        } else if (arg === '--updated-min') {
          const v = requireValue('--updated-min', rest[++i]);
          if (!v.ok) return v;
          updatedMin = v.value;
        } else {
          return err(`Unknown flag: ${arg ?? ''}`);
        }
      }

      return ok({
        kind: 'tasks-list',
        allLists,
        includeCompleted,
        showDeleted,
        showAssigned,
        ...(readOnly ? { readOnly: true } : {}),
        json,
        ...(taskListId !== undefined ? { taskListId } : {}),
        ...(maxResults !== undefined ? { maxResults } : {}),
        ...(pageToken !== undefined ? { pageToken } : {}),
        ...(dueMin !== undefined ? { dueMin } : {}),
        ...(dueMax !== undefined ? { dueMax } : {}),
        ...(completedMin !== undefined ? { completedMin } : {}),
        ...(completedMax !== undefined ? { completedMax } : {}),
        ...(updatedMin !== undefined ? { updatedMin } : {}),
      });
    }

    if (sub === 'get' || sub === 'delete') {
      let taskId: string | undefined;
      let taskListId: string | undefined;
      let readOnly = false;
      let json = false;
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i];
        if (arg === '--json') json = true;
        else if (arg === '--read-only') readOnly = true;
        else if (arg === '--list') {
          const v = requireValue('--list', rest[++i]);
          if (!v.ok) return v;
          taskListId = v.value;
        } else if (arg?.startsWith('-')) {
          return err(`Unknown flag: ${arg}`);
        } else if (taskId === undefined && arg !== undefined) {
          taskId = arg;
        } else {
          return err(`Unexpected argument: ${arg ?? ''}`);
        }
      }
      if (taskId === undefined) return err('Missing required argument: taskId');
      return ok({
        kind: sub === 'get' ? 'tasks-get' : 'tasks-delete',
        taskId,
        ...(readOnly ? { readOnly: true } : {}),
        json,
        ...(taskListId !== undefined ? { taskListId } : {}),
      });
    }

    if (sub === 'search') {
      let query: string | undefined;
      let taskListId: string | undefined;
      let allLists = false;
      let includeCompleted = false;
      let maxResults: number | undefined;
      let readOnly = false;
      let json = false;
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i];
        if (arg === '--json') json = true;
        else if (arg === '--read-only') readOnly = true;
        else if (arg === '--all-lists') allLists = true;
        else if (arg === '--include-completed') includeCompleted = true;
        else if (arg === '--list') {
          const v = requireValue('--list', rest[++i]);
          if (!v.ok) return v;
          taskListId = v.value;
        } else if (arg === '--max-results') {
          const v = parseIntFlag('--max-results', rest[++i]);
          if (!v.ok) return v;
          maxResults = v.value;
        } else if (arg?.startsWith('-')) {
          return err(`Unknown flag: ${arg}`);
        } else if (query === undefined && arg !== undefined) {
          query = arg;
        } else {
          return err(`Unexpected argument: ${arg ?? ''}`);
        }
      }
      if (query === undefined) return err('Missing required argument: query');
      return ok({
        kind: 'tasks-search',
        query,
        allLists,
        includeCompleted,
        ...(readOnly ? { readOnly: true } : {}),
        json,
        ...(taskListId !== undefined ? { taskListId } : {}),
        ...(maxResults !== undefined ? { maxResults } : {}),
      });
    }

    if (sub === 'create') {
      let title: string | undefined;
      let taskListId: string | undefined;
      let notes: string | undefined;
      let due: string | undefined;
      let deadline: string | undefined;
      let parent: string | undefined;
      let previous: string | undefined;
      let readOnly = false;
      let json = false;
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i];
        if (arg === '--json') json = true;
        else if (arg === '--read-only') readOnly = true;
        else if (arg === '--list') {
          const v = requireValue('--list', rest[++i]);
          if (!v.ok) return v;
          taskListId = v.value;
        } else if (arg === '--notes') {
          const v = requireValue('--notes', rest[++i]);
          if (!v.ok) return v;
          notes = v.value;
        } else if (arg === '--due') {
          const v = requireValue('--due', rest[++i]);
          if (!v.ok) return v;
          due = v.value;
        } else if (arg === '--deadline') {
          const v = requireValue('--deadline', rest[++i]);
          if (!v.ok) return v;
          deadline = v.value;
        } else if (arg === '--parent') {
          const v = requireValue('--parent', rest[++i]);
          if (!v.ok) return v;
          parent = v.value;
        } else if (arg === '--previous') {
          const v = requireValue('--previous', rest[++i]);
          if (!v.ok) return v;
          previous = v.value;
        } else if (arg?.startsWith('-')) {
          return err(`Unknown flag: ${arg}`);
        } else if (title === undefined && arg !== undefined) {
          title = arg;
        } else {
          return err(`Unexpected argument: ${arg ?? ''}`);
        }
      }
      if (title === undefined) return err('Missing required argument: title');
      return ok({
        kind: 'tasks-create',
        title,
        ...(readOnly ? { readOnly: true } : {}),
        json,
        ...(taskListId !== undefined ? { taskListId } : {}),
        ...(notes !== undefined ? { notes } : {}),
        ...(due !== undefined ? { due } : {}),
        ...(deadline !== undefined ? { deadline } : {}),
        ...(parent !== undefined ? { parent } : {}),
        ...(previous !== undefined ? { previous } : {}),
      });
    }

    if (sub === 'update') {
      let taskId: string | undefined;
      let taskListId: string | undefined;
      let title: string | undefined;
      let notes: string | null | undefined;
      let due: string | null | undefined;
      let deadline: string | null | undefined;
      let status: 'needsAction' | 'completed' | undefined;
      let readOnly = false;
      let json = false;
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i];
        if (arg === '--json') json = true;
        else if (arg === '--read-only') readOnly = true;
        else if (arg === '--clear-notes') notes = null;
        else if (arg === '--clear-due') due = null;
        else if (arg === '--clear-deadline') deadline = null;
        else if (arg === '--list') {
          const v = requireValue('--list', rest[++i]);
          if (!v.ok) return v;
          taskListId = v.value;
        } else if (arg === '--title') {
          const v = requireValue('--title', rest[++i]);
          if (!v.ok) return v;
          title = v.value;
        } else if (arg === '--notes') {
          const v = requireValue('--notes', rest[++i]);
          if (!v.ok) return v;
          notes = v.value;
        } else if (arg === '--due') {
          const v = requireValue('--due', rest[++i]);
          if (!v.ok) return v;
          due = v.value;
        } else if (arg === '--deadline') {
          const v = requireValue('--deadline', rest[++i]);
          if (!v.ok) return v;
          deadline = v.value;
        } else if (arg === '--status') {
          const v = requireValue('--status', rest[++i]);
          if (!v.ok) return v;
          if (v.value !== 'needsAction' && v.value !== 'completed') {
            return err(`Invalid status "${v.value}": expected needsAction or completed`);
          }
          status = v.value;
        } else if (arg?.startsWith('-')) {
          return err(`Unknown flag: ${arg}`);
        } else if (taskId === undefined && arg !== undefined) {
          taskId = arg;
        } else {
          return err(`Unexpected argument: ${arg ?? ''}`);
        }
      }
      if (taskId === undefined) return err('Missing required argument: taskId');
      return ok({
        kind: 'tasks-update',
        taskId,
        ...(readOnly ? { readOnly: true } : {}),
        json,
        ...(taskListId !== undefined ? { taskListId } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(notes !== undefined ? { notes } : {}),
        ...(due !== undefined ? { due } : {}),
        ...(deadline !== undefined ? { deadline } : {}),
        ...(status !== undefined ? { status } : {}),
      });
    }

    if (sub === 'move') {
      let taskId: string | undefined;
      let taskListId: string | undefined;
      let destinationTasklist: string | undefined;
      let parent: string | undefined;
      let previous: string | undefined;
      let readOnly = false;
      let json = false;
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i];
        if (arg === '--json') json = true;
        else if (arg === '--read-only') readOnly = true;
        else if (arg === '--list') {
          const v = requireValue('--list', rest[++i]);
          if (!v.ok) return v;
          taskListId = v.value;
        } else if (arg === '--destination-list') {
          const v = requireValue('--destination-list', rest[++i]);
          if (!v.ok) return v;
          destinationTasklist = v.value;
        } else if (arg === '--parent') {
          const v = requireValue('--parent', rest[++i]);
          if (!v.ok) return v;
          parent = v.value;
        } else if (arg === '--previous') {
          const v = requireValue('--previous', rest[++i]);
          if (!v.ok) return v;
          previous = v.value;
        } else if (arg?.startsWith('-')) {
          return err(`Unknown flag: ${arg}`);
        } else if (taskId === undefined && arg !== undefined) {
          taskId = arg;
        } else {
          return err(`Unexpected argument: ${arg ?? ''}`);
        }
      }
      if (taskId === undefined) return err('Missing required argument: taskId');
      return ok({
        kind: 'tasks-move',
        taskId,
        ...(readOnly ? { readOnly: true } : {}),
        json,
        ...(taskListId !== undefined ? { taskListId } : {}),
        ...(destinationTasklist !== undefined ? { destinationTasklist } : {}),
        ...(parent !== undefined ? { parent } : {}),
        ...(previous !== undefined ? { previous } : {}),
      });
    }

    if (sub === 'clear') {
      let taskListId: string | undefined;
      let readOnly = false;
      let json = false;
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i];
        if (arg === '--json') json = true;
        else if (arg === '--read-only') readOnly = true;
        else if (arg === '--list') {
          const v = requireValue('--list', rest[++i]);
          if (!v.ok) return v;
          taskListId = v.value;
        } else {
          return err(`Unknown flag: ${arg ?? ''}`);
        }
      }
      return ok({
        kind: 'tasks-clear',
        ...(readOnly ? { readOnly: true } : {}),
        json,
        ...(taskListId !== undefined ? { taskListId } : {}),
      });
    }

    return err(`Unknown command: tasks ${sub}`);
  }

  return err(`Unknown command: ${first ?? ''}`);
};

/** Validates optional GTASKS_API_BASE_URL allowing https:// or loopback http:// only (D28, I6). */
export const validateApiBaseUrl = (raw: string | undefined): Result<string | undefined, string> => {
  if (raw === undefined || raw.trim().length === 0) {
    return ok(undefined);
  }
  const trimmed = raw.trim();
  const invalid = (): Result<string | undefined, string> =>
    err(`Invalid GTASKS_API_BASE_URL "${raw}": must be https:// or loopback http://127.0.0.1`);

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return invalid();
  }

  if (parsed.protocol === 'https:') {
    return ok(trimmed.replace(/\/+$/, ''));
  }
  if (parsed.protocol === 'http:') {
    const host = parsed.hostname.toLowerCase();
    if (host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1') {
      return ok(trimmed.replace(/\/+$/, ''));
    }
  }
  return invalid();
};
