import { DEFAULT_HTTP_HOST, DEFAULT_HTTP_PORT } from '../../http/nouns.ts';
import { err, ok, type Result } from '../../shared/types.ts';

export type ServerMode =
  | { readonly kind: 'stdio'; readonly readOnly?: boolean }
  | { readonly kind: 'http'; readonly host: string; readonly port: number; readonly readOnly?: boolean };

const PORT_DIGITS_RE = /^\d+$/;

/** Parses `gtasks-mcp` startup flags (`stdio` by default, or `--http [--host <addr>] [--port <n>] [--read-only]`) (D12, D26, D30). */
export const parseServerArgs = (argv: readonly string[]): Result<ServerMode, string> => {
  let httpMode = false;
  let readOnly = false;
  let host: string | undefined;
  let port: number | undefined;

  const parseHostValue = (value: string | undefined): Result<string, string> => {
    if (value === undefined || value.startsWith('--') || value.trim().length === 0) {
      return err('--host requires a value');
    }
    const trimmed = value.trim();
    const unbracketed = trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1).trim() : trimmed;
    if (unbracketed.length === 0) {
      return err('--host requires a value');
    }
    return ok(unbracketed);
  };

  const parsePortValue = (value: string | undefined): Result<number, string> => {
    const parsed = value !== undefined && PORT_DIGITS_RE.test(value) ? Number.parseInt(value, 10) : Number.NaN;
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 65535) {
      return err(`Invalid --port "${value ?? ''}": must be an integer between 1 and 65535`);
    }
    return ok(parsed);
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;

    if (arg === '--http') {
      httpMode = true;
    } else if (arg === '--read-only') {
      readOnly = true;
    } else if (arg === '--host') {
      const parsed = parseHostValue(argv[i + 1]);
      if (!parsed.ok) return parsed;
      host = parsed.value;
      i++;
    } else if (arg.startsWith('--host=')) {
      const parsed = parseHostValue(arg.slice('--host='.length));
      if (!parsed.ok) return parsed;
      host = parsed.value;
    } else if (arg === '--port') {
      const parsed = parsePortValue(argv[i + 1]);
      if (!parsed.ok) return parsed;
      port = parsed.value;
      i++;
    } else if (arg.startsWith('--port=')) {
      const parsed = parsePortValue(arg.slice('--port='.length));
      if (!parsed.ok) return parsed;
      port = parsed.value;
    } else {
      return err(`Unknown flag: ${arg}`);
    }
  }

  if (!httpMode) {
    if (host !== undefined) return err('--host requires --http');
    if (port !== undefined) return err('--port requires --http');
    return ok({
      kind: 'stdio',
      ...(readOnly ? { readOnly: true } : {}),
    });
  }

  return ok({
    kind: 'http',
    host: host ?? DEFAULT_HTTP_HOST,
    port: port ?? DEFAULT_HTTP_PORT,
    ...(readOnly ? { readOnly: true } : {}),
  });
};
