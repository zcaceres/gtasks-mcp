import { beforeEachGoogleCall, createMcpService, type McpAccounts } from '../../src/app/mcp-service.ts';
import { AccountName } from '../../src/auth/nouns.ts';
import { createAuthRuntime } from '../../src/integrations/oauth/runtime.ts';
import { mcpToolCatalog } from '../../src/mcp/queries.ts';
import { err, ok } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

export const mcpToolCatalogCommand: Command = {
  kind: 'domain',
  usage: 'mcp-tool-catalog [--read-only]',
  summary: 'inspect derived MCP Tool Catalog with MCP 2025-11-25 annotations (7 tools with --read-only, 19 otherwise)',
  run: async (args) => {
    const readOnly = args.includes('--read-only');
    if (args.some((arg) => arg !== '--read-only')) return err(`usage: ${mcpToolCatalogCommand.usage}`);
    return ok(
      mcpToolCatalog({ readOnly }).map(
        (t) =>
          `${t.name} [ro=${t.annotations.readOnlyHint} dest=${t.annotations.destructiveHint} idem=${t.annotations.idempotentHint} open=${t.annotations.openWorldHint}]`,
      ),
    );
  },
};

export const mcpCallToolCommand: Command = {
  kind: 'domain',
  usage: 'mcp-call-tool [--read-only] <name> [jsonArgs]',
  summary: 'invoke an MCP tool against the world mock',
  run: async (args, world) => {
    const flagReadOnly = args[0] === '--read-only';
    const remaining = flagReadOnly ? args.slice(1) : args;
    const [toolName, ...rest] = remaining;
    if (!toolName) return err(`usage: ${mcpCallToolCommand.usage}`);
    let parsedArgs: unknown = {};
    if (rest.length > 0) {
      const rawJson = rest.join(' ');
      try {
        parsedArgs = JSON.parse(rawJson);
      } catch {
        return err(`Invalid JSON arguments: ${rawJson}`);
      }
    }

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
    const getAccessMode = async () => {
      const mode = await auth.getAccessMode(flagReadOnly);
      return mode.ok ? ok(mode.value) : err(mode.error.message);
    };
    const accounts: McpAccounts = {
      list: async () => ok(['default', ...[...world.gtasksAccounts.keys()].sort()]),
      serviceFor: async (name) => {
        const other = world.gtasksAccounts.get(name);
        if (other === undefined) {
          return err(
            `Account "${name}" not found. Available: ${['default', ...world.gtasksAccounts.keys()].join(', ')}. Run \`gtasks auth login --account ${name}\` to add it.`,
          );
        }
        return ok(
          createMcpService({
            gtasks: other,
            account: AccountName(name),
            now: world.clock.now,
            ...(flagReadOnly ? { readOnly: true } : {}),
            getAccessMode,
          }),
        );
      },
    };
    // Google's latency, played on the world clock: each call moves it on before answering (D44).
    const gtasks = beforeEachGoogleCall(world.gtasks, () => {
      world.clock.advance({ ms: world.gtasksLatency.ms });
      return undefined;
    });
    const service = createMcpService({
      gtasks,
      now: world.clock.now,
      ...(flagReadOnly ? { readOnly: true } : {}),
      getAccessMode,
      accounts,
    });
    const result = await service.callTool(toolName, parsedArgs);
    return ok([result.isError ? '[isError]' : '[ok]', ...result.text.split('\n')]);
  },
};

export const listTaskResourcesCommand: Command = {
  kind: 'domain',
  usage: 'list-task-resources [--cursor <c>] [--page-size <n>]',
  summary: 'paginate MCP Task Resources with opaque composite cursor',
  run: async (args, world) => {
    let cursor: string | undefined;
    let pageSize: number | undefined;

    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--cursor') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${listTaskResourcesCommand.usage}`);
        cursor = val;
      } else if (arg === '--page-size') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${listTaskResourcesCommand.usage}`);
        pageSize = Number(val);
      } else {
        return err(`usage: ${listTaskResourcesCommand.usage}`);
      }
    }

    const service = createMcpService({ gtasks: world.gtasks });
    const page = await service.listTaskResources(cursor, pageSize);
    if (!page.ok) return err(page.error.message);

    const lines = page.value.resources.map((r) => `${r.uri} | ${r.name}`);
    if (page.value.nextCursor !== undefined) {
      lines.push(`nextCursor: ${page.value.nextCursor}`);
    }
    return ok(lines.length > 0 ? lines : ['No task resources found.']);
  },
};

export const readTaskResourceCommand: Command = {
  kind: 'domain',
  usage: 'read-task-resource <uri>',
  summary: 'read one MCP Task Resource in O(1)',
  run: async (args, world) => {
    const [uri] = args;
    if (!uri || args.length !== 1) return err(`usage: ${readTaskResourceCommand.usage}`);

    const service = createMcpService({ gtasks: world.gtasks });
    const content = await service.readTaskResource(uri);
    if (!content.ok) return err(content.error.message);
    return ok([`uri: ${content.value.uri}`, ...content.value.text.split('\n')]);
  },
};
