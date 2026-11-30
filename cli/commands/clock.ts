import { parseDuration } from '../../src/integrations/clock/mock.ts';
import { err, ok } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

export const clock: Command = {
  kind: 'world',
  usage: 'clock | clock advance <30m|3h|14d> | clock set <ISO time>',
  summary: "the world's time; it moves only when you move it",
  run: async ([sub, value], world) => {
    switch (sub) {
      case undefined:
        return ok([world.clock.now().toISOString()]);
      case 'advance': {
        const duration = parseDuration(value ?? '');
        if (!duration.ok) return err(duration.error);
        return ok([world.clock.advance(duration.value).toISOString()]);
      }
      case 'set': {
        const to = new Date(value ?? '');
        if (Number.isNaN(to.getTime())) return err(`not a time: "${value ?? ''}"`);
        return ok([world.clock.set(to).toISOString()]);
      }
      default:
        return err(`usage: ${clock.usage}`);
    }
  },
};
