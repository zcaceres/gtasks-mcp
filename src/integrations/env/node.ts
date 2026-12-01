import { homedir } from 'node:os';
import type { EnvSnapshot, Platform } from '../../auth/nouns.ts';

const toPlatform = (raw: NodeJS.Platform): Platform => {
  if (raw === 'win32') return 'win32';
  if (raw === 'darwin') return 'darwin';
  return 'linux';
};

export const readNodeEnv = (): EnvSnapshot => ({
  platform: toPlatform(process.platform),
  homeDir: homedir(),
  vars: { ...process.env },
});
