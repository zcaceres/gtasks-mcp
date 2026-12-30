#!/usr/bin/env node
import { createLiveMcpService, runServerMain, startStdioServer } from './app/mcp-server.ts';
import { isDirectExecution } from './integrations/entrypoint.ts';
import { redactSecrets } from './shared/redact.ts';

export { createLiveMcpService, runServerMain, startStdioServer };

if (isDirectExecution(import.meta.url)) {
  runServerMain(process.argv.slice(2)).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`gtasks-mcp fatal error: ${redactSecrets(message)}\n`);
    process.exit(1);
  });
}
