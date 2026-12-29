import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('gtasks CLI entrypoint & built dist/ artifacts (CV-2, CV-3, CV-4, D3, D4, D27, D29)', () => {
  it('runs src/cli.ts --version, auth status --json, and rejects insecure GTASKS_API_BASE_URL', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'gtasks-cli-test-'));
    try {
      const cleanEnv: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (v !== undefined && !k.startsWith('GTASKS_')) cleanEnv[k] = v;
      }
      cleanEnv.XDG_CONFIG_HOME = tempDir;
      cleanEnv.HOME = tempDir;

      const ver = spawnSync(process.execPath, ['run', 'src/cli.ts', '--version'], {
        cwd: process.cwd(),
        env: cleanEnv,
        encoding: 'utf8',
      });
      expect(ver.status).toBe(0);
      expect(ver.stdout.trim()).toBe('gtasks 2.1.1');

      const status = spawnSync(process.execPath, ['run', 'src/cli.ts', 'auth', 'status', '--json'], {
        cwd: process.cwd(),
        env: cleanEnv,
        encoding: 'utf8',
      });
      expect(status.status).toBe(0);
      const parsed = JSON.parse(status.stdout);
      expect(parsed.configured).toBe(false);
      expect(parsed.authenticated).toBe(false);

      const badUrl = spawnSync(process.execPath, ['run', 'src/cli.ts', 'lists', 'list'], {
        cwd: process.cwd(),
        env: { ...cleanEnv, GTASKS_API_BASE_URL: 'http://evil.example/tasks/v1' },
        encoding: 'utf8',
      });
      expect(badUrl.status).toBe(1);
      expect(badUrl.stderr).toContain('Invalid GTASKS_API_BASE_URL');
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('builds dist/index.js and dist/cli.js runnable on Node >=22 (when present) and includes slim Dockerfile (D27)', () => {
    expect(existsSync(join(process.cwd(), 'Dockerfile'))).toBe(true);
    expect(existsSync(join(process.cwd(), 'smithery.yaml'))).toBe(false);

    const build = spawnSync(process.execPath, ['run', 'build'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    expect(build.status).toBe(0);
    expect(existsSync(join(process.cwd(), 'dist/index.js'))).toBe(true);
    expect(existsSync(join(process.cwd(), 'dist/cli.js'))).toBe(true);

    const bunRun = spawnSync(process.execPath, ['dist/cli.js', '--version'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    expect(bunRun.status).toBe(0);
    expect(bunRun.stdout.trim()).toBe('gtasks 2.1.1');

    const nodeCheck = spawnSync('node', ['dist/cli.js', '--version'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    if (nodeCheck.error === undefined) {
      expect(nodeCheck.status).toBe(0);
      expect(nodeCheck.stdout.trim()).toBe('gtasks 2.1.1');
    }
  });

  it('builds dist/index.js and dist/cli.js from only the files copied into the Dockerfile builder stage (D27, D45)', async () => {
    const dockerfile = await readFile(join(process.cwd(), 'Dockerfile'), 'utf8');
    const copySpecs: Array<{ sources: string[]; dest: string }> = [];
    for (const rawLine of dockerfile.split('\n')) {
      const line = rawLine.trim();
      if (line.startsWith('RUN bun run build')) break;
      if (!line.startsWith('COPY ') || line.startsWith('COPY --from=')) continue;
      const parts = line.slice('COPY '.length).trim().split(/\s+/);
      const dest = parts.at(-1);
      const sources = parts.slice(0, -1);
      if (dest !== undefined && sources.length > 0) {
        copySpecs.push({ sources, dest });
      }
    }
    expect(copySpecs.length).toBeGreaterThan(0);

    const tempDir = await mkdtemp(join(tmpdir(), 'gtasks-docker-build-test-'));
    try {
      for (const { sources, dest } of copySpecs) {
        const cleanDest = dest.replace(/^\.\//, '').replace(/\/$/, '');
        for (const src of sources) {
          const target = cleanDest === '' ? join(tempDir, src) : join(tempDir, cleanDest);
          await cp(join(process.cwd(), src), target, { recursive: true });
        }
      }
      await symlink(join(process.cwd(), 'node_modules'), join(tempDir, 'node_modules'));

      const build = spawnSync(process.execPath, ['run', 'build'], {
        cwd: tempDir,
        encoding: 'utf8',
      });
      expect(build.status, build.stderr || build.stdout).toBe(0);
      expect(existsSync(join(tempDir, 'dist/index.js'))).toBe(true);
      expect(existsSync(join(tempDir, 'dist/cli.js'))).toBe(true);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('supports `gtasks mcp` as an alias for `gtasks-mcp` across stdio, --read-only, --help, and flag validation (D8, D29, D30, I3)', () => {
    const help = spawnSync(process.execPath, ['run', 'src/cli.ts', 'mcp', '--help'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('mcp [--http');

    const badFlags = spawnSync(process.execPath, ['run', 'src/cli.ts', 'mcp', '--port', '3000'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    expect(badFlags.status).toBe(1);
    expect(badFlags.stdout).toBe('');
    expect(badFlags.stderr.trim()).toBe('--port requires --http');

    const rpcInput = `${[
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'cli-mcp-alias-test', version: '1.0.0' },
        },
      }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    ].join('\n')}\n`;

    const stdioRes = spawnSync(process.execPath, ['run', 'src/cli.ts', 'mcp'], {
      cwd: process.cwd(),
      input: rpcInput,
      encoding: 'utf8',
      timeout: 5000,
    });
    expect(stdioRes.status).toBe(0);
    const messages = stdioRes.stdout
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const toolsMsg = messages.find((m) => m.id === 2);
    expect(toolsMsg?.result?.tools?.length).toBe(19);

    const roRes = spawnSync(process.execPath, ['run', 'src/cli.ts', 'mcp', '--read-only'], {
      cwd: process.cwd(),
      input: rpcInput,
      encoding: 'utf8',
      timeout: 5000,
    });
    expect(roRes.status).toBe(0);
    const roMessages = roRes.stdout
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const roToolsMsg = roMessages.find((m) => m.id === 2);
    expect(roToolsMsg?.result?.tools?.length).toBe(7);
  });
});
