import { err, ok, type Result } from '../shared/types.ts';
import {
  type HttpAllowlist,
  type HttpGuardError,
  type HttpRequestMeta,
  type HttpSizeError,
  MAX_REQUEST_BYTES,
  MCP_HTTP_ENDPOINT,
  type PublicStartupFacts,
} from './nouns.ts';
import { isLoopbackHost, normalizeHost } from './queries.ts';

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

/**
 * Validates path (`/mcp` or enabled `/.well-known/*` metadata routes → 404 otherwise), `Host`/`X-Forwarded-Host` &
 * `Origin` headers (DNS-rebinding → 403), and method (`POST` on `/mcp`, `GET` on metadata → 405) (D12, D26, D47–D49, I5).
 */
export const validateHttpRequest = (req: HttpRequestMeta, config: HttpAllowlist): Result<void, HttpGuardError> => {
  const pathname = req.path.split('?', 1)[0] ?? req.path;
  const isMcpPath = pathname === MCP_HTTP_ENDPOINT;
  const isMetadataPath = !isMcpPath && (config.allowedMetadataPaths?.includes(pathname) ?? false);
  if (!isMcpPath && !isMetadataPath) {
    return err({ status: 404, message: 'Not Found' });
  }

  const isUnixSocket = config.listener === 'unix';
  const boundLoopback = isUnixSocket || isLoopbackHost(config.boundHost);
  const boundWildcard = !isUnixSocket && isWildcardHost(config.boundHost);
  const expectedPort = String(config.boundPort);

  const rawHost = (
    isUnixSocket
      ? (findHeader(req.headers, 'x-forwarded-host') ?? findHeader(req.headers, 'host'))
      : findHeader(req.headers, 'host')
  )?.trim();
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
    // Loopback TCP binds match loopback host + bound port; unix sockets have no TCP port so any loopback host is valid.
    // GTASKS_ALLOWED_HOSTS adds proxy hostnames alongside loopback without widening the bind address (D26, D47).
    const loopbackOk = isLoopbackHost(hostName) && (isUnixSocket || hostPort === expectedPort);
    const allowlisted = (config.allowedHosts ?? []).some((entry) => hostMatchesAllowedEntry(rawHost, hostName, entry));
    if (!loopbackOk && !allowlisted) {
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
      const allowedSet = new Set(
        (config.allowedOrigins ?? [])
          .map((entry) => normalizeOriginEntry(entry))
          .filter((v): v is string => v !== undefined),
      );
      if (!isLoopbackHost(originHost) && !allowedSet.has(normalizedOrigin)) {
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

  const expectedMethod = isMetadataPath ? 'GET' : 'POST';
  if (req.method.toUpperCase() !== expectedMethod) {
    return err({ status: 405, message: 'Method Not Allowed', allow: expectedMethod });
  }

  return ok(undefined);
};

/**
 * Resolves whether Streamable HTTP starts gated (with an Access Policy) or open (without one), refusing `--no-auth`
 * alongside an Access Policy (D46).
 */
export const httpAccessStartup = (hasAccessPolicy: boolean, noAuth: boolean): Result<'gated' | 'open', string> => {
  if (hasAccessPolicy && noAuth) {
    return err('--no-auth was given but an access policy exists: remove one of them');
  }
  return ok(hasAccessPolicy ? 'gated' : 'open');
};

/**
 * Validates `Content-Length` against `MAX_REQUEST_BYTES` (1 MiB) before reading the body; with `requireLength`
 * (`--public`), refuses requests without `Content-Length` with 411 (D50, D51).
 */
export const checkRequestSize = (
  contentLength: string | undefined,
  requireLength: boolean,
): Result<true, HttpSizeError> => {
  if (contentLength === undefined) {
    return requireLength ? err({ status: 411, message: 'Length Required' }) : ok(true);
  }
  const trimmed = contentLength.trim();
  const bytes = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
  if (!Number.isSafeInteger(bytes)) return err({ status: 413, message: 'Payload Too Large' });
  return bytes > MAX_REQUEST_BYTES ? err({ status: 413, message: 'Payload Too Large' }) : ok(true);
};

/**
 * Validates `--public` startup preconditions (D50): requires `--socket` (so per-client `X-Forwarded-For` from the TLS
 * proxy is isolated), an Access Policy with at least one OAuth issuer, `https://` for every OAuth URL, and never `--no-auth`.
 */
export const allowPublicStartup = (facts: PublicStartupFacts): Result<true, string> => {
  if (facts.noAuth) return err('--public cannot be combined with --no-auth');
  if (!facts.hasAccessPolicy) return err('--public needs an access policy (access.json)');
  if (facts.oauthUrls.length === 0) return err('--public needs at least one OAuth issuer in the access policy');
  const plain = facts.oauthUrls.find((url) => !url.startsWith('https://'));
  if (plain !== undefined) return err(`--public needs https OAuth URLs, not ${plain}`);
  if (!facts.listensOnSocket) {
    return err('--public requires --socket behind a local TLS reverse proxy');
  }
  return ok(true);
};
