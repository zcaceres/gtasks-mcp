import type { Platform } from '../../src/auth/nouns.ts';
import { err, ok } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

const isPlatform = (value: string): value is Platform => value === 'darwin' || value === 'linux' || value === 'win32';

export const env: Command = {
  kind: 'world',
  usage: 'env set <key> <value> | env unset <key> | env platform <darwin|linux|win32>',
  summary: 'mutate the mocked OS environment and platform',
  run: async ([action, key, ...rest], world) => {
    if (action === 'set' && key) {
      const value = rest.join(' ');
      world.env.set(key, value);
      return ok([`env ${key} set`]);
    }
    if (action === 'unset' && key) {
      world.env.unset(key);
      return ok([`env ${key} unset`]);
    }
    if (action === 'platform' && key) {
      if (!isPlatform(key)) {
        return err(`unsupported platform "${key}" (expected darwin, linux, or win32)`);
      }
      world.env.setPlatform(key);
      return ok([`platform=${key}`]);
    }
    return err(`usage: ${env.usage}`);
  },
};
