import { describe, expect, it } from 'bun:test';
import { parseServerArgs } from './args.ts';

describe('parseServerArgs edge CLI parser (SH-1, D12, D26, D30)', () => {
  it('defaults to stdio and parses --http with optional --host, --port, and --read-only in space and = forms', () => {
    expect(parseServerArgs([])).toEqual({ ok: true, value: { kind: 'stdio' } });
    expect(parseServerArgs(['--read-only'])).toEqual({ ok: true, value: { kind: 'stdio', readOnly: true } });
    expect(parseServerArgs(['--http'])).toEqual({
      ok: true,
      value: { kind: 'http', host: '127.0.0.1', port: 3000 },
    });
    expect(parseServerArgs(['--http', '--host', '[::1]', '--port', '4123'])).toEqual({
      ok: true,
      value: { kind: 'http', host: '::1', port: 4123 },
    });
    expect(parseServerArgs(['--http', '--host=0.0.0.0', '--port=8080', '--read-only'])).toEqual({
      ok: true,
      value: { kind: 'http', host: '0.0.0.0', port: 8080, readOnly: true },
    });
  });

  it('fails fast on --host/--port without --http, invalid ports, blank host, or unknown flags', () => {
    expect(parseServerArgs(['--port', '3000'])).toEqual({ ok: false, error: '--port requires --http' });
    expect(parseServerArgs(['--host', '127.0.0.1'])).toEqual({ ok: false, error: '--host requires --http' });
    expect(parseServerArgs(['--http', '--host'])).toEqual({ ok: false, error: '--host requires a value' });
    expect(parseServerArgs(['--http', '--port', '0'])).toEqual({
      ok: false,
      error: 'Invalid --port "0": must be an integer between 1 and 65535',
    });
    expect(parseServerArgs(['--http', '--port', '70000'])).toEqual({
      ok: false,
      error: 'Invalid --port "70000": must be an integer between 1 and 65535',
    });
    expect(parseServerArgs(['--bogus'])).toEqual({ ok: false, error: 'Unknown flag: --bogus' });
  });

  it('parses --socket, --no-auth, and --public and refuses invalid combinations (SH-1, D26, D46, D47, D50)', () => {
    expect(parseServerArgs(['--http', '--socket', '/run/x.sock', '--no-auth'])).toEqual({
      ok: true,
      value: { kind: 'http', host: '127.0.0.1', port: 3000, socket: '/run/x.sock', noAuth: true },
    });
    expect(parseServerArgs(['--http', '--public', '--socket=/run/x.sock'])).toEqual({
      ok: true,
      value: { kind: 'http', host: '127.0.0.1', port: 3000, socket: '/run/x.sock', public: true },
    });
    expect(parseServerArgs(['--http', '--socket=rel.sock'])).toEqual({
      ok: false,
      error: '--socket requires an absolute path',
    });
    expect(parseServerArgs(['--http', '--socket', '/x', '--port', '1'])).toEqual({
      ok: false,
      error: '--socket cannot be combined with --host or --port',
    });
    expect(parseServerArgs(['--http', '--socket', '/x', '--host', '127.0.0.1'])).toEqual({
      ok: false,
      error: '--socket cannot be combined with --host or --port',
    });
    expect(parseServerArgs(['--socket', '/run/x.sock'])).toEqual({ ok: false, error: '--socket requires --http' });
    expect(parseServerArgs(['--no-auth'])).toEqual({ ok: false, error: '--no-auth requires --http' });
    expect(parseServerArgs(['--public'])).toEqual({ ok: false, error: '--public requires --http' });
  });
});
