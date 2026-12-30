import { describe, expect, it } from 'bun:test';
import { createSession } from './session.ts';

describe('a harness session', () => {
  it('names an unknown command', async () => {
    expect(await createSession().exec('teleport')).toEqual(['error: unknown command "teleport"; try help']);
    expect(await createSession().exec('toString')).toEqual(['error: unknown command "toString"; try help']);
  });

  it('ignores blank lines and comments', async () => {
    expect(await createSession().exec('   ')).toEqual([]);
    expect(await createSession().exec('# a note')).toEqual([]);
  });

  it('lists every command, by who does it', async () => {
    const help = await createSession().exec('help');
    expect(help.indexOf('What users do:')).toBeLessThan(help.indexOf('What the world does:'));
    expect(help).toContain('  clock | clock advance <30m|3h|14d> | clock set <ISO time>');
  });

  it('starts the world over on reset', async () => {
    const session = createSession();
    await session.exec('clock advance 1d');
    expect(await session.exec('reset')).toEqual(['the world is back to its fixtures']);
    expect(await session.exec('clock')).toEqual(['2026-01-05T09:00:00.000Z']);
  });

  it('applies latency, per-account Access Mode, and sorted account listing in mcp-call-tool for named accounts (D30, D43, D44)', async () => {
    const session = createSession();
    await session.exec('gtasks add-account zeta');
    await session.exec('gtasks add-account alpha');

    // Missing account names available accounts in sorted order
    const missing = await session.exec('mcp-call-tool tasks_list {"account":"missing"}');
    expect(missing.join('\n')).toContain('Available: default, alpha, zeta');

    // Per-account tasks.readonly scope blocks mutations on alpha while default stays read-write
    await session.exec(
      'fs write /home/user/.config/gtasks-mcp/accounts/alpha.json {"access_token":"t","scope":"https://www.googleapis.com/auth/tasks.readonly"}',
    );
    const blocked = await session.exec('mcp-call-tool tasks_create {"account":"alpha","title":"Nope"}');
    expect(blocked[0]).toBe('[isError]');
    expect(blocked.join('\n')).toContain('Read-only mode is active');
    const allowedDefault = await session.exec('mcp-call-tool tasks_create {"title":"Allowed"}');
    expect(allowedDefault[0]).toBe('[ok]');

    // gtasks slow latency applies to named accounts too
    await session.exec('mcp-call-tool tasklists_create {"account":"zeta","title":"Work"}');
    await session.exec('gtasks slow 70s');
    const timedOut = await session.exec('mcp-call-tool tasks_tree {"account":"zeta","allLists":true}');
    expect(timedOut[0]).toBe('[isError]');
    expect(timedOut.join('\n')).toContain('reached its 120s limit');
  });

  it('uses list-scoped 404 wording on harness list-tasks --all-lists failures (D19, D35)', async () => {
    const session = createSession();
    await session.exec('gtasks fail-next 404 Not Found');
    const out = await session.exec('list-tasks --all-lists');
    expect(out).toEqual(['error: Task list not found']);
  });
});
