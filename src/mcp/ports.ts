import type { Result } from '../shared/types.ts';
import type { McpError, McpToolResult, TaskResourceContent, TaskResourcePage } from './nouns.ts';

/** The time, from the caller's clock (D45). */
export type Now = () => Date;

export type McpCallToolPort = (name: string, rawArgs: unknown) => Promise<McpToolResult>;

export type ListTaskResourcesPort = (cursor?: string, pageSize?: number) => Promise<Result<TaskResourcePage, McpError>>;

export type ReadTaskResourcePort = (uri: string) => Promise<Result<TaskResourceContent, McpError>>;

export type McpService = {
  readonly callTool: McpCallToolPort;
  readonly listTaskResources: ListTaskResourcesPort;
  readonly readTaskResource: ReadTaskResourcePort;
};
