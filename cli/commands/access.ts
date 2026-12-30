import type { Listener } from '../../src/access/nouns.ts';
import {
  authenticateRequest,
  authenticateTailscale,
  authorizeAccount,
  grantFor,
  parseAccessPolicy,
} from '../../src/access/verbs.ts';
import { parseAccountName } from '../../src/auth/verbs.ts';
import { allowPublicStartup, httpAccessStartup } from '../../src/http/verbs.ts';
import { err, ok } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

const isAccountName = (name: string): boolean => parseAccountName(name).ok;

export const authenticateRequestCommand: Command = {
  kind: 'domain',
  usage: 'authenticate-request <unix|tcp> [--tailscale-login <login>] [--tailscale-name <name>]',
  summary: 'run enabled Streamable HTTP Auth Providers in order for a request',
  run: async (args) => {
    const [listenerArg, ...rest] = args;
    if (listenerArg !== 'unix' && listenerArg !== 'tcp') {
      return err(`usage: ${authenticateRequestCommand.usage}`);
    }
    const listener: Listener = listenerArg;
    const headers: Record<string, string> = {};
    for (let i = 0; i < rest.length; i++) {
      const flag = rest[i];
      const val = rest[++i];
      if (val === undefined) return err(`usage: ${authenticateRequestCommand.usage}`);
      if (flag === '--tailscale-login') headers['tailscale-user-login'] = val;
      else if (flag === '--tailscale-name') headers['tailscale-user-name'] = val;
      else return err(`usage: ${authenticateRequestCommand.usage}`);
    }
    const outcome = await authenticateRequest({ headers, listener }, [async (req) => authenticateTailscale(req)]);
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

export const authorizeAccountCommand: Command = {
  kind: 'domain',
  usage: 'authorize-account <policy-json> <tailscale|oauth> <subject> [--account <name>]',
  summary: 'resolve a Principal Grant and requested (or default) Account and Access Mode',
  run: async (args) => {
    const [policyJson, provider, subject, ...rest] = args;
    if (!policyJson || (provider !== 'tailscale' && provider !== 'oauth') || !subject) {
      return err(`usage: ${authorizeAccountCommand.usage}`);
    }
    let requested: string | undefined;
    if (rest.length > 0) {
      if (rest.length !== 2 || rest[0] !== '--account' || !rest[1]) {
        return err(`usage: ${authorizeAccountCommand.usage}`);
      }
      requested = rest[1];
    }
    const parsed = parseAccessPolicy(policyJson, isAccountName);
    if (!parsed.ok) return ok([`refused (${parsed.error.code}): ${parsed.error.message}`]);
    const grant = grantFor(parsed.value, { provider, subject });
    if (!grant.ok) return ok([`refused (${grant.error.code}): ${grant.error.message}`]);
    const authorized = authorizeAccount(grant.value, requested);
    if (!authorized.ok) return ok([`refused (${authorized.error.code}): ${authorized.error.message}`]);
    return ok([`allowed account=${authorized.value.account} mode=${authorized.value.mode}`]);
  },
};

export const httpAccessStartupCommand: Command = {
  kind: 'domain',
  usage: 'http-access-startup <policy|no-policy> [--no-auth] [--public] [--socket] [--oauth-url <url>]',
  summary: 'evaluate Streamable HTTP open, gated, and --public startup preconditions',
  run: async (args) => {
    const [policyArg, ...rest] = args;
    if (policyArg !== 'policy' && policyArg !== 'no-policy') {
      return err(`usage: ${httpAccessStartupCommand.usage}`);
    }
    let noAuth = false;
    let publicMode = false;
    let listensOnSocket = false;
    const oauthUrls: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i];
      if (arg === '--no-auth') noAuth = true;
      else if (arg === '--public') publicMode = true;
      else if (arg === '--socket') listensOnSocket = true;
      else if (arg === '--oauth-url') {
        const val = rest[++i];
        if (val === undefined) return err(`usage: ${httpAccessStartupCommand.usage}`);
        oauthUrls.push(val);
      } else {
        return err(`usage: ${httpAccessStartupCommand.usage}`);
      }
    }
    const hasAccessPolicy = policyArg === 'policy';
    if (publicMode) {
      const checked = allowPublicStartup({ hasAccessPolicy, noAuth, oauthUrls, listensOnSocket });
      return checked.ok ? ok(['public-gated']) : ok([`refused: ${checked.error}`]);
    }
    const started = httpAccessStartup(hasAccessPolicy, noAuth);
    return started.ok ? ok([started.value]) : ok([`refused: ${started.error}`]);
  },
};
