import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TaskId, TaskListId } from '../../shared/types.ts';
import { createGTasksRestClient } from '../gtasks/client.ts';
import { REPLAY_ACCESS_TOKEN } from './replay-server.ts';
import { runLiveVerification, runReplayVerification, startReplayGoogleTasksServer } from './runner.ts';

describe('Multi-form-factor offline replay verification (CV-5, D1, D4, D28)', () => {
  it('verifies unmodified built dist/cli.js and dist/index.js across cli, mcp-stdio, and mcp-http', async () => {
    const build = spawnSync(process.execPath, ['run', 'build'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    expect(build.status).toBe(0);

    const summary = await runReplayVerification();
    expect(summary.mode).toBe('replay');
    expect(summary.failed).toBe(0);
    expect(summary.passed).toBe(3);
    expect(summary.results.map((r) => r.formFactor)).toEqual(['cli', 'mcp-stdio', 'mcp-http']);
  });

  it('runLiveVerification exercises CRUD, search, move, clear, and MCP resources across all three form factors and cleans up the temp list (D28, CV-5)', async () => {
    const accessToken = 'ya29.live-test-token';
    const requests: string[] = [];
    const createdListTitles: string[] = [];
    const spy = await startReplayGoogleTasksServer({
      accessToken,
      onRequest: ({ method, path, body }) => {
        requests.push(`${method} ${path}`);
        if (method === 'POST' && path === '/users/@me/lists') {
          const parsed: unknown = JSON.parse(body);
          if (typeof parsed === 'object' && parsed !== null && 'title' in parsed && typeof parsed.title === 'string') {
            createdListTitles.push(parsed.title);
          }
        }
      },
    });
    const tempDir = await mkdtemp(join(tmpdir(), 'gtasks-live-test-'));
    const credsPath = join(tempDir, 'credentials.json');
    const savedEnv: Record<string, string | undefined> = {
      GTASKS_CLIENT_ID: process.env.GTASKS_CLIENT_ID,
      GTASKS_CLIENT_SECRET: process.env.GTASKS_CLIENT_SECRET,
      GTASKS_CREDENTIALS_PATH: process.env.GTASKS_CREDENTIALS_PATH,
      GTASKS_API_BASE_URL: process.env.GTASKS_API_BASE_URL,
      GTASKS_READ_ONLY: process.env.GTASKS_READ_ONLY,
    };

    try {
      await writeFile(
        credsPath,
        JSON.stringify({
          access_token: accessToken,
          refresh_token: '1//live-test-refresh',
          expiry_date: Date.now() + 3_600_000,
          scope: 'https://www.googleapis.com/auth/tasks',
        }),
        { mode: 0o600 },
      );
      process.env.GTASKS_CLIENT_ID = 'live-test-client-id';
      process.env.GTASKS_CLIENT_SECRET = 'live-test-client-secret';
      process.env.GTASKS_CREDENTIALS_PATH = credsPath;
      process.env.GTASKS_API_BASE_URL = spy.baseUrl;
      delete process.env.GTASKS_READ_ONLY;

      const summary = await runLiveVerification();
      expect(summary.mode).toBe('live');
      expect(summary.failed).toBe(0);
      expect(summary.passed).toBe(3);
      expect(createdListTitles.some((t) => /^gtasks-mcp-verify-\d+$/.test(t))).toBe(true);
      expect(requests.some((r) => /^DELETE \/users\/@me\/lists\/[^/]+$/.test(r))).toBe(true);
      expect(requests.some((r) => /^POST \/lists\/[^/]+\/tasks\/[^/]+\/move$/.test(r))).toBe(true);
      expect(requests.some((r) => /^DELETE \/lists\/[^/]+\/tasks\/[^/]+$/.test(r))).toBe(true);
      expect(requests.some((r) => /^POST \/lists\/[^/]+\/clear$/.test(r))).toBe(true);
      expect(requests.some((r) => /^GET \/lists\/[^/]+\/tasks\/[^/]+$/.test(r))).toBe(true);
      const allChecks = summary.results
        .flatMap((r) => r.checks)
        .join('\n')
        .toLowerCase();
      expect(allChecks).toContain('search');
      expect(allChecks).toContain('move');
      expect(allChecks).toContain('delete');
      expect(allChecks).toContain('clear');
      expect(allChecks).toContain('resource');
    } finally {
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      await spy.close();
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('replay server round-trips deadline, undelete, and completed/updated list filters (D41, D42)', async () => {
    const server = await startReplayGoogleTasksServer();
    try {
      const client = createGTasksRestClient({
        baseUrl: server.baseUrl,
        getAccessToken: async () => ({ ok: true, value: REPLAY_ACCESS_TOKEN }),
      });

      const created = await client.createTask({
        taskListId: TaskListId('@default'),
        title: 'Deadline task',
        deadline: '2026-06-15',
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      expect(created.value.deadline).toBe('2026-06-15');

      const cleared = await client.updateTask({
        taskListId: TaskListId('@default'),
        taskId: created.value.id,
        patch: { deadline: null },
      });
      expect(cleared.ok).toBe(true);
      if (!cleared.ok) return;
      expect(cleared.value.deadline).toBeUndefined();

      const del = await client.deleteTask(TaskListId('@default'), created.value.id);
      expect(del.ok).toBe(true);

      const restored = await client.updateTask({
        taskListId: TaskListId('@default'),
        taskId: created.value.id,
        patch: { deleted: false },
      });
      expect(restored.ok).toBe(true);
      if (!restored.ok) return;
      expect(restored.value.deleted).toBeUndefined();

      const filtered = await client.listTasks({
        taskListId: TaskListId('@default'),
        maxResults: 20,
        showCompleted: true,
        showHidden: true,
        showDeleted: false,
        showAssigned: false,
        completedMin: '2026-01-04T00:00:00.000Z',
        completedMax: '2026-01-05T00:00:00.000Z',
        updatedMin: '2026-01-04T00:00:00.000Z',
      });
      expect(filtered.ok).toBe(true);
      if (!filtered.ok) return;
      expect(filtered.value.items.map((t) => t.id)).toEqual([TaskId('task_2')]);
    } finally {
      await server.close();
    }
  });
});
