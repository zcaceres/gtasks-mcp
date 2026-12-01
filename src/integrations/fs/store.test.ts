import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNodeFsStore } from './store.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'gtasks-fs-test-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('createNodeFsStore (I2, D13)', () => {
  it('returns ok(undefined) when reading a missing file', async () => {
    const store = createNodeFsStore();
    const dir = makeTempDir();
    const res = await store.readFile(join(dir, 'does-not-exist.json'));
    expect(res).toEqual({ ok: true, value: undefined });
  });

  it('creates parent directory with 0700 and writes credentials atomically with 0600 permissions', async () => {
    const store = createNodeFsStore();
    const dir = makeTempDir();
    const nestedDir = join(dir, 'nested', 'gtasks-mcp');
    const filePath = join(nestedDir, 'credentials.json');

    const written = await store.writeFile(filePath, '{"access_token":"ya29.test"}', 0o600);
    expect(written).toEqual({ ok: true, value: undefined });

    const read = await store.readFile(filePath);
    expect(read).toEqual({ ok: true, value: '{"access_token":"ya29.test"}' });

    if (process.platform !== 'win32') {
      const fileMode = statSync(filePath).mode & 0o777;
      const dirMode = statSync(nestedDir).mode & 0o777;
      expect(fileMode).toBe(0o600);
      expect(dirMode).toBe(0o700);
    }
  });

  it('removes an existing file and succeeds idempotently when already missing', async () => {
    const store = createNodeFsStore();
    const dir = makeTempDir();
    const filePath = join(dir, 'credentials.json');

    await store.writeFile(filePath, '{}', 0o600);
    expect(await store.removeFile(filePath)).toEqual({ ok: true, value: true });
    expect(await store.removeFile(filePath)).toEqual({ ok: true, value: false });
    expect(await store.readFile(filePath)).toEqual({ ok: true, value: undefined });
  });
});
