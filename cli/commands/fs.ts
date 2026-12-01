import { err, ok } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

const formatMode = (mode: number): string => `0${mode.toString(8)}`;

export const fs: Command = {
  kind: 'world',
  usage: 'fs write <path> <content...> | fs remove <path> | fs stat <path> | fs fail-next-write <reason...>',
  summary: 'mutate or inspect the mocked local filesystem',
  run: async ([action, target, ...rest], world) => {
    if (action === 'write' && target && rest.length > 0) {
      const content = rest.join(' ');
      const written = await world.fs.writeFile(target, content, 0o600);
      if (!written.ok) return err(written.error);
      return ok([`wrote ${target} (mode 0600)`]);
    }
    if (action === 'remove' && target) {
      const removed = await world.fs.removeFile(target);
      if (!removed.ok) return err(removed.error);
      return ok([removed.value ? `removed ${target}` : `not found ${target}`]);
    }
    if (action === 'stat' && target) {
      const info = world.fs.stat(target);
      if (!info) return ok([`missing ${target}`]);
      return ok([`mode=${formatMode(info.mode)}`]);
    }
    if (action === 'fail-next-write') {
      const reason = [target, ...rest].filter((s): s is string => s !== undefined).join(' ') || 'EACCES: read-only';
      world.fs.failNextWrite(reason);
      return ok([`next write will fail: ${reason}`]);
    }
    return err(`usage: ${fs.usage}`);
  },
};
