import { DEFAULT_HTTP_HOST, DEFAULT_HTTP_PORT } from '../../src/http/nouns.ts';
import { parseAllowedList } from '../../src/http/queries.ts';
import { validateHttpRequest } from '../../src/http/verbs.ts';
import { err, ok } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

export const validateHttpRequestCommand: Command = {
  kind: 'domain',
  usage:
    'validate-http-request <method> <path> [--bound-host <h>] [--bound-port <p>] [--host <h>] [--origin <o>] [--allowed-hosts <csv>] [--allowed-origins <csv>]',
  summary: 'evaluate Streamable HTTP path, Host/Origin DNS-rebinding, and method guards',
  run: async (args) => {
    const [method, path, ...rest] = args;
    if (!method || !path) return err(`usage: ${validateHttpRequestCommand.usage}`);

    let boundHost = DEFAULT_HTTP_HOST;
    let boundPort = DEFAULT_HTTP_PORT;
    let hostHeader: string | undefined;
    let originHeader: string | undefined;
    let allowedHostsRaw: string | undefined;
    let allowedOriginsRaw: string | undefined;

    for (let i = 0; i < rest.length; i++) {
      const flag = rest[i];
      const val = rest[++i];
      if (val === undefined) return err(`usage: ${validateHttpRequestCommand.usage}`);
      if (flag === '--bound-host') {
        boundHost = val;
      } else if (flag === '--bound-port') {
        boundPort = Number.parseInt(val, 10);
      } else if (flag === '--host') {
        hostHeader = val;
      } else if (flag === '--origin') {
        originHeader = val;
      } else if (flag === '--allowed-hosts') {
        allowedHostsRaw = val;
      } else if (flag === '--allowed-origins') {
        allowedOriginsRaw = val;
      } else {
        return err(`usage: ${validateHttpRequestCommand.usage}`);
      }
    }

    const headers: Record<string, string | undefined> = {};
    if (hostHeader !== undefined) headers.host = hostHeader;
    if (originHeader !== undefined) headers.origin = originHeader;

    const allowedHosts = parseAllowedList(allowedHostsRaw);
    const allowedOrigins = parseAllowedList(allowedOriginsRaw);
    const decision = validateHttpRequest(
      { method, path, headers },
      {
        boundHost,
        boundPort,
        ...(allowedHosts.length > 0 ? { allowedHosts } : {}),
        ...(allowedOrigins.length > 0 ? { allowedOrigins } : {}),
      },
    );

    if (decision.ok) return ok(['allow']);
    const e = decision.error;
    switch (e.status) {
      case 405:
        return ok([`${e.status} ${e.message} (Allow: ${e.allow})`]);
      case 403:
      case 404:
        return ok([`${e.status} ${e.message}`]);
      default:
        return e satisfies never;
    }
  },
};
