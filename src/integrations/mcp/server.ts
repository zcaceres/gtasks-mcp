import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  McpError as SdkMcpError,
} from '@modelcontextprotocol/sdk/types.js';
import type { McpError } from '../../mcp/nouns.ts';
import type { McpService } from '../../mcp/ports.ts';
import { mcpToolCatalog, taskResourceTemplate } from '../../mcp/queries.ts';
import { APP_VERSION } from '../../shared/version.ts';

export const MCP_SERVER_INFO = {
  name: 'gtasks-mcp',
  version: APP_VERSION,
} as const;

const toSdkMcpError = (error: McpError): SdkMcpError => {
  switch (error.code) {
    case 'invalid_request':
    case 'unknown_tool':
      return new SdkMcpError(ErrorCode.InvalidParams, error.message);
    case 'not_found':
    case 'unauthorized':
    case 'upstream_error':
      return new SdkMcpError(ErrorCode.InternalError, error.message);
    default:
      return error.code satisfies never;
  }
};

export type CreateGTasksMcpServerOptions = {
  readonly readOnly?: boolean;
};

/**
 * Creates a reusable MCP 2025-11-25 Server backed by an McpService.
 * Used by both `stdio` (`src/index.ts`) and Streamable HTTP (`streamable-http` journey).
 */
export const createGTasksMcpServer = (service: McpService, options: CreateGTasksMcpServerOptions = {}): Server => {
  const server = new Server(MCP_SERVER_INFO, {
    capabilities: {
      tools: {},
      resources: {},
    },
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const tools = mcpToolCatalog({ readOnly: options.readOnly === true }).map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: {
        type: tool.inputSchema.type,
        properties: { ...tool.inputSchema.properties },
        ...(tool.inputSchema.required !== undefined ? { required: [...tool.inputSchema.required] } : {}),
        additionalProperties: tool.inputSchema.additionalProperties,
      },
      outputSchema: tool.outputSchema,
      annotations: { ...tool.annotations },
    }));
    return { tools };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const result = await service.callTool(request.params.name, request.params.arguments);
    if (result.isError) {
      return { content: [{ type: 'text' as const, text: result.text }], isError: true };
    }
    return {
      content: [{ type: 'text' as const, text: result.text }],
      structuredContent: { ...result.structured },
      isError: false,
    };
  });

  server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => {
    return {
      resourceTemplates: [{ ...taskResourceTemplate() }],
    };
  });

  server.setRequestHandler(ListResourcesRequestSchema, async (request) => {
    const cursor = request.params?.cursor;
    const page = await service.listTaskResources(cursor);
    if (!page.ok) {
      throw toSdkMcpError(page.error);
    }
    return {
      resources: page.value.resources.map((item) => ({ ...item })),
      ...(page.value.nextCursor !== undefined ? { nextCursor: page.value.nextCursor } : {}),
    };
  });

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const content = await service.readTaskResource(request.params.uri);
    if (!content.ok) {
      throw toSdkMcpError(content.error);
    }
    return {
      contents: [{ ...content.value }],
    };
  });

  return server;
};
