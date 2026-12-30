import type { AccessMode } from '../shared/types.ts';
import type { Grant, Principal } from './nouns.ts';

/** The Accounts a Grant allows, defaultAccount first (D46). */
export const grantedAccounts = (grant: Grant): readonly string[] => [
  grant.defaultAccount,
  ...[...grant.accounts.keys()].filter((account) => account !== grant.defaultAccount),
];

/**
 * Formats one structured `stderr` audit line for a gated MCP tool call or Task Resource operation (D52, I6).
 * Never logs arguments, task content, or credentials; JSON-quotes strings so crafted values cannot forge fields.
 */
export const auditLine = (entry: {
  readonly at: Date;
  readonly principal: Principal;
  readonly operation: string;
  readonly account: string;
  readonly mode: AccessMode | 'none';
  readonly outcome: 'ok' | 'error' | 'refused';
}): string =>
  [
    'audit',
    `at=${entry.at.toISOString()}`,
    `provider=${entry.principal.provider}`,
    `subject=${JSON.stringify(entry.principal.subject)}`,
    `operation=${JSON.stringify(entry.operation)}`,
    `account=${JSON.stringify(entry.account)}`,
    `mode=${entry.mode}`,
    `outcome=${entry.outcome}`,
  ].join(' ');
