import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ListFiles, ReadFile, RemoveFile, WriteFile } from '../../auth/ports.ts';
import { err, ok, type Result } from '../../shared/types.ts';

export type NodeFsStore = {
  readonly readFile: ReadFile;
  readonly writeFile: WriteFile;
  readonly removeFile: RemoveFile;
  readonly listFiles: ListFiles;
};

const DIR_MODE = 0o700;

const isEnoent = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const createNodeFsStore = (): NodeFsStore => ({
  listFiles: async (dir: string): Promise<Result<readonly string[], string>> => {
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      return ok(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
    } catch (error: unknown) {
      if (isEnoent(error)) return ok([]);
      return err(errorMessage(error));
    }
  },
  readFile: async (path: string): Promise<Result<string | undefined, string>> => {
    try {
      const content = await readFile(path, 'utf8');
      return ok(content);
    } catch (error: unknown) {
      if (isEnoent(error)) return ok(undefined);
      return err(errorMessage(error));
    }
  },
  writeFile: async (path: string, content: string, mode: number): Promise<Result<void, string>> => {
    const dir = dirname(path);
    const tmpPath = join(dir, `.gtasks-tmp-${process.pid}-${randomBytes(8).toString('hex')}`);
    try {
      await mkdir(dir, { recursive: true, mode: DIR_MODE });
      if (process.platform !== 'win32') {
        await chmod(dir, DIR_MODE).catch(() => {});
      }
      await writeFile(tmpPath, content, { encoding: 'utf8', mode });
      if (process.platform !== 'win32') {
        await chmod(tmpPath, mode);
      }
      await rename(tmpPath, path);
      return ok(undefined);
    } catch (error: unknown) {
      await unlink(tmpPath).catch(() => {});
      return err(errorMessage(error));
    }
  },
  removeFile: async (path: string): Promise<Result<boolean, string>> => {
    try {
      await unlink(path);
      return ok(true);
    } catch (error: unknown) {
      if (isEnoent(error)) return ok(false);
      return err(errorMessage(error));
    }
  },
});
