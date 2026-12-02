import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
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
      expect(ver.stdout.trim()).toBe('gtasks 2.0.0');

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
    expect(bunRun.stdout.trim()).toBe('gtasks 2.0.0');

    const nodeCheck = spawnSync('node', ['dist/cli.js', '--version'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    if (nodeCheck.error === undefined) {
      expect(nodeCheck.status).toBe(0);
      expect(nodeCheck.stdout.trim()).toBe('gtasks 2.0.0');
    }
  });
});
