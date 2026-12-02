import { err, ok, type Result } from '../shared/types.ts';
import {
  DEFAULT_HTTP_HOST,
  DEFAULT_HTTP_PORT,
  type HttpAllowlist,
  type HttpGuardError,
  type HttpRequestMeta,
  MCP_HTTP_ENDPOINT,
  type ServerMode,
} from './nouns.ts';
import { isLoopbackHost, normalizeHost } from './queries.ts';

const PORT_DIGITS_RE = /^\d+$/;

const isWildcardHost = (hostname: string): boolean => {
  const normalized = normalizeHost(hostname);
  return normalized === '0.0.0.0' || normalized === '::';
};

const findHeader = (headers: Readonly<Record<string, string | undefined>>, target: string): string | undefined => {
  const lower = target.toLowerCase();
  let found: string | undefined;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) {
      found = value;
    }
  }
  return found;
};

const normalizeOriginEntry = (raw: string): string | undefined => {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.endsWith('/')) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.pathname !== '/' ||
      parsed.search !== '' ||
      parsed.hash !== ''
    ) {
      return undefined;
    }
    return parsed.origin.toLowerCase();
  } catch {
    return undefined;
  }
};

const hostMatchesAllowedEntry = (rawHost: string, hostName: string, entry: string): boolean => {
  const trimmed = entry.trim().toLowerCase();
  if (trimmed.length === 0) return false;
  if (trimmed === rawHost.toLowerCase()) return true;
  if (!trimmed.includes(':') || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    return hostName === normalizeHost(trimmed);
  }
  return false;
};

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

/**
 * Validates path (`/mcp` only → 404), `Host` & `Origin` headers (DNS-rebinding → 403), and method (`POST` only → 405)
 * for Streamable HTTP requests (D12, D26, I5).
 */
export const validateHttpRequest = (req: HttpRequestMeta, config: HttpAllowlist): Result<void, HttpGuardError> => {
  const pathname = req.path.split('?', 1)[0] ?? req.path;
  if (pathname !== MCP_HTTP_ENDPOINT) {
    return err({ status: 404, message: 'Not Found' });
  }

  const boundLoopback = isLoopbackHost(config.boundHost);
  const boundWildcard = isWildcardHost(config.boundHost);
  const expectedPort = String(config.boundPort);

  const rawHost = findHeader(req.headers, 'host')?.trim();
  if (!rawHost || /[\s@/?#]/.test(rawHost)) {
    return err({ status: 403, message: `Forbidden Host header: "${rawHost ?? ''}"` });
  }

  let parsedHostUrl: URL;
  try {
    parsedHostUrl = new URL(`http://${rawHost}`);
  } catch {
    return err({ status: 403, message: `Forbidden Host header: "${rawHost}"` });
  }

  if (
    parsedHostUrl.username !== '' ||
    parsedHostUrl.password !== '' ||
    parsedHostUrl.pathname !== '/' ||
    parsedHostUrl.search !== '' ||
    parsedHostUrl.hash !== ''
  ) {
    return err({ status: 403, message: `Forbidden Host header: "${rawHost}"` });
  }

  const hostName = normalizeHost(parsedHostUrl.hostname);
  const hostPort = parsedHostUrl.port || '80';

  if (boundLoopback) {
    if (!isLoopbackHost(hostName) || hostPort !== expectedPort) {
      return err({ status: 403, message: `Forbidden Host header: "${rawHost}"` });
    }
  } else if (config.allowedHosts && config.allowedHosts.length > 0) {
    const matched = config.allowedHosts.some((entry) => hostMatchesAllowedEntry(rawHost, hostName, entry));
    if (!matched) {
      return err({ status: 403, message: `Forbidden Host header: "${rawHost}"` });
    }
  } else if (!boundWildcard) {
    if (hostName !== normalizeHost(config.boundHost) || hostPort !== expectedPort) {
      return err({ status: 403, message: `Forbidden Host header: "${rawHost}"` });
    }
  }

  const originHeader = findHeader(req.headers, 'origin');
  if (originHeader !== undefined) {
    const rawOrigin = originHeader.trim();
    const normalizedOrigin = normalizeOriginEntry(rawOrigin);
    if (normalizedOrigin === undefined) {
      return err({ status: 403, message: `Forbidden Origin header: "${rawOrigin}"` });
    }

    const originHost = normalizeHost(new URL(normalizedOrigin).hostname);
    if (boundLoopback) {
      if (!isLoopbackHost(originHost)) {
        return err({ status: 403, message: `Forbidden Origin header: "${rawOrigin}"` });
      }
    } else if (config.allowedOrigins && config.allowedOrigins.length > 0) {
      const allowedSet = new Set(
        config.allowedOrigins.map((entry) => normalizeOriginEntry(entry)).filter((v): v is string => v !== undefined),
      );
      if (!allowedSet.has(normalizedOrigin)) {
        return err({ status: 403, message: `Forbidden Origin header: "${rawOrigin}"` });
      }
    } else if (boundWildcard || originHost !== normalizeHost(config.boundHost)) {
      return err({ status: 403, message: `Forbidden Origin header: "${rawOrigin}"` });
    }
  }

  if (req.method.toUpperCase() !== 'POST') {
    return err({ status: 405, message: 'Method Not Allowed', allow: 'POST' });
  }

  return ok(undefined);
};
