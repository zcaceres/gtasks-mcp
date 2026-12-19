import { err, ok, type Result } from '../shared/types.ts';
import { type HttpAllowlist, type HttpGuardError, type HttpRequestMeta, MCP_HTTP_ENDPOINT } from './nouns.ts';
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
    // Loopback binds always accept loopback Hosts; GTASKS_ALLOWED_HOSTS adds names a local reverse proxy
    // (e.g. `tailscale serve`) forwards with its own Host, without widening the bind address.
    const loopbackOk = isLoopbackHost(hostName) && hostPort === expectedPort;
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

  if (req.method.toUpperCase() !== 'POST') {
    return err({ status: 405, message: 'Method Not Allowed', allow: 'POST' });
  }

  return ok(undefined);
};
