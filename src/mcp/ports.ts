import type { Result } from '../shared/types.ts';
import type { McpError, McpResourceContent, McpResourcePage, McpToolResult } from './nouns.ts';

export type McpCallToolPort = (name: string, rawArgs: unknown) => Promise<McpToolResult>;

export type McpListResourcesPort = (cursor?: string, pageSize?: number) => Promise<Result<McpResourcePage, McpError>>;

export type McpReadResourcePort = (uri: string) => Promise<Result<McpResourceContent, McpError>>;

export type McpService = {
  readonly callTool: McpCallToolPort;
  readonly listTaskResources: McpListResourcesPort;
  readonly readTaskResource: McpReadResourcePort;
};
