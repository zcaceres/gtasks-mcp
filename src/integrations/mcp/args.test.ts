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
});
