import { err, ok, type Result } from '../shared/types.ts';
import { parseAuthArgs, parseListsArgs, parseTasksArgs } from './_parse.ts';
import type { CliCommand } from './nouns.ts';

/** Parses `gtasks` CLI arguments into a typed CliCommand (D8, D13, D29). */
export const parseCliArgs = (argv: readonly string[]): Result<CliCommand, string> => {
  if (argv.length === 0) return ok({ kind: 'help' });
  const first = argv[0];
  if (first === '--help' || first === '-h' || first === 'help') return ok({ kind: 'help' });
  if (first === '--version' || first === '-v') return ok({ kind: 'version' });

  const sub = argv[1];
  const rest = argv.slice(2);

  if (first === 'mcp' && (sub === '--help' || sub === '-h')) return ok({ kind: 'help' });
  if (first === 'auth') return parseAuthArgs(sub, rest);
  if (first === 'lists') return parseListsArgs(sub, rest);
  if (first === 'tasks') return parseTasksArgs(sub, rest);

  return err(`Unknown command: ${first ?? ''}`);
};

/** Validates optional GTASKS_API_BASE_URL allowing https:// or loopback http:// only (D28, I6). */
export const validateApiBaseUrl = (raw: string | undefined): Result<string | undefined, string> => {
  if (raw === undefined || raw.trim().length === 0) {
    return ok(undefined);
  }
  const trimmed = raw.trim();
  const invalid = (): Result<string | undefined, string> =>
    err(`Invalid GTASKS_API_BASE_URL "${raw}": must be https:// or loopback http://127.0.0.1`);

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return invalid();
  }

  if (parsed.protocol === 'https:') {
    return ok(trimmed.replace(/\/+$/, ''));
  }
  if (parsed.protocol === 'http:') {
    const host = parsed.hostname.toLowerCase();
    if (host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1') {
      return ok(trimmed.replace(/\/+$/, ''));
    }
  }
  return invalid();
};
