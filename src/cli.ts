#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCliCommand, splitAccountFlag } from './app/cli-runner.ts';
import { runServerMain } from './app/mcp-server.ts';
import { validateApiBaseUrl } from './cli/verbs.ts';
import { readNodeEnv } from './integrations/env/node.ts';
import { createNodeFsStore } from './integrations/fs/store.ts';
import { createGTasksRestClient } from './integrations/gtasks/client.ts';
import { createGoogleOAuthAdapter } from './integrations/oauth/client.ts';
import { createAuthRuntime } from './integrations/oauth/runtime.ts';
import { redactSecrets } from './shared/redact.ts';
import { err, ok, type Result } from './shared/types.ts';

export const runCliMain = async (argv: readonly string[]): Promise<number> => {
  if (argv[0] === 'mcp' && argv[1] !== '--help' && argv[1] !== '-h') {
    await runServerMain(argv.slice(1));
    return 0;
  }

  const baseUrlRes = validateApiBaseUrl(process.env.GTASKS_API_BASE_URL);
  if (!baseUrlRes.ok) {
    process.stderr.write(`${baseUrlRes.error}\n`);
    return 1;
  }

  const split = splitAccountFlag(argv);
  if (!split.ok) {
    process.stderr.write(`${split.error}\n`);
    return 1;
  }
  const commandArgv = split.value.argv;

  const auth = createAuthRuntime({
    readEnv: readNodeEnv,
    fs: createNodeFsStore(),
    oauth: createGoogleOAuthAdapter(),
    ...(split.value.account !== undefined ? { account: split.value.account } : {}),
  });

  const gtasks = createGTasksRestClient({
    ...(baseUrlRes.value !== undefined ? { baseUrl: baseUrlRes.value } : {}),
    getAccessToken: async (): Promise<Result<string, string>> => {
      const session = await auth.loadActiveSession();
      if (!session.ok) {
        return err(session.error.message);
      }
      return ok(session.value.accessToken);
    },
  });

  const result = await runCliCommand(commandArgv, {
    auth,
    gtasks,
    ...(split.value.account !== undefined ? { account: split.value.account } : {}),
    onAuthUrl: (authUrl: string) => {
      process.stderr.write(`Open this URL in your browser to authorize Google Tasks:\n${authUrl}\n`);
    },
  });

  if (result.stdout.length > 0) {
    process.stdout.write(`${result.stdout}\n`);
  }
  if (result.stderr.length > 0) {
    process.stderr.write(`${result.stderr}\n`);
  }
  return result.exitCode;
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
  runCliMain(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`gtasks fatal error: ${redactSecrets(message)}\n`);
      process.exitCode = 1;
    });
}
