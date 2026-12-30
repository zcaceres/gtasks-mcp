import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import { redactSecrets } from '../../shared/redact.ts';
import { isDirectExecution } from '../entrypoint.ts';
import { REPLAY_ACCESS_TOKEN, startReplayGoogleTasksServer } from './replay-server.ts';

export { startReplayGoogleTasksServer } from './replay-server.ts';

const idObjectSchema = z.object({ id: z.string() });
const createdTaskOutSchema = z.object({ id: z.string(), due: z.string().optional() });
const pageOutSchema = z.object({ items: z.array(z.unknown()) });

export type FormFactorName = 'cli' | 'mcp-stdio' | 'mcp-http';

export type FormFactorCheckResult = {
  readonly formFactor: FormFactorName;
  readonly status: 'pass' | 'fail';
  readonly checks: readonly string[];
  readonly error?: string;
};

export type VerificationSummary = {
  readonly mode: 'replay' | 'live';
  readonly results: readonly FormFactorCheckResult[];
  readonly passed: number;
  readonly failed: number;
};

const runProcessAsync = (
  command: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly env: Record<string, string> },
): Promise<{ readonly status: number; readonly stdout: string; readonly stderr: string }> =>
  new Promise((resolveProc, rejectProc) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', rejectProc);
    child.on('close', (code) => {
      resolveProc({ status: code ?? 1, stdout, stderr });
    });
  });

const findFreePort = (): Promise<number> =>
  new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr !== null ? addr.port : 0;
      server.close(() => resolvePort(port));
    });
  });

const spawnHttpDistServer = async (
  distIndexPath: string,
  port: number,
  env: Record<string, string>,
  extraArgs: readonly string[] = [],
): Promise<{ readonly url: string; readonly stop: () => Promise<void> }> => {
  const child = spawn(
    process.execPath,
    [distIndexPath, '--http', '--host', '127.0.0.1', '--port', String(port), ...extraArgs],
    {
      cwd: process.cwd(),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  let stderrBuf = '';
  let stdoutBuf = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    stdoutBuf += chunk;
  });

  const url = await new Promise<string>((resolveUrl, rejectUrl) => {
    const timer = setTimeout(() => {
      rejectUrl(new Error(`Timed out starting dist/index.js --http (stderr: ${stderrBuf})`));
    }, 5000);
    child.stderr.on('data', (chunk: string) => {
      stderrBuf += chunk;
      const match = /listening on (http:\/\/[^\s]+)/.exec(stderrBuf);
      if (match?.[1]) {
        clearTimeout(timer);
        resolveUrl(match[1]);
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      rejectUrl(new Error(`dist/index.js --http exited early with code ${code}: ${stderrBuf}`));
    });
  });

  if (stdoutBuf.trim().length > 0) {
    child.kill('SIGTERM');
    throw new Error(`Unexpected stdout output in --http mode: ${stdoutBuf}`);
  }

  return {
    url,
    stop: async () => {
      child.kill('SIGTERM');
      await new Promise<void>((resolveStop) => {
        child.once('exit', () => resolveStop());
        setTimeout(() => resolveStop(), 1000);
      });
    },
  };
};

const extractToolText = (res: unknown): string => {
  if (typeof res === 'object' && res !== null && 'content' in res) {
    const content = res.content;
    if (Array.isArray(content) && content[0] && typeof content[0] === 'object' && 'text' in content[0]) {
      return String(content[0].text);
    }
  }
  return '';
};

const ensureDistBuilt = (cwd: string): { readonly distCli: string; readonly distIndex: string } => {
  const distCli = join(cwd, 'dist/cli.js');
  const distIndex = join(cwd, 'dist/index.js');
  if (!existsSync(distCli) || !existsSync(distIndex)) {
    throw new Error('dist/cli.js and dist/index.js must be built first (run `bun run build`)');
  }
  return { distCli, distIndex };
};

const runFormFactorCheck = async (
  formFactor: FormFactorName,
  fn: (checks: string[]) => Promise<void>,
): Promise<FormFactorCheckResult> => {
  try {
    const checks: string[] = [];
    await fn(checks);
    return { formFactor, status: 'pass', checks };
  } catch (error: unknown) {
    return {
      formFactor,
      status: 'fail',
      checks: [],
      error: redactSecrets(error instanceof Error ? error.message : String(error)),
    };
  }
};

const withMcpClient = async (
  name: string,
  transport: StdioClientTransport | StreamableHTTPClientTransport,
  fn: (client: Client) => Promise<void>,
): Promise<void> => {
  const client = new Client({ name, version: '1.0.0' });
  await client.connect(transport);
  try {
    await fn(client);
  } finally {
    await client.close();
  }
};

const summarizeResults = (
  mode: VerificationSummary['mode'],
  results: readonly FormFactorCheckResult[],
): VerificationSummary => ({
  mode,
  results,
  passed: results.filter((r) => r.status === 'pass').length,
  failed: results.filter((r) => r.status === 'fail').length,
});

/**
 * Offline deterministic verification across `cli`, `mcp-stdio`, and `mcp-http` using unmodified built `dist/` binaries (D28).
 */
export const runReplayVerification = async (cwd: string = process.cwd()): Promise<VerificationSummary> => {
  const { distCli, distIndex } = ensureDistBuilt(cwd);

  const tempDir = await mkdtemp(join(tmpdir(), 'gtasks-verify-replay-'));
  const replayServer = await startReplayGoogleTasksServer();
  const credsPath = join(tempDir, 'credentials.json');
  const results: FormFactorCheckResult[] = [];

  try {
    await writeFile(
      credsPath,
      JSON.stringify({
        access_token: REPLAY_ACCESS_TOKEN,
        refresh_token: '1//replay-refresh',
        expiry_date: Date.now() + 3_600_000,
        scope: 'https://www.googleapis.com/auth/tasks',
      }),
      { mode: 0o600 },
    );

    const baseEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined && !k.startsWith('GTASKS_')) baseEnv[k] = v;
    }
    baseEnv.GTASKS_CLIENT_ID = 'replay-client-id';
    baseEnv.GTASKS_CLIENT_SECRET = 'replay-client-secret';
    baseEnv.GTASKS_CREDENTIALS_PATH = credsPath;
    baseEnv.GTASKS_API_BASE_URL = replayServer.baseUrl;
    // Isolate from any local `<configDir>/access.json` without setting GTASKS_ACCESS_FILE (fail-closed, D46).
    baseEnv.XDG_CONFIG_HOME = join(tempDir, 'config');
    baseEnv.APPDATA = join(tempDir, 'config');

    // 1. CLI form factor
    results.push(
      await runFormFactorCheck('cli', async (checks) => {
        const listRes = await runProcessAsync(process.execPath, [distCli, 'tasks', 'list', '--json'], {
          cwd,
          env: baseEnv,
        });
        if (listRes.status !== 0) throw new Error(`cli tasks list failed: ${listRes.stderr}`);
        const page = pageOutSchema.parse(JSON.parse(listRes.stdout));
        if (page.items.length !== 2) throw new Error(`Expected 2 active tasks, got ${page.items.length}`);
        checks.push('tasks list --json (2 active tasks)');

        const createRes = await runProcessAsync(
          process.execPath,
          [distCli, 'tasks', 'create', 'Replay-CLI', '--due', '2026-06-01', '--json'],
          { cwd, env: baseEnv },
        );
        if (createRes.status !== 0) throw new Error(`cli tasks create failed: ${createRes.stderr}`);
        const created = createdTaskOutSchema.parse(JSON.parse(createRes.stdout));
        if (created.due !== '2026-06-01T00:00:00.000Z') throw new Error(`Unexpected due date: ${created.due ?? ''}`);
        checks.push(`tasks create (${created.id}, due 2026-06-01)`);

        const delDefault = await runProcessAsync(process.execPath, [distCli, 'lists', 'delete', '@default'], {
          cwd,
          env: baseEnv,
        });
        if (delDefault.status !== 1 || !delDefault.stderr.includes('@default')) {
          throw new Error(`Expected @default refusal, got status=${delDefault.status}`);
        }
        checks.push('lists delete @default refused (I4)');
      }),
    );

    // 2. MCP stdio form factor
    results.push(
      await runFormFactorCheck('mcp-stdio', async (checks) => {
        const transport = new StdioClientTransport({
          command: process.execPath,
          args: [distIndex],
          env: baseEnv,
          cwd,
        });
        await withMcpClient('verify-replay-stdio', transport, async (client) => {
          const tools = await client.listTools();
          if (tools.tools.length !== 19) throw new Error(`Expected 19 tools, got ${tools.tools.length}`);
          checks.push('tools/list (19 tools)');

          const listed = await client.callTool({ name: 'tasks_list', arguments: {} });
          if (listed.isError || !extractToolText(listed).includes('Replay-CLI')) {
            throw new Error(`Unexpected tasks_list response: ${extractToolText(listed)}`);
          }
          checks.push('tasks_list sees created task');

          const resources = await client.listResources();
          if (resources.resources.length < 3 || 'nextCursor' in resources) {
            throw new Error(`Unexpected resources/list response (${resources.resources.length})`);
          }
          checks.push(`resources/list (${resources.resources.length} resources, no nextCursor)`);

          const read = await client.readResource({ uri: 'gtasks:///lists/list_work/tasks/task_w1' });
          const first = read.contents[0];
          if (!first || !('text' in first) || !first.text.includes('Ship v2 release')) {
            throw new Error('resources/read mismatch');
          }
          checks.push('resources/read O(1)');
        });
      }),
    );

    // 3. MCP Streamable HTTP form factor
    results.push(
      await runFormFactorCheck('mcp-http', async (checks) => {
        const port = await findFreePort();
        const httpProc = await spawnHttpDistServer(distIndex, port, baseEnv, ['--no-auth']);
        try {
          const sse = await fetch(`http://127.0.0.1:${port}/sse`);
          if (sse.status !== 404) throw new Error(`Expected 404 on /sse, got ${sse.status}`);
          const evil = await fetch(httpProc.url, {
            method: 'POST',
            headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
            body: '{}',
          });
          if (evil.status !== 403) throw new Error(`Expected 403 on evil Origin, got ${evil.status}`);
          checks.push('guards (/sse -> 404, evil Origin -> 403)');

          const transport = new StreamableHTTPClientTransport(new URL(httpProc.url));
          await withMcpClient('verify-replay-http', transport, async (client) => {
            const tools = await client.listTools();
            if (tools.tools.length !== 19) throw new Error(`Expected 19 tools, got ${tools.tools.length}`);
            checks.push('tools/list (19 tools)');

            const search = await client.callTool({
              name: 'tasks_search',
              arguments: { query: 'milk', allLists: true },
            });
            if (search.isError || !extractToolText(search).includes('Found 3 matching tasks')) {
              throw new Error(`Unexpected tasks_search response: ${extractToolText(search)}`);
            }
            checks.push('tasks_search allLists (3 matches)');

            const read = await client.readResource({ uri: 'gtasks:///lists/list_work/tasks/task_w1' });
            const first = read.contents[0];
            if (!first || !('text' in first) || !first.text.includes('Ship v2 release')) {
              throw new Error('resources/read mismatch over HTTP');
            }
            checks.push('resources/read O(1)');
          });
        } finally {
          await httpProc.stop();
        }
      }),
    );
  } finally {
    await replayServer.close();
    await rm(tempDir, { recursive: true, force: true });
  }

  return summarizeResults('replay', results);
};

/**
 * On-demand live verification against a real authenticated Google Tasks account using an isolated temporary task list
 * deleted in `finally` (D28).
 */
export const runLiveVerification = async (cwd: string = process.cwd()): Promise<VerificationSummary> => {
  const { distCli, distIndex } = ensureDistBuilt(cwd);

  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v;
  }

  const tempListTitle = `gtasks-mcp-verify-${Date.now()}`;
  const createList = await runProcessAsync(process.execPath, [distCli, 'lists', 'create', tempListTitle, '--json'], {
    cwd,
    env,
  });
  if (createList.status !== 0) {
    throw new Error(`Live setup failed (create temp list): ${redactSecrets(createList.stderr)}`);
  }
  const tempList = idObjectSchema.parse(JSON.parse(createList.stdout));
  const results: FormFactorCheckResult[] = [];

  try {
    // 1. CLI
    results.push(
      await runFormFactorCheck('cli', async (checks) => {
        const createdParent = await runProcessAsync(
          process.execPath,
          [distCli, 'tasks', 'create', 'Live-CLI-Parent', '--list', tempList.id, '--due', '2026-12-31', '--json'],
          { cwd, env },
        );
        if (createdParent.status !== 0) throw new Error(createdParent.stderr);
        const parentTask = idObjectSchema.parse(JSON.parse(createdParent.stdout));

        const createdChild = await runProcessAsync(
          process.execPath,
          [distCli, 'tasks', 'create', 'Live-CLI-Child', '--list', tempList.id, '--notes', 'live-cli-needle', '--json'],
          { cwd, env },
        );
        if (createdChild.status !== 0) throw new Error(createdChild.stderr);
        const childTask = idObjectSchema.parse(JSON.parse(createdChild.stdout));
        checks.push(`created ${parentTask.id} & ${childTask.id}`);

        const gotParent = await runProcessAsync(
          process.execPath,
          [distCli, 'tasks', 'get', parentTask.id, '--list', tempList.id, '--json'],
          { cwd, env },
        );
        if (gotParent.status !== 0) throw new Error(gotParent.stderr);

        const searched = await runProcessAsync(
          process.execPath,
          [distCli, 'tasks', 'search', 'live-cli-needle', '--list', tempList.id, '--json'],
          { cwd, env },
        );
        if (searched.status !== 0 || !searched.stdout.includes(childTask.id)) {
          throw new Error(`Unexpected live CLI search: ${searched.stderr || searched.stdout}`);
        }
        checks.push('get + search');

        const moved = await runProcessAsync(
          process.execPath,
          [distCli, 'tasks', 'move', childTask.id, '--list', tempList.id, '--parent', parentTask.id, '--json'],
          { cwd, env },
        );
        if (moved.status !== 0) throw new Error(moved.stderr);
        checks.push('move subtask');

        const updated = await runProcessAsync(
          process.execPath,
          [distCli, 'tasks', 'update', parentTask.id, '--list', tempList.id, '--clear-due', '--status', 'completed'],
          { cwd, env },
        );
        if (updated.status !== 0) throw new Error(updated.stderr);
        checks.push('updated + cleared due');

        const cleared = await runProcessAsync(process.execPath, [distCli, 'tasks', 'clear', '--list', tempList.id], {
          cwd,
          env,
        });
        if (cleared.status !== 0) throw new Error(cleared.stderr);
        checks.push('cleared completed');

        const deleted = await runProcessAsync(
          process.execPath,
          [distCli, 'tasks', 'delete', childTask.id, '--list', tempList.id],
          { cwd, env },
        );
        if (deleted.status !== 0) throw new Error(deleted.stderr);
        checks.push('deleted task');
      }),
    );

    // 2. MCP stdio
    let stdioTaskId: string | undefined;
    results.push(
      await runFormFactorCheck('mcp-stdio', async (checks) => {
        const transport = new StdioClientTransport({ command: process.execPath, args: [distIndex], env, cwd });
        await withMcpClient('verify-live-stdio', transport, async (client) => {
          const tools = await client.listTools();
          if (tools.tools.length !== 19) throw new Error(`Expected 19 tools, got ${tools.tools.length}`);
          checks.push('tools/list (19)');

          const created = await client.callTool({
            name: 'tasks_create',
            arguments: { taskListId: tempList.id, title: 'Live-MCP-Stdio', notes: 'live-mcp-needle' },
          });
          const createdText = extractToolText(created);
          if (created.isError) throw new Error(createdText);
          const idMatch = /\(id:\s*([^)]+)\)/.exec(createdText);
          if (!idMatch?.[1]) throw new Error(`Missing created task id in: ${createdText}`);
          stdioTaskId = idMatch[1];

          const searched = await client.callTool({
            name: 'tasks_search',
            arguments: { taskListId: tempList.id, query: 'live-mcp-needle' },
          });
          if (searched.isError || !extractToolText(searched).includes('Live-MCP-Stdio')) {
            throw new Error(`Unexpected live stdio tasks_search: ${extractToolText(searched)}`);
          }
          checks.push('tasks_create + tasks_search');

          const listedRes = await client.listResources();
          if (!Array.isArray(listedRes.resources)) throw new Error('Expected resources array from resources/list');
          const resourceUri = `gtasks:///lists/${tempList.id}/tasks/${stdioTaskId}`;
          const readRes = await client.readResource({ uri: resourceUri });
          const firstRes = readRes.contents[0];
          if (!firstRes || !('text' in firstRes) || !firstRes.text.includes('Live-MCP-Stdio')) {
            throw new Error('Unexpected live stdio resources/read response');
          }
          checks.push('resources/list + resources/read O(1)');
        });
      }),
    );

    // 3. MCP HTTP
    results.push(
      await runFormFactorCheck('mcp-http', async (checks) => {
        const port = await findFreePort();
        const httpProc = await spawnHttpDistServer(distIndex, port, env);
        try {
          const transport = new StreamableHTTPClientTransport(new URL(httpProc.url));
          await withMcpClient('verify-live-http', transport, async (client) => {
            const listed = await client.callTool({ name: 'tasks_list', arguments: { taskListId: tempList.id } });
            if (listed.isError || !extractToolText(listed).includes('Live-MCP-Stdio')) {
              throw new Error(`Unexpected live HTTP tasks_list: ${extractToolText(listed)}`);
            }
            checks.push('tasks_list over Streamable HTTP');

            if (stdioTaskId !== undefined) {
              const readRes = await client.readResource({
                uri: `gtasks:///lists/${tempList.id}/tasks/${stdioTaskId}`,
              });
              const firstRes = readRes.contents[0];
              if (!firstRes || !('text' in firstRes) || !firstRes.text.includes('Live-MCP-Stdio')) {
                throw new Error('Unexpected live HTTP resources/read response');
              }
              checks.push('resources/read O(1)');

              const del = await client.callTool({
                name: 'tasks_delete',
                arguments: { taskListId: tempList.id, taskId: stdioTaskId },
              });
              if (del.isError) throw new Error(extractToolText(del));
              checks.push('tasks_delete');
            }
          });
        } finally {
          await httpProc.stop();
        }
      }),
    );
  } finally {
    await runProcessAsync(process.execPath, [distCli, 'lists', 'delete', tempList.id], { cwd, env });
  }

  return summarizeResults('live', results);
};

if (isDirectExecution(import.meta.url)) {
  const flag = process.argv[2];
  const run = flag === '--live' ? runLiveVerification : runReplayVerification;
  run()
    .then((summary) => {
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      process.exitCode = summary.failed > 0 ? 1 : 0;
    })
    .catch((error: unknown) => {
      process.stderr.write(`${redactSecrets(error instanceof Error ? error.message : String(error))}\n`);
      process.exitCode = 1;
    });
}
