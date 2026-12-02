import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { runReplayVerification } from './runner.ts';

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
});
