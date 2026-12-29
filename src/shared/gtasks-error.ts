import { redactSecrets } from './redact.ts';
import type { GTasksApiError } from './types.ts';

export type GTasksDomainErrorCode =
  | 'invalid_request'
  | 'not_found'
  | 'unauthorized'
  | 'forbidden'
  | 'rate_limited'
  | 'timeout'
  | 'upstream_error';

export type GTasksDomainError = {
  readonly code: GTasksDomainErrorCode;
  readonly message: string;
};

/** Maps a low-level Google Tasks REST/transport error into a typed, redacted domain error (D19, I6). */
export const mapGTasksApiError = (
  error: GTasksApiError,
  options: {
    readonly resourceId?: string;
    readonly resourceLabel: 'Task' | 'Task list';
  },
): GTasksDomainError => {
  switch (error.kind) {
    case 'auth':
      return {
        code: 'unauthorized',
        message: redactSecrets(error.message),
      };
    case 'timeout':
      return {
        code: 'timeout',
        message: 'Google Tasks API request timed out after 30s',
      };
    case 'time_limit':
      return { code: 'timeout', message: error.message };
    case 'network':
    case 'parse':
      return {
        code: 'upstream_error',
        message: `Google Tasks API error: ${redactSecrets(error.message)}`,
      };
    case 'http': {
      if (error.status === 404) {
        const detail = redactSecrets(error.message).trim();
        if (detail.length > 0 && !/^(not found|http 404)$/i.test(detail)) {
          return { code: 'not_found', message: detail };
        }
        return {
          code: 'not_found',
          message: options.resourceId
            ? `${options.resourceLabel} not found: ${options.resourceId}`
            : `${options.resourceLabel} not found`,
        };
      }
      if (error.status === 401) {
        return {
          code: 'unauthorized',
          message: 'Unauthorized: Google Tasks API rejected credentials. Run `gtasks auth login` to re-authenticate.',
        };
      }
      if (error.status === 403) {
        return {
          code: 'forbidden',
          message: 'Forbidden: insufficient Google Tasks API permissions',
        };
      }
      if (error.status === 429) {
        return {
          code: 'rate_limited',
          message: 'Rate limited by Google Tasks API: try again later',
        };
      }
      if (error.status === 400) {
        return {
          code: 'invalid_request',
          message: `Google Tasks API rejected request: ${redactSecrets(error.message)}`,
        };
      }
      return {
        code: 'upstream_error',
        message: `Google Tasks API error: ${redactSecrets(error.message)}`,
      };
    }
    default:
      return error satisfies never;
  }
};
