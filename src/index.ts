#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLiveMcpService, runServerMain, startStdioServer } from './app/mcp-server.ts';
import { redactSecrets } from './shared/redact.ts';

export { createLiveMcpService, runServerMain, startStdioServer };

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
  runServerMain(process.argv.slice(2)).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`gtasks-mcp fatal error: ${redactSecrets(message)}\n`);
    process.exit(1);
  });
}
