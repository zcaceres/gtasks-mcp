import type { Listener } from '../../src/access/nouns.ts';
import { authenticateTailscale } from '../../src/access/verbs.ts';
import { checkRequestSize, httpAccessStartup } from '../../src/http/verbs.ts';
import { err, ok } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

export const httpAccessStartupCommand: Command = {
  kind: 'domain',
  usage: 'http-access-startup <policy|no-policy> [--no-auth]',
  summary: 'how gtasks-mcp --http starts: gated by an Access Policy, or open as without one',
  run: async (args) => {
    const [policy, ...rest] = args;
    if ((policy !== 'policy' && policy !== 'no-policy') || rest.some((a) => a !== '--no-auth')) {
      return err(`usage: ${httpAccessStartupCommand.usage}`);
    }
    const started = httpAccessStartup(policy === 'policy', rest.includes('--no-auth'));
    return started.ok ? ok([started.value]) : ok([`refused: ${started.error}`]);
  },
};

export const authenticateTailscaleCommand: Command = {
  kind: 'domain',
  usage: 'authenticate-tailscale <unix|tcp> [--login <login>] [--name <name>]',
  summary: 'what the Tailscale Auth Provider says about a request on a listener',
  run: async (args) => {
    const [listenerArg, ...rest] = args;
    if (listenerArg !== 'unix' && listenerArg !== 'tcp') return err(`usage: ${authenticateTailscaleCommand.usage}`);
    const listener: Listener = listenerArg;
    const headers: Record<string, string> = {};
    for (let i = 0; i < rest.length; i++) {
      const flag = rest[i];
      const val = rest[++i];
      if (val === undefined) return err(`usage: ${authenticateTailscaleCommand.usage}`);
      if (flag === '--login') headers['tailscale-user-login'] = val;
      else if (flag === '--name') headers['tailscale-user-name'] = val;
      else return err(`usage: ${authenticateTailscaleCommand.usage}`);
    }
    const outcome = authenticateTailscale({ headers, listener });
    switch (outcome.kind) {
      case 'authenticated':
        return ok([`authenticated ${outcome.principal.provider}:${outcome.principal.subject}`]);
      case 'not-mine':
        return ok(['not-mine']);
      case 'rejected':
        return ok([`rejected (${outcome.code}): ${outcome.reason}`]);
      default:
        return outcome satisfies never;
    }
  },
};

export const checkRequestSizeCommand: Command = {
  kind: 'domain',
  usage: 'check-request-size <content-length|none> [--require-length]',
  summary: 'whether a gated request body is accepted before it is read',
  run: async (args) => {
    const [length, ...rest] = args;
    if (length === undefined || rest.some((a) => a !== '--require-length')) {
      return err(`usage: ${checkRequestSizeCommand.usage}`);
    }
    const checked = checkRequestSize(length === 'none' ? undefined : length, rest.includes('--require-length'));
    return checked.ok ? ok(['allow']) : ok([`${checked.error.status} ${checked.error.message}`]);
  },
};
