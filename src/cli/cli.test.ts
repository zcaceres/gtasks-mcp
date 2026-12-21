import { describe, expect, it } from 'bun:test';
import { runCliCommand } from '../app/cli-runner.ts';
import { createEnvMock } from '../integrations/env/mock.ts';
import { createFsMock } from '../integrations/fs/mock.ts';
import { createGTasksMock } from '../integrations/gtasks/mock.ts';
import { createOAuthMock } from '../integrations/oauth/mock.ts';
import { createAuthRuntime } from '../integrations/oauth/runtime.ts';
import { formatCliHelp, formatJsonOutput } from './queries.ts';
import { parseCliArgs, validateApiBaseUrl } from './verbs.ts';

describe('parseCliArgs & validateApiBaseUrl (CV-1, CV-5, D13, D28, D29)', () => {
  it('parses help, version, auth, lists, tasks, and --json cleanly', () => {
    expect(parseCliArgs([])).toEqual({ ok: true, value: { kind: 'help' } });
    expect(parseCliArgs(['--help'])).toEqual({ ok: true, value: { kind: 'help' } });
    expect(parseCliArgs(['--version'])).toEqual({ ok: true, value: { kind: 'version' } });
    expect(parseCliArgs(['auth', 'login', '--no-browser', '--json'])).toEqual({
      ok: true,
      value: { kind: 'auth-login', noBrowser: true, json: true },
    });
    expect(parseCliArgs(['auth', 'status', '--json'])).toEqual({
      ok: true,
      value: { kind: 'auth-status', json: true },
    });
    expect(parseCliArgs(['lists', 'update', 'list_1', 'New Title'])).toEqual({
      ok: true,
      value: { kind: 'lists-update', taskListId: 'list_1', title: 'New Title', json: false },
    });
    expect(
      parseCliArgs(['tasks', 'update', 'task_1', '--clear-notes', '--clear-due', '--status', 'needsAction', '--json']),
    ).toEqual({
      ok: true,
      value: {
        kind: 'tasks-update',
        taskId: 'task_1',
        notes: null,
        due: null,
        status: 'needsAction',
        json: true,
      },
    });
    expect(parseCliArgs(['tasks', 'move', 'task_1', '--destination-list', 'list_work', '--parent', 'task_2'])).toEqual({
      ok: true,
      value: {
        kind: 'tasks-move',
        taskId: 'task_1',
        destinationTasklist: 'list_work',
        parent: 'task_2',
        json: false,
      },
    });
    expect(parseCliArgs(['lists', 'list', '--read-only'])).toEqual({
      ok: true,
      value: { kind: 'lists-list', readOnly: true, json: false },
    });
    expect(parseCliArgs(['lists', 'create', 'Blocked', '--read-only'])).toEqual({
      ok: true,
      value: { kind: 'lists-create', title: 'Blocked', readOnly: true, json: false },
    });
    expect(parseCliArgs(['tasks', 'list', '--read-only'])).toEqual({
      ok: true,
      value: {
        kind: 'tasks-list',
        allLists: false,
        includeCompleted: false,
        showDeleted: false,
        showAssigned: false,
        readOnly: true,
        json: false,
      },
    });
    expect(parseCliArgs(['tasks', 'create', 'Blocked', '--read-only'])).toEqual({
      ok: true,
      value: { kind: 'tasks-create', title: 'Blocked', readOnly: true, json: false },
    });
    expect(parseCliArgs(['tasks', 'clear', '--read-only'])).toEqual({
      ok: true,
      value: { kind: 'tasks-clear', readOnly: true, json: false },
    });
  });

  it('rejects unknown commands, unknown flags, missing values, and invalid status/integers', () => {
    expect(parseCliArgs(['unknown'])).toEqual({ ok: false, error: 'Unknown command: unknown' });
    expect(parseCliArgs(['tasks', 'list', '--bogus'])).toEqual({ ok: false, error: 'Unknown flag: --bogus' });
    expect(parseCliArgs(['tasks', 'list', '--max-results'])).toEqual({
      ok: false,
      error: 'Flag --max-results requires a value',
    });
    expect(parseCliArgs(['tasks', 'list', '--max-results', 'abc'])).toEqual({
      ok: false,
      error: 'Invalid integer for --max-results: abc',
    });
    expect(parseCliArgs(['tasks', 'update', 'task_1', '--status', 'done'])).toEqual({
      ok: false,
      error: 'Invalid status "done": expected needsAction or completed',
    });
    expect(parseCliArgs(['lists', 'get'])).toEqual({
      ok: false,
      error: 'Missing required argument: taskListId',
    });
  });

  it('validates GTASKS_API_BASE_URL allowing https or loopback http and refusing insecure non-loopback http', () => {
    expect(validateApiBaseUrl(undefined)).toEqual({ ok: true, value: undefined });
    expect(validateApiBaseUrl('https://tasks.googleapis.com/tasks/v1')).toEqual({
      ok: true,
      value: 'https://tasks.googleapis.com/tasks/v1',
    });
    expect(validateApiBaseUrl('http://127.0.0.1:4321/tasks/v1')).toEqual({
      ok: true,
      value: 'http://127.0.0.1:4321/tasks/v1',
    });
    expect(validateApiBaseUrl('http://localhost:4321/tasks/v1')).toEqual({
      ok: true,
      value: 'http://localhost:4321/tasks/v1',
    });

    const insecure = validateApiBaseUrl('http://evil.example/tasks/v1');
    expect(insecure.ok).toBe(false);
    if (!insecure.ok) {
      expect(insecure.error).toBe(
        'Invalid GTASKS_API_BASE_URL "http://evil.example/tasks/v1": must be https:// or loopback http://127.0.0.1',
      );
    }

    expect(formatCliHelp()).toContain('gtasks <command>');
    expect(formatJsonOutput({ ok: true })).toBe('{\n  "ok": true\n}');
  });
});

describe('runCliCommand execution (CV-2, CV-3, D10, D13, D29, I4, I6)', () => {
  it('runs auth, lists, and tasks commands in text and --json modes with @default guard and secret redaction', async () => {
    const env = createEnvMock();
    const fs = createFsMock();
    const now = () => new Date('2026-01-05T09:00:00.000Z');
    const oauth = createOAuthMock(now);
    const gtasks = createGTasksMock(now);
    const auth = createAuthRuntime({
      readEnv: env.read,
      fs,
      oauth: {
        exchangeCode: oauth.exchangeCode,
        refreshToken: oauth.refreshToken,
        revokeToken: oauth.revokeToken,
      },
      now,
    });

    const version = await runCliCommand(['--version'], { auth, gtasks });
    expect(version).toEqual({ exitCode: 0, stdout: 'gtasks 2.0.0', stderr: '' });

    const listsJson = await runCliCommand(['lists', 'list', '--json'], { auth, gtasks });
    expect(listsJson.exitCode).toBe(0);
    expect(JSON.parse(listsJson.stdout).items.length).toBe(3);

    const delDefault = await runCliCommand(['lists', 'delete', '@default'], { auth, gtasks });
    expect(delDefault).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: 'Cannot delete the @default task list',
    });

    const created = await runCliCommand(['tasks', 'create', 'Demo', '--due', '2026-05-10', '--json'], {
      auth,
      gtasks,
    });
    expect(created.exitCode).toBe(0);
    expect(JSON.parse(created.stdout).due).toBe('2026-05-10T00:00:00.000Z');

    const cleared = await runCliCommand(['tasks', 'update', 'task_1', '--notes', '', '--due', '', '--json'], {
      auth,
      gtasks,
    });
    expect(cleared.exitCode).toBe(0);
    const clearedTask = JSON.parse(cleared.stdout);
    expect('notes' in clearedTask).toBe(false);
    expect('due' in clearedTask).toBe(false);

    gtasks.failNext({ kind: 'http', status: 500, message: 'err Bearer ya29.secret-cli' });
    const failed = await runCliCommand(['tasks', 'list'], { auth, gtasks });
    expect(failed).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: 'Google Tasks API error: err Bearer [REDACTED]',
    });
  });

  it('surfaces truncation note and truncated: true when search tasks hits the 20-page scan cap (D20, TK-3)', async () => {
    const env = createEnvMock();
    const fs = createFsMock();
    const now = () => new Date('2026-01-05T09:00:00.000Z');
    const oauth = createOAuthMock(now);
    const gtasks = createGTasksMock(now);
    const auth = createAuthRuntime({
      readEnv: env.read,
      fs,
      oauth: {
        exchangeCode: oauth.exchangeCode,
        refreshToken: oauth.refreshToken,
        revokeToken: oauth.revokeToken,
      },
      now,
    });

    let calls = 0;
    const pagedGTasks = {
      ...gtasks,
      listTasks: async () => {
        calls++;
        return {
          ok: true as const,
          value: {
            items: [],
            ...(calls <= 21 ? { nextPageToken: `page_${calls + 1}` } : {}),
          },
        };
      },
    };

    const textOut = await runCliCommand(['tasks', 'search', 'needle'], { auth, gtasks: pagedGTasks });
    expect(textOut.exitCode).toBe(0);
    expect(calls).toBe(20);
    expect(textOut.stdout).toContain('20-page (2,000-task) per-list scan limit');

    calls = 0;
    const jsonOut = await runCliCommand(['tasks', 'search', 'needle', '--json'], { auth, gtasks: pagedGTasks });
    expect(jsonOut.exitCode).toBe(0);
    expect(JSON.parse(jsonOut.stdout)).toEqual({ query: 'needle', items: [], truncated: true, stoppedBy: 'scan-cap' });
  });

  it('supports --deadline and --clear-deadline on tasks create and update (D41)', async () => {
    const env = createEnvMock();
    const fs = createFsMock();
    const now = () => new Date('2026-01-05T09:00:00.000Z');
    const oauth = createOAuthMock(now);
    const gtasks = createGTasksMock(now);
    const auth = createAuthRuntime({
      readEnv: env.read,
      fs,
      oauth: {
        exchangeCode: oauth.exchangeCode,
        refreshToken: oauth.refreshToken,
        revokeToken: oauth.revokeToken,
      },
      now,
    });
    const created = await runCliCommand(
      ['tasks', 'create', 'File taxes', '--due', '2026-04-01', '--deadline', '2026-04-15', '--json'],
      { auth, gtasks },
    );
    expect(created.exitCode).toBe(0);
    const createdTask = JSON.parse(created.stdout);
    expect(createdTask.deadline).toBe('2026-04-15');

    const cleared = await runCliCommand(['tasks', 'update', createdTask.id, '--clear-deadline', '--json'], {
      auth,
      gtasks,
    });
    expect(cleared.exitCode).toBe(0);
    expect(JSON.parse(cleared.stdout).deadline).toBeUndefined();
  });
});
