const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Redacts known secret strings and common Google OAuth / Bearer token patterns (I6). */
export const redactSecrets = (text: string, secrets: readonly (string | undefined)[] = []): string => {
  let result = text;
  const uniqueSecrets = [...new Set(secrets.filter((s): s is string => typeof s === 'string' && s.length > 0))].sort(
    (a, b) => b.length - a.length,
  );
  for (const secret of uniqueSecrets) {
    result = result.replace(new RegExp(escapeRegex(secret), 'g'), '[REDACTED]');
  }
  result = result.replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]');
  result = result.replace(/Basic\s+[A-Za-z0-9+/]+=*/gi, 'Basic [REDACTED]');
  result = result.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, '[REDACTED]');
  result = result.replace(/\bya29\.[A-Za-z0-9\-._~+/]+/g, '[REDACTED]');
  result = result.replace(/\b1\/\/[A-Za-z0-9\-._~+/]+/g, '[REDACTED]');
  result = result.replace(/\bGOCSPX-[A-Za-z0-9\-._~+/]+/g, '[REDACTED]');
  result = result.replace(/(client_secret|access_token|refresh_token)=([^&\s"']+)/gi, '$1=[REDACTED]');
  return result;
};
