import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { type AccountName, DEFAULT_ACCOUNT } from '../auth/nouns.ts';
import { parseAccountName, parseReadOnlyEnv } from '../auth/verbs.ts';
import { validateApiBaseUrl } from '../cli/verbs.ts';
import { nonLoopbackWarning, parseAllowedList } from '../http/queries.ts';
import { readNodeEnv } from '../integrations/env/node.ts';
import { createNodeFsStore } from '../integrations/fs/store.ts';
import { createGTasksRestClient } from '../integrations/gtasks/client.ts';
import { parseServerArgs } from '../integrations/mcp/args.ts';
import { startStreamableHttpServer } from '../integrations/mcp/http.ts';
import { createGTasksMcpServer } from '../integrations/mcp/server.ts';
import { createGoogleOAuthAdapter } from '../integrations/oauth/client.ts';
import { createAuthRuntime } from '../integrations/oauth/runtime.ts';
import type { McpService } from '../mcp/ports.ts';
import { err, ok, type Result } from '../shared/types.ts';
import { createMcpService, type McpAccounts } from './mcp-service.ts';

export const createLiveMcpService = (
  options: { readonly readOnly?: boolean } = {},
): Result<{ readonly service: McpService; readonly readOnly: boolean }, string> => {
  const baseUrlRes = validateApiBaseUrl(process.env.GTASKS_API_BASE_URL);
  if (!baseUrlRes.ok) return baseUrlRes;

  const envReadOnly = parseReadOnlyEnv(readNodeEnv());
  if (!envReadOnly.ok) return err(envReadOnly.error.message);
  const configuredReadOnly = options.readOnly === true || envReadOnly.value;

  const baseUrl = baseUrlRes.value;
  /** A service acting as one Account, with its own credentials and Access Mode (D30, D43). */
  const serviceForAccount = (account: AccountName, accounts?: McpAccounts): McpService => {
    const auth = createAuthRuntime({
      readEnv: readNodeEnv,
      fs: createNodeFsStore(),
      oauth: createGoogleOAuthAdapter(),
      account,
    });
    const gtasks = createGTasksRestClient({
      ...(baseUrl !== undefined ? { baseUrl } : {}),
      getAccessToken: async (): Promise<Result<string, string>> => {
        const session = await auth.loadActiveSession();
        if (!session.ok) {
          return err(session.error.message);
        }
        return ok(session.value.accessToken);
      },
    });
    return createMcpService({
      gtasks,
      account,
      ...(configuredReadOnly ? { readOnly: true } : {}),
      ...(accounts !== undefined ? { accounts } : {}),
      onWarning: (message) => {
        process.stderr.write(`${message}\n`);
      },
      getAccessMode: async (): Promise<Result<'read-only' | 'read-write', string>> => {
        const modeRes = await auth.getAccessMode(configuredReadOnly);
        if (!modeRes.ok) return err(modeRes.error.message);
        return ok(modeRes.value);
      },
    });
  };

  const accountLister = createAuthRuntime({
    readEnv: readNodeEnv,
    fs: createNodeFsStore(),
    oauth: createGoogleOAuthAdapter(),
  });
  const others = new Map<AccountName, McpService>();
  const accounts: McpAccounts = {
    list: async () => {
      const listed = await accountLister.listAccounts();
      return listed.ok ? ok(listed.value) : err(listed.error.message);
    },
    serviceFor: async (name) => {
      const account = parseAccountName(name);
      if (!account.ok) return err(account.error.message);
      const listed = await accountLister.listAccounts();
      if (!listed.ok) return err(listed.error.message);
      if (!listed.value.includes(account.value)) {
        return err(
          `Account "${account.value}" not found. Available: ${listed.value.join(', ') || 'none'}. Run \`gtasks auth login --account ${account.value}\` to add it.`,
        );
      }
      const cached = others.get(account.value) ?? serviceForAccount(account.value);
      others.set(account.value, cached);
      return ok(cached);
    },
  };

  const service = serviceForAccount(DEFAULT_ACCOUNT, accounts);

  return ok({ service, readOnly: configuredReadOnly });
};

export const startStdioServer = async (options: { readonly readOnly?: boolean } = {}): Promise<void> => {
  const live = createLiveMcpService(options);
  if (!live.ok) {
    process.stderr.write(`${live.error}\n`);
    process.exit(1);
  }
  const server = createGTasksMcpServer(live.value.service, {
    ...(live.value.readOnly ? { readOnly: true } : {}),
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
};

export const runServerMain = async (argv: readonly string[]): Promise<void> => {
  const parsed = parseServerArgs(argv);
  if (!parsed.ok) {
    process.stderr.write(`${parsed.error}\n`);
    process.exit(1);
  }

  const mode = parsed.value;
  switch (mode.kind) {
    case 'stdio':
      await startStdioServer({ ...(mode.readOnly === true ? { readOnly: true } : {}) });
      return;
    case 'http': {
      const live = createLiveMcpService({ ...(mode.readOnly === true ? { readOnly: true } : {}) });
      if (!live.ok) {
        process.stderr.write(`${live.error}\n`);
        process.exit(1);
      }
      const warning = nonLoopbackWarning(mode.host);
      if (warning !== undefined) {
        process.stderr.write(`Warning: ${warning}\n`);
      }
      const allowedHosts = parseAllowedList(process.env.GTASKS_ALLOWED_HOSTS);
      const allowedOrigins = parseAllowedList(process.env.GTASKS_ALLOWED_ORIGINS);
      const running = await startStreamableHttpServer({
        service: live.value.service,
        host: mode.host,
        port: mode.port,
        ...(live.value.readOnly ? { readOnly: true } : {}),
        ...(allowedHosts.length > 0 ? { allowedHosts } : {}),
        ...(allowedOrigins.length > 0 ? { allowedOrigins } : {}),
      });
      process.stderr.write(`gtasks-mcp Streamable HTTP listening on ${running.url}\n`);
      const shutdown = (): void => {
        void running.close().finally(() => process.exit(0));
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
      return;
    }
    default:
      return mode satisfies never;
  }
};
