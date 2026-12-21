export const BASE_VERSION = '2.1.0' as const;

declare const __GTASKS_BUILD_COMMIT__: string | undefined;

const GIT_SHA_RE = /^[0-9a-f]{7,40}$/i;

/**
 * Formats the display version (D45): clean SemVer by default, appending `+<sha>` only when a valid git commit SHA
 * (7–40 hex characters) was explicitly injected at build time.
 */
export const formatBuildVersion = (baseVersion: string, buildCommit?: string): string => {
  const trimmed = buildCommit?.trim();
  if (trimmed !== undefined && GIT_SHA_RE.test(trimmed)) {
    return `${baseVersion}+${trimmed.toLowerCase()}`;
  }
  return baseVersion;
};

export const APP_VERSION: string = formatBuildVersion(
  BASE_VERSION,
  typeof __GTASKS_BUILD_COMMIT__ === 'string' ? __GTASKS_BUILD_COMMIT__ : undefined,
);
