#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createMcpService } from './app/mcp-service.ts';
import { readNodeEnv } from './integrations/env/node.ts';
import { createNodeFsStore } from './integrations/fs/store.ts';
import { createGTasksRestClient } from './integrations/gtasks/client.ts';
import { createGTasksMcpServer } from './integrations/mcp/server.ts';
import { createGoogleOAuthAdapter } from './integrations/oauth/client.ts';
import { createAuthRuntime } from './integrations/oauth/runtime.ts';
import type { McpService } from './mcp/ports.ts';
import { redactSecrets } from './shared/redact.ts';
import { err, ok, type Result } from './shared/types.ts';

export const createLiveMcpService = (): McpService => {
  const auth = createAuthRuntime({
    readEnv: readNodeEnv,
    fs: createNodeFsStore(),
    oauth: createGoogleOAuthAdapter(),
  });

  const gtasks = createGTasksRestClient({
    getAccessToken: async (): Promise<Result<string, string>> => {
      const session = await auth.loadActiveSession();
      if (!session.ok) {
        return err(session.error.message);
      }
      return ok(session.value.accessToken);
    },
  });

  return createMcpService({ gtasks });
};

export const startStdioServer = async (): Promise<void> => {
  const service = createLiveMcpService();
  const server = createGTasksMcpServer(service);
  const transport = new StdioServerTransport();
  await server.connect(transport);
};

const isDirectExecution = (): boolean => {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(entry) === resolve(fileURLToPath(import.meta.url));
  }
};

if (isDirectExecution()) {
  startStdioServer().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`gtasks-mcp fatal error: ${redactSecrets(message)}\n`);
    process.exit(1);
  });
}
