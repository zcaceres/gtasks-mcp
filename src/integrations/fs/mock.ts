import type { FileStat, ReadFile, RemoveFile, WriteFile } from '../../auth/ports.ts';
import { err, ok, type Result } from '../../shared/types.ts';

type StoredFile = {
  readonly content: string;
  readonly mode: number;
};

export type FsMock = {
  readonly readFile: ReadFile;
  readonly writeFile: WriteFile;
  readonly removeFile: RemoveFile;
  readonly stat: (path: string) => FileStat | undefined;
  readonly failNextWrite: (reason: string) => void;
};

export const createFsMock = (): FsMock => {
  const files = new Map<string, StoredFile>();
  let nextWriteError: string | undefined;

  return {
    readFile: async (path: string): Promise<Result<string | undefined, string>> => {
      const entry = files.get(path);
      return ok(entry?.content);
    },
    writeFile: async (path: string, content: string, mode: number): Promise<Result<void, string>> => {
      if (nextWriteError !== undefined) {
        const message = nextWriteError;
        nextWriteError = undefined;
        return err(message);
      }
      files.set(path, { content, mode });
      return ok(undefined);
    },
    removeFile: async (path: string): Promise<Result<boolean, string>> => {
      return ok(files.delete(path));
    },
    stat: (path: string): FileStat | undefined => {
      const entry = files.get(path);
      return entry ? { mode: entry.mode } : undefined;
    },
    failNextWrite: (reason: string): void => {
      nextWriteError = reason;
    },
  };
};
