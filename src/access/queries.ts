import type { Grant, Principal } from './nouns.ts';

/** The Accounts a Grant allows, default first (D48). */
export const grantedAccounts = (grant: Grant): readonly string[] => [
  grant.defaultAccount,
  ...[...grant.accounts.keys()].filter((account) => account !== grant.defaultAccount),
];

/**
 * One audit line per MCP tool call (D50): who, which tool, which Account, and whether it succeeded. Never arguments
 * or task content. Values are quoted so a crafted subject cannot fake extra fields.
 */
export const auditLine = (entry: {
  readonly at: Date;
  readonly principal: Principal;
  readonly tool: string;
  readonly account: string;
  readonly mode: string;
  readonly outcome: 'ok' | 'error' | 'refused';
}): string =>
  [
    'audit',
    `at=${entry.at.toISOString()}`,
    `provider=${entry.principal.provider}`,
    `subject=${JSON.stringify(entry.principal.subject)}`,
    `tool=${JSON.stringify(entry.tool)}`,
    `account=${JSON.stringify(entry.account)}`,
    `mode=${entry.mode}`,
    `outcome=${entry.outcome}`,
  ].join(' ');
