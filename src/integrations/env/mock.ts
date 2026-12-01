import type { EnvSnapshot, Platform } from '../../auth/nouns.ts';

export type EnvMock = {
  readonly read: () => EnvSnapshot;
  readonly set: (key: string, value: string) => void;
  readonly unset: (key: string) => void;
  readonly setPlatform: (platform: Platform) => void;
};

export const createEnvMock = (): EnvMock => {
  let platform: Platform = 'darwin';
  const homeDir = '/home/user';
  const vars = new Map<string, string>();

  return {
    read: (): EnvSnapshot => ({
      platform,
      homeDir,
      vars: Object.fromEntries(vars.entries()),
    }),
    set: (key: string, value: string): void => {
      vars.set(key, value);
    },
    unset: (key: string): void => {
      vars.delete(key);
    },
    setPlatform: (next: Platform): void => {
      platform = next;
    },
  };
};
