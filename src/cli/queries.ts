import { CLI_VERSION } from './nouns.ts';

/** Formats concise usage help for the `gtasks` CLI (D29). */
export const formatCliHelp = (): string =>
  [
    `gtasks ${CLI_VERSION} — Manage Google Tasks from the terminal`,
    '',
    'Usage:',
    '  gtasks <command> [subcommand] [options]',
    '',
    'Commands:',
    '  mcp [--http [--host <addr>] [--port <n> | --socket <path>] [--no-auth | --public]] [--read-only]  Start MCP server (alias for gtasks-mcp)',
    '',
    '  auth login [--no-browser] [--read-only] [--json]  Authenticate via loopback Google OAuth 2.0',
    '  auth status [--read-only] [--json]               Show OAuth configuration, Access Mode & token status',
    '  auth logout [--json]                     Revoke and remove stored OAuth credentials',
    '',
    '  lists list [--max-results <n>] [--page-token <t>] [--json]',
    '  lists get <taskListId> [--json]',
    '  lists create <title> [--json]',
    '  lists update <taskListId> <title> [--json]',
    '  lists delete <taskListId> [--json]',
    '',
    '  tasks list [--list <id>] [--all-lists] [--include-completed] [--show-assigned]',
    '             [--show-deleted] [--max-results <n>] [--page-token <t>]',
    '             [--due-min <d>] [--due-max <d>] [--completed-min <d>]',
    '             [--completed-max <d>] [--updated-min <d>] [--json]',
    '  tasks get <taskId> [--list <id>] [--json]',
    '  tasks search <query> [--list <id>] [--all-lists] [--include-completed]',
    '               [--max-results <n>] [--json]',
    '  tasks create <title> [--list <id>] [--notes <t>] [--due <d>] [--deadline <d>] [--parent <id>] [--previous <id>] [--json]',
    '  tasks update <taskId> [--list <id>] [--title <t>] [--notes <t>] [--clear-notes]',
    '               [--due <d>] [--clear-due] [--deadline <d>] [--clear-deadline] [--status <needsAction|completed>] [--json]',
    '  tasks move <taskId> [--list <id>] [--destination-list <id>] [--parent <id>] [--previous <id>] [--json]',
    '  tasks delete <taskId> [--list <id>] [--json]',
    '  tasks clear [--list <id>] [--json]',
    '',
    'Global flags:',
    '  --account <name>  Use a named Google account (sign it in with auth login --account <name>)',
    '  --read-only  Enforce read-only mode on auth login/status, lists, and tasks (block mutations locally)',
    '  --json       Output machine-readable JSON on stdout',
    '  -h, --help   Show this help message',
    '  -v, --version  Show CLI version',
  ].join('\n');

/** Serializes any structured value as pretty 2-space JSON (D10, D29). */
export const formatJsonOutput = (value: unknown): string => JSON.stringify(value, null, 2);
