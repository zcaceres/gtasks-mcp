import { describe, expect, it } from 'bun:test';
import { parseServerArgs } from '../integrations/mcp/args.ts';
import { isLoopbackHost, nonLoopbackWarning, parseAllowedList } from './queries.ts';
import { validateHttpRequest } from './verbs.ts';

describe('parseServerArgs & non-loopback diagnostics (SH-1, D12, D26)', () => {
  it('defaults to stdio and parses --http with optional --host and --port in both space and = forms', () => {
    expect(parseServerArgs([])).toEqual({ ok: true, value: { kind: 'stdio' } });
    expect(parseServerArgs(['--http'])).toEqual({
      ok: true,
      value: { kind: 'http', host: '127.0.0.1', port: 3000 },
    });
    expect(parseServerArgs(['--http', '--host', '[::1]', '--port', '4123'])).toEqual({
      ok: true,
      value: { kind: 'http', host: '::1', port: 4123 },
    });
    expect(parseServerArgs(['--http', '--host=0.0.0.0', '--port=8080'])).toEqual({
      ok: true,
      value: { kind: 'http', host: '0.0.0.0', port: 8080 },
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

  it('detects loopback hosts, formats non-loopback warnings, and parses comma-separated allowlists', () => {
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('localhost')).toBe(true);
    expect(isLoopbackHost('::1')).toBe(true);
    expect(isLoopbackHost('[0:0:0:0:0:0:0:1]')).toBe(true);
    expect(isLoopbackHost('0.0.0.0')).toBe(false);
    expect(isLoopbackHost('tasks.internal')).toBe(false);

    expect(nonLoopbackWarning('127.0.0.1')).toBeUndefined();
    expect(nonLoopbackWarning('0.0.0.0')).toContain('authenticating reverse proxy');
    expect(parseAllowedList(' tasks.internal , , https://app.internal ')).toEqual([
      'tasks.internal',
      'https://app.internal',
    ]);
  });
});

describe('validateHttpRequest path, method, and DNS-rebinding Host/Origin guards (SH-2, SH-3, D12, D26, I5)', () => {
  const loopbackConfig = { boundHost: '127.0.0.1', boundPort: 3000 };

  it('rejects non-/mcp paths with 404 and non-POST methods on /mcp with 405 Allow: POST', () => {
    expect(
      validateHttpRequest({ method: 'GET', path: '/sse', headers: { host: '127.0.0.1:3000' } }, loopbackConfig),
    ).toEqual({ ok: false, error: { status: 404, message: 'Not Found' } });

    expect(
      validateHttpRequest({ method: 'GET', path: '/mcp', headers: { host: '127.0.0.1:3000' } }, loopbackConfig),
    ).toEqual({ ok: false, error: { status: 405, message: 'Method Not Allowed', allow: 'POST' } });
  });

  it('allows valid loopback Host/Origin and blocks DNS-rebinding Host/Origin with 403', () => {
    expect(
      validateHttpRequest({ method: 'POST', path: '/mcp', headers: { host: '127.0.0.1:3000' } }, loopbackConfig),
    ).toEqual({ ok: true, value: undefined });

    expect(
      validateHttpRequest(
        {
          method: 'POST',
          path: '/mcp',
          headers: { Host: 'localhost:3000', Origin: 'http://localhost:5173' },
        },
        loopbackConfig,
      ),
    ).toEqual({ ok: true, value: undefined });

    expect(
      validateHttpRequest(
        { method: 'POST', path: '/mcp', headers: { host: '[::1]:3000', origin: 'https://127.0.0.1:8443' } },
        loopbackConfig,
      ),
    ).toEqual({ ok: true, value: undefined });

    expect(validateHttpRequest({ method: 'POST', path: '/mcp', headers: {} }, loopbackConfig)).toEqual({
      ok: false,
      error: { status: 403, message: 'Forbidden Host header: ""' },
    });

    expect(
      validateHttpRequest({ method: 'POST', path: '/mcp', headers: { host: 'evil.example:3000' } }, loopbackConfig),
    ).toEqual({ ok: false, error: { status: 403, message: 'Forbidden Host header: "evil.example:3000"' } });

    expect(
      validateHttpRequest({ method: 'POST', path: '/mcp', headers: { host: '127.0.0.1:9999' } }, loopbackConfig),
    ).toEqual({ ok: false, error: { status: 403, message: 'Forbidden Host header: "127.0.0.1:9999"' } });

    expect(
      validateHttpRequest(
        { method: 'POST', path: '/mcp', headers: { host: '127.0.0.1:3000', origin: 'https://evil.example' } },
        loopbackConfig,
      ),
    ).toEqual({ ok: false, error: { status: 403, message: 'Forbidden Origin header: "https://evil.example"' } });

    expect(
      validateHttpRequest(
        { method: 'POST', path: '/mcp', headers: { host: '127.0.0.1:3000', origin: 'http://localhost:3000/' } },
        loopbackConfig,
      ),
    ).toEqual({ ok: false, error: { status: 403, message: 'Forbidden Origin header: "http://localhost:3000/"' } });
  });

  it('enforces non-loopback GTASKS_ALLOWED_HOSTS and fails closed on unlisted Origins', () => {
    const wildcardConfig = { boundHost: '0.0.0.0', boundPort: 3000 };
    expect(
      validateHttpRequest({ method: 'POST', path: '/mcp', headers: { host: 'tasks.internal:3000' } }, wildcardConfig),
    ).toEqual({ ok: true, value: undefined });

    expect(
      validateHttpRequest(
        { method: 'POST', path: '/mcp', headers: { host: 'tasks.internal:3000', origin: 'https://evil.example' } },
        wildcardConfig,
      ),
    ).toEqual({ ok: false, error: { status: 403, message: 'Forbidden Origin header: "https://evil.example"' } });

    const configured = {
      boundHost: '0.0.0.0',
      boundPort: 3000,
      allowedHosts: ['tasks.internal'],
      allowedOrigins: ['https://app.internal'],
    };
    expect(
      validateHttpRequest(
        { method: 'POST', path: '/mcp', headers: { host: 'tasks.internal:3000', origin: 'https://app.internal' } },
        configured,
      ),
    ).toEqual({ ok: true, value: undefined });

    expect(
      validateHttpRequest({ method: 'POST', path: '/mcp', headers: { host: 'other.internal:3000' } }, configured),
    ).toEqual({ ok: false, error: { status: 403, message: 'Forbidden Host header: "other.internal:3000"' } });
  });
});
