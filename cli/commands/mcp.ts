import { createMcpService } from '../../src/app/mcp-service.ts';
import { listMcpTools } from '../../src/mcp/queries.ts';
import { err, ok } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

export const mcpListToolsCommand: Command = {
  kind: 'domain',
  usage: 'mcp-list-tools',
  summary: 'list all 13 MCP tools with MCP 2025-11-25 annotations',
  run: async (args) => {
    if (args.length > 0) return err(`usage: ${mcpListToolsCommand.usage}`);
    return ok(
      listMcpTools().map(
        (t) =>
          `${t.name} [ro=${t.annotations.readOnlyHint} dest=${t.annotations.destructiveHint} idem=${t.annotations.idempotentHint} open=${t.annotations.openWorldHint}]`,
      ),
    );
  },
};

export const mcpCallToolCommand: Command = {
  kind: 'domain',
  usage: 'mcp-call-tool <name> [jsonArgs]',
  summary: 'invoke an MCP tool against the world mock',
  run: async (args, world) => {
    const [toolName, ...rest] = args;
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

    const service = createMcpService({ gtasks: world.gtasks });
    const result = await service.callTool(toolName, parsedArgs);
    return ok([result.isError ? '[isError]' : '[ok]', ...result.text.split('\n')]);
  },
};

export const mcpListResourcesCommand: Command = {
  kind: 'domain',
  usage: 'mcp-list-resources [--cursor <c>] [--page-size <n>]',
  summary: 'paginate MCP Task Resources with opaque composite cursor',
  run: async (args, world) => {
    let cursor: string | undefined;
    let pageSize: number | undefined;

    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--cursor') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${mcpListResourcesCommand.usage}`);
        cursor = val;
      } else if (arg === '--page-size') {
        const val = args[++i];
        if (val === undefined) return err(`usage: ${mcpListResourcesCommand.usage}`);
        pageSize = Number(val);
      } else {
        return err(`usage: ${mcpListResourcesCommand.usage}`);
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

export const mcpReadResourceCommand: Command = {
  kind: 'domain',
  usage: 'mcp-read-resource <uri>',
  summary: 'read one MCP Task Resource in O(1)',
  run: async (args, world) => {
    const [uri] = args;
    if (!uri || args.length !== 1) return err(`usage: ${mcpReadResourceCommand.usage}`);

    const service = createMcpService({ gtasks: world.gtasks });
    const content = await service.readTaskResource(uri);
    if (!content.ok) return err(content.error.message);
    return ok([`uri: ${content.value.uri}`, ...content.value.text.split('\n')]);
  },
};
