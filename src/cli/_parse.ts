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

type ScanSpec = {
  readonly bools?: Readonly<Record<string, () => void>>;
  readonly strings?: Readonly<Record<string, (value: string) => Result<void, string> | undefined>>;
  readonly ints?: Readonly<Record<string, (value: number) => void>>;
  readonly positionals?: readonly string[];
};

const scanArgs = (rest: readonly string[], spec: ScanSpec): Result<readonly string[], string> => {
  const positionals: string[] = [];
  const expected = spec.positionals ?? [];

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === undefined) continue;
    const boolHandler = spec.bools !== undefined && Object.hasOwn(spec.bools, arg) ? spec.bools[arg] : undefined;
    if (boolHandler !== undefined) {
      boolHandler();
      continue;
    }
    const stringHandler =
      spec.strings !== undefined && Object.hasOwn(spec.strings, arg) ? spec.strings[arg] : undefined;
    if (stringHandler !== undefined) {
      const value = requireValue(arg, rest[++i]);
      if (!value.ok) return value;
      const handled = stringHandler(value.value);
      if (handled !== undefined && !handled.ok) return handled;
      continue;
    }
    const intHandler = spec.ints !== undefined && Object.hasOwn(spec.ints, arg) ? spec.ints[arg] : undefined;
    if (intHandler !== undefined) {
      const value = parseIntFlag(arg, rest[++i]);
      if (!value.ok) return value;
      intHandler(value.value);
      continue;
    }
    if (expected.length === 0 || arg.startsWith('-')) {
      return err(`Unknown flag: ${arg}`);
    }
    if (positionals.length < expected.length) {
      positionals.push(arg);
    } else {
      return err(`Unexpected argument: ${arg}`);
    }
  }

  for (const [index, name] of expected.entries()) {
    if (positionals[index] === undefined) {
      return err(`Missing required argument: ${name}`);
    }
  }
  return ok(positionals);
};

export const parseAuthArgs = (sub: string | undefined, rest: readonly string[]): Result<CliCommand, string> => {
  if (sub === '--help' || sub === '-h' || sub === undefined) return ok({ kind: 'help' });
  if (sub === 'login') {
    let noBrowser = false;
    let readOnly = false;
    let json = false;
    const scanned = scanArgs(rest, {
      bools: {
        '--no-browser': () => {
          noBrowser = true;
        },
        '--read-only': () => {
          readOnly = true;
        },
        '--json': () => {
          json = true;
        },
      },
    });
    if (!scanned.ok) return scanned;
    return ok({ kind: 'auth-login', noBrowser, ...(readOnly ? { readOnly: true } : {}), json });
  }
  if (sub === 'status') {
    let readOnly = false;
    let json = false;
    const scanned = scanArgs(rest, {
      bools: {
        '--read-only': () => {
          readOnly = true;
        },
        '--json': () => {
          json = true;
        },
      },
    });
    if (!scanned.ok) return scanned;
    return ok({ kind: 'auth-status', ...(readOnly ? { readOnly: true } : {}), json });
  }
  if (sub === 'logout') {
    let json = false;
    const scanned = scanArgs(rest, {
      bools: {
        '--json': () => {
          json = true;
        },
      },
    });
    if (!scanned.ok) return scanned;
    return ok({ kind: 'auth-logout', json });
  }
  return err(`Unknown command: auth ${sub}`);
};

export const parseListsArgs = (sub: string | undefined, rest: readonly string[]): Result<CliCommand, string> => {
  if (sub === '--help' || sub === '-h' || sub === undefined) return ok({ kind: 'help' });
  let readOnly = false;
  let json = false;
  const commonBools = {
    '--json': () => {
      json = true;
    },
    '--read-only': () => {
      readOnly = true;
    },
  };

  if (sub === 'list') {
    let maxResults: number | undefined;
    let pageToken: string | undefined;
    const scanned = scanArgs(rest, {
      bools: commonBools,
      ints: {
        '--max-results': (v) => {
          maxResults = v;
        },
      },
      strings: {
        '--page-token': (v) => {
          pageToken = v;
          return undefined;
        },
      },
    });
    if (!scanned.ok) return scanned;
    return ok({
      kind: 'lists-list',
      ...(readOnly ? { readOnly: true } : {}),
      json,
      ...(maxResults !== undefined ? { maxResults } : {}),
      ...(pageToken !== undefined ? { pageToken } : {}),
    });
  }
  if (sub === 'get' || sub === 'delete') {
    const scanned = scanArgs(rest, { bools: commonBools, positionals: ['taskListId'] });
    if (!scanned.ok) return scanned;
    const [taskListId] = scanned.value;
    if (taskListId === undefined) return err('Missing required argument: taskListId');
    return ok({
      kind: sub === 'get' ? 'lists-get' : 'lists-delete',
      taskListId,
      ...(readOnly ? { readOnly: true } : {}),
      json,
    });
  }
  if (sub === 'create') {
    const scanned = scanArgs(rest, { bools: commonBools, positionals: ['title'] });
    if (!scanned.ok) return scanned;
    const [title] = scanned.value;
    if (title === undefined) return err('Missing required argument: title');
    return ok({ kind: 'lists-create', title, ...(readOnly ? { readOnly: true } : {}), json });
  }
  if (sub === 'update') {
    const scanned = scanArgs(rest, { bools: commonBools, positionals: ['taskListId', 'title'] });
    if (!scanned.ok) return scanned;
    const [taskListId, title] = scanned.value;
    if (taskListId === undefined) return err('Missing required argument: taskListId');
    if (title === undefined) return err('Missing required argument: title');
    return ok({ kind: 'lists-update', taskListId, title, ...(readOnly ? { readOnly: true } : {}), json });
  }
  return err(`Unknown command: lists ${sub}`);
};

export const parseTasksArgs = (sub: string | undefined, rest: readonly string[]): Result<CliCommand, string> => {
  if (sub === '--help' || sub === '-h' || sub === undefined) return ok({ kind: 'help' });
  let taskListId: string | undefined;
  let readOnly = false;
  let json = false;
  const commonBools = {
    '--json': () => {
      json = true;
    },
    '--read-only': () => {
      readOnly = true;
    },
  };
  const listFlag = {
    '--list': (v: string) => {
      taskListId = v;
      return undefined;
    },
  };

  if (sub === 'list') {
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

    const scanned = scanArgs(rest, {
      bools: {
        ...commonBools,
        '--all-lists': () => {
          allLists = true;
        },
        '--include-completed': () => {
          includeCompleted = true;
        },
        '--show-deleted': () => {
          showDeleted = true;
        },
        '--show-assigned': () => {
          showAssigned = true;
        },
      },
      ints: {
        '--max-results': (v) => {
          maxResults = v;
        },
      },
      strings: {
        ...listFlag,
        '--page-token': (v) => {
          pageToken = v;
          return undefined;
        },
        '--due-min': (v) => {
          dueMin = v;
          return undefined;
        },
        '--due-max': (v) => {
          dueMax = v;
          return undefined;
        },
        '--completed-min': (v) => {
          completedMin = v;
          return undefined;
        },
        '--completed-max': (v) => {
          completedMax = v;
          return undefined;
        },
        '--updated-min': (v) => {
          updatedMin = v;
          return undefined;
        },
      },
    });
    if (!scanned.ok) return scanned;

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
    const scanned = scanArgs(rest, { bools: commonBools, strings: listFlag, positionals: ['taskId'] });
    if (!scanned.ok) return scanned;
    const [taskId] = scanned.value;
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
    let allLists = false;
    let includeCompleted = false;
    let maxResults: number | undefined;
    const scanned = scanArgs(rest, {
      bools: {
        ...commonBools,
        '--all-lists': () => {
          allLists = true;
        },
        '--include-completed': () => {
          includeCompleted = true;
        },
      },
      ints: {
        '--max-results': (v) => {
          maxResults = v;
        },
      },
      strings: listFlag,
      positionals: ['query'],
    });
    if (!scanned.ok) return scanned;
    const [query] = scanned.value;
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
    let notes: string | undefined;
    let due: string | undefined;
    let deadline: string | undefined;
    let parent: string | undefined;
    let previous: string | undefined;
    const scanned = scanArgs(rest, {
      bools: commonBools,
      strings: {
        ...listFlag,
        '--notes': (v) => {
          notes = v;
          return undefined;
        },
        '--due': (v) => {
          due = v;
          return undefined;
        },
        '--deadline': (v) => {
          deadline = v;
          return undefined;
        },
        '--parent': (v) => {
          parent = v;
          return undefined;
        },
        '--previous': (v) => {
          previous = v;
          return undefined;
        },
      },
      positionals: ['title'],
    });
    if (!scanned.ok) return scanned;
    const [title] = scanned.value;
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
    let title: string | undefined;
    let notes: string | null | undefined;
    let due: string | null | undefined;
    let deadline: string | null | undefined;
    let status: 'needsAction' | 'completed' | undefined;
    const scanned = scanArgs(rest, {
      bools: {
        ...commonBools,
        '--clear-notes': () => {
          notes = null;
        },
        '--clear-due': () => {
          due = null;
        },
        '--clear-deadline': () => {
          deadline = null;
        },
      },
      strings: {
        ...listFlag,
        '--title': (v) => {
          title = v;
          return undefined;
        },
        '--notes': (v) => {
          notes = v;
          return undefined;
        },
        '--due': (v) => {
          due = v;
          return undefined;
        },
        '--deadline': (v) => {
          deadline = v;
          return undefined;
        },
        '--status': (v) => {
          if (v !== 'needsAction' && v !== 'completed') {
            return err(`Invalid status "${v}": expected needsAction or completed`);
          }
          status = v;
          return undefined;
        },
      },
      positionals: ['taskId'],
    });
    if (!scanned.ok) return scanned;
    const [taskId] = scanned.value;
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
    let destinationTasklist: string | undefined;
    let parent: string | undefined;
    let previous: string | undefined;
    const scanned = scanArgs(rest, {
      bools: commonBools,
      strings: {
        ...listFlag,
        '--destination-list': (v) => {
          destinationTasklist = v;
          return undefined;
        },
        '--parent': (v) => {
          parent = v;
          return undefined;
        },
        '--previous': (v) => {
          previous = v;
          return undefined;
        },
      },
      positionals: ['taskId'],
    });
    if (!scanned.ok) return scanned;
    const [taskId] = scanned.value;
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
    const scanned = scanArgs(rest, { bools: commonBools, strings: listFlag });
    if (!scanned.ok) return scanned;
    return ok({
      kind: 'tasks-clear',
      ...(readOnly ? { readOnly: true } : {}),
      json,
      ...(taskListId !== undefined ? { taskListId } : {}),
    });
  }

  return err(`Unknown command: tasks ${sub}`);
};
