import { runCliCommand } from '../../src/app/cli-runner.ts';
import { createAuthRuntime } from '../../src/integrations/oauth/runtime.ts';
import { ok } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

export const runCliHarnessCommand: Command = {
  kind: 'domain',
  usage: 'run-cli [args...]',
  summary: 'run a gtasks CLI invocation against the in-memory world mocks',
  run: async (args, world) => {
    const auth = createAuthRuntime({
      readEnv: world.env.read,
      fs: world.fs,
      oauth: {
        exchangeCode: world.oauth.exchangeCode,
        refreshToken: world.oauth.refreshToken,
        revokeToken: world.oauth.revokeToken,
      },
      now: world.clock.now,
    });
    const res = await runCliCommand(args, { auth, gtasks: world.gtasks });
    const body = res.exitCode === 0 ? res.stdout : res.stderr;
    return ok([`[exit ${res.exitCode}]`, ...(body.length > 0 ? body.split('\n') : [])]);
  },
};
