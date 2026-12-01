export const normalizeHost = (hostname: string): string => {
  const bare = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  const lowered = bare.toLowerCase().replace(/\.+$/, '');
  if (lowered.includes(':')) {
    try {
      const canonical = new URL(`http://[${lowered}]/`).hostname;
      return canonical.startsWith('[') && canonical.endsWith(']') ? canonical.slice(1, -1) : canonical;
    } catch {
      return lowered;
    }
  }
  return lowered;
};

/** Returns true iff hostname resolves to a loopback host (127.0.0.1, localhost, or ::1) (D26). */
export const isLoopbackHost = (hostname: string): boolean => {
  const normalized = normalizeHost(hostname);
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1';
};

/** Returns a stderr diagnostic warning when bound to a non-loopback host, or undefined for loopback (D26). */
export const nonLoopbackWarning = (hostname: string): string | undefined => {
  if (isLoopbackHost(hostname)) return undefined;
  return `Binding Streamable HTTP to non-loopback host "${hostname}" without built-in authentication. Place gtasks-mcp behind an authenticating reverse proxy.`;
};

/** Parses a comma-separated allowlist env var (GTASKS_ALLOWED_HOSTS / GTASKS_ALLOWED_ORIGINS) (D26). */
export const parseAllowedList = (raw: string | undefined): readonly string[] => {
  if (raw === undefined) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
};
