import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CLIENT_RATE_LIMIT,
  type OAuthResourceConfig,
  PRINCIPAL_RATE_LIMIT,
  PUBLIC_MAX_TOKEN_LIFETIME_SECONDS,
} from '../access/nouns.ts';
import type { AuthProvider } from '../access/ports.ts';
import { authenticateTailscale, parseAccessPolicy } from '../access/verbs.ts';
import { type AccountName, DEFAULT_ACCOUNT } from '../auth/nouns.ts';
import { parseAccountName, parseReadOnlyEnv, resolveAccessPolicyPath } from '../auth/verbs.ts';
import { validateApiBaseUrl } from '../cli/verbs.ts';
import { nonLoopbackWarning, parseAllowedList } from '../http/queries.ts';
import { allowPublicStartup, httpAccessStartup } from '../http/verbs.ts';
import { readNodeEnv } from '../integrations/env/node.ts';
import { createNodeFsStore } from '../integrations/fs/store.ts';
import { createGTasksRestClient } from '../integrations/gtasks/client.ts';
import { parseServerArgs } from '../integrations/mcp/args.ts';
import { startStreamableHttpServer } from '../integrations/mcp/http.ts';
import { createGTasksMcpServer } from '../integrations/mcp/server.ts';
import { createGoogleOAuthAdapter } from '../integrations/oauth/client.ts';
import { createAuthRuntime } from '../integrations/oauth/runtime.ts';
import { createGoogleTokeninfoProvider, createIntrospectionProvider } from '../integrations/oauth-resource/opaque.ts';
import {
  createOAuthBearerProvider,
  createOfflineMetadataLoader,
  protectedResourceMetadata,
  wwwAuthenticateHeader,
} from '../integrations/oauth-resource/provider.ts';
import type { McpService } from '../mcp/ports.ts';
import { err, ok, type Result } from '../shared/types.ts';
import { type AccessGate, type AccessGateDeps, createAccessGate } from './http-access.ts';
import { createMcpService, type McpAccounts } from './mcp-service.ts';

export const createLiveMcpService = (
  options: { readonly readOnly?: boolean } = {},
): Result<
  {
    readonly service: McpService;
    readonly readOnly: boolean;
    readonly serviceFor: AccessGateDeps['serviceFor'];
    readonly storedAccounts: AccessGateDeps['storedAccounts'];
  },
  string
> => {
  const baseUrlRes = validateApiBaseUrl(process.env.GTASKS_API_BASE_URL);
  if (!baseUrlRes.ok) return baseUrlRes;

  const envReadOnly = parseReadOnlyEnv(readNodeEnv());
  if (!envReadOnly.ok) return err(envReadOnly.error.message);
  const configuredReadOnly = options.readOnly === true || envReadOnly.value;

  const baseUrl = baseUrlRes.value;
  /** Builds a service acting as one Account, with its own credentials and Access Mode (D30, D43, D46). */
  const serviceForAccount = (
    account: AccountName,
    accounts?: McpAccounts,
    readOnly: boolean = configuredReadOnly,
  ): McpService => {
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
      ...(readOnly ? { accountReadOnly: true } : {}),
      ...(accounts !== undefined ? { accounts } : {}),
      onWarning: (message) => {
        process.stderr.write(`${message}\n`);
      },
      getAccessMode: async (): Promise<Result<'read-only' | 'read-write', string>> => {
        const modeRes = await auth.getAccessMode(readOnly);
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

  /** Builds a Grant-scoped Account service, failing closed if an invalid Account name ever reached this edge (I7). */
  const serviceFor: AccessGateDeps['serviceFor'] = (name, opts) => {
    const parsed = parseAccountName(name);
    if (!parsed.ok) {
      throw new Error(`Invalid granted account name "${name}": ${parsed.error.message}`);
    }
    return serviceForAccount(parsed.value, opts.accounts, opts.readOnly);
  };

  return ok({ service, readOnly: configuredReadOnly, serviceFor, storedAccounts: accounts.list });
};

/** RFC 9728 Protected Resource Metadata path inserted before the resource URL path (D48). */
const oauthMetadataRoute = (config: OAuthResourceConfig): { readonly path: string; readonly url: string } => {
  const resource = new URL(config.resource);
  const suffix = resource.pathname === '/' ? '' : resource.pathname;
  const path = `/.well-known/oauth-protected-resource${suffix}`;
  return { path, url: `${resource.origin}${path}` };
};

/**
 * Loads the optional Streamable HTTP Access Policy and constructs the access gate + metadata routes (D46–D52).
 * Fails fast if `GTASKS_ACCESS_FILE` is explicitly blank or missing (D46), if `--public` preconditions fail (D50),
 * or if the policy is malformed.
 */
const loadAccessGate = async (
  live: {
    readonly readOnly: boolean;
    readonly serviceFor: AccessGateDeps['serviceFor'];
    readonly storedAccounts: AccessGateDeps['storedAccounts'];
  },
  mode: { readonly public: boolean; readonly noAuth: boolean; readonly socket: boolean },
): Promise<
  Result<
    | {
        readonly gate: AccessGate;
        readonly resourceMetadata?: { readonly path: string; readonly body: unknown };
        readonly authorizationServerMetadata?: {
          readonly paths: readonly string[];
          readonly body: () => Promise<Result<unknown, string>>;
        };
      }
    | undefined,
    string
  >
> => {
  const fs = createNodeFsStore();
  const lookup = resolveAccessPolicyPath(readNodeEnv());
  if (!lookup.ok) return err(lookup.error.message);

  const raw = await fs.readFile(lookup.value.path);
  if (!raw.ok) return err(raw.error);
  if (raw.value === undefined && lookup.value.explicit) {
    return err(`Access policy file not found at ${lookup.value.path} (from GTASKS_ACCESS_FILE)`);
  }

  const policy =
    raw.value === undefined ? undefined : parseAccessPolicy(raw.value, (name) => parseAccountName(name).ok);
  if (policy !== undefined && !policy.ok) return err(`${lookup.value.path}: ${policy.error.message}`);

  if (mode.public) {
    const allowed = allowPublicStartup({
      hasAccessPolicy: policy !== undefined,
      noAuth: mode.noAuth,
      oauthUrls: (policy?.value.oauth ?? []).flatMap((c) => [
        c.issuer,
        c.resource,
        ...(c.jwksUri !== undefined ? [c.jwksUri] : []),
        ...(c.introspectionEndpoint !== undefined ? [c.introspectionEndpoint] : []),
      ]),
      listensOnSocket: mode.socket,
    });
    if (!allowed.ok) return err(allowed.error);
  }

  if (policy === undefined) return ok(undefined);

  const providers: AuthProvider[] = [];
  if (policy.value.tailscale && !mode.public) {
    providers.push(async (request) => authenticateTailscale(request));
  }

  const issuers: readonly OAuthResourceConfig[] = mode.public
    ? policy.value.oauth.map((c) => ({
        ...c,
        requireHttps: true,
        maxLifetimeSeconds: Math.min(
          c.maxLifetimeSeconds ?? PUBLIC_MAX_TOKEN_LIFETIME_SECONDS,
          PUBLIC_MAX_TOKEN_LIFETIME_SECONDS,
        ),
      }))
    : policy.value.oauth;

  const [firstIssuer, ...otherIssuers] = issuers;
  const metadata = firstIssuer !== undefined ? oauthMetadataRoute(firstIssuer) : undefined;
  const now = (): Date => new Date();

  // JWT issuers first (each claims only tokens naming its `iss`), then Google `ya29.`, then RFC 7662 introspection (D48).
  for (const config of issuers.filter((c) => (c.tokenCheck ?? 'jwt') === 'jwt')) {
    providers.push(createOAuthBearerProvider({ config, now }));
  }
  for (const config of issuers.filter((c) => c.tokenCheck === 'google-tokeninfo')) {
    providers.push(createGoogleTokeninfoProvider({ config, now }));
  }
  for (const config of issuers.filter((c) => c.tokenCheck === 'introspection')) {
    let clientSecret: string | undefined;
    if (config.introspectionClientSecretFile !== undefined) {
      const secret = await fs.readFile(config.introspectionClientSecretFile);
      if (!secret.ok || secret.value === undefined || secret.value.trim().length === 0) {
        return err(`${lookup.value.path}: cannot read introspectionClientSecretFile for ${config.issuer}`);
      }
      clientSecret = secret.value.trim();
    }
    providers.push(
      createIntrospectionProvider({ config, now, ...(clientSecret !== undefined ? { clientSecret } : {}) }),
    );
  }

  if (providers.length === 0) {
    return err(`${lookup.value.path}: no Auth Provider is enabled`);
  }

  const gate = createAccessGate({
    policy: policy.value,
    providers,
    ...(metadata !== undefined ? { wwwAuthenticate: wwwAuthenticateHeader(metadata.url) } : {}),
    serviceFor: live.serviceFor,
    storedAccounts: live.storedAccounts,
    serverReadOnly: live.readOnly,
    audit: (line) => process.stderr.write(`${line}\n`),
    now,
    limits: { client: CLIENT_RATE_LIMIT, principal: PRINCIPAL_RATE_LIMIT },
  });

  const offline = issuers.find((c) => c.offlineAccess === true);
  return ok({
    gate,
    ...(metadata !== undefined && firstIssuer !== undefined
      ? { resourceMetadata: { path: metadata.path, body: protectedResourceMetadata([firstIssuer, ...otherIssuers]) } }
      : {}),
    ...(offline !== undefined
      ? {
          authorizationServerMetadata: {
            paths: ['/.well-known/oauth-authorization-server'],
            body: createOfflineMetadataLoader({ config: offline, now }),
          },
        }
      : {}),
  });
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
      if (mode.socket === undefined) {
        const warning = nonLoopbackWarning(mode.host);
        if (warning !== undefined) {
          process.stderr.write(`Warning: ${warning}\n`);
        }
      }
      const allowedHosts = parseAllowedList(process.env.GTASKS_ALLOWED_HOSTS);
      const allowedOrigins = parseAllowedList(process.env.GTASKS_ALLOWED_ORIGINS);
      const loaded = await loadAccessGate(live.value, {
        public: mode.public === true,
        noAuth: mode.noAuth === true,
        socket: mode.socket !== undefined,
      });
      if (!loaded.ok) {
        process.stderr.write(`${loaded.error}\n`);
        process.exit(1);
      }
      const startup = httpAccessStartup(loaded.value !== undefined, mode.noAuth === true);
      if (!startup.ok) {
        process.stderr.write(`${startup.error}\n`);
        process.exit(1);
      }
      const running = await startStreamableHttpServer({
        service: live.value.service,
        host: mode.host,
        port: mode.port,
        ...(mode.socket !== undefined ? { socketPath: mode.socket } : {}),
        ...(mode.public === true ? { requireContentLength: true } : {}),
        ...(loaded.value !== undefined
          ? { authorize: loaded.value.gate.authorize, checkClientLimit: loaded.value.gate.checkClientLimit }
          : {}),
        ...(loaded.value?.resourceMetadata !== undefined ? { resourceMetadata: loaded.value.resourceMetadata } : {}),
        ...(loaded.value?.authorizationServerMetadata !== undefined
          ? { authorizationServerMetadata: loaded.value.authorizationServerMetadata }
          : {}),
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
