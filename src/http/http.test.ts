import { describe, expect, it } from 'bun:test';
import { isLoopbackHost, nonLoopbackWarning, parseAllowedList } from './queries.ts';
import { validateHttpRequest } from './verbs.ts';

describe('HTTP host diagnostics & allowlist queries (SH-1, SH-2, D12, D26)', () => {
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

  it('lets a loopback bind accept allowlisted proxy Hosts/Origins without dropping loopback or opening others', () => {
    const proxied = {
      boundHost: '127.0.0.1',
      boundPort: 3100,
      allowedHosts: ['box.tail.ts.net:8443'],
      allowedOrigins: ['https://box.tail.ts.net:8443'],
    };
    const ok = { ok: true as const, value: undefined };
    expect(
      validateHttpRequest({ method: 'POST', path: '/mcp', headers: { host: 'box.tail.ts.net:8443' } }, proxied),
    ).toEqual(ok);
    expect(validateHttpRequest({ method: 'POST', path: '/mcp', headers: { host: '127.0.0.1:3100' } }, proxied)).toEqual(
      ok,
    );
    expect(
      validateHttpRequest(
        {
          method: 'POST',
          path: '/mcp',
          headers: { host: 'box.tail.ts.net:8443', origin: 'https://box.tail.ts.net:8443' },
        },
        proxied,
      ),
    ).toEqual(ok);
    expect(
      validateHttpRequest({ method: 'POST', path: '/mcp', headers: { host: 'box.tail.ts.net:9999' } }, proxied),
    ).toEqual({ ok: false, error: { status: 403, message: 'Forbidden Host header: "box.tail.ts.net:9999"' } });
    expect(
      validateHttpRequest(
        { method: 'POST', path: '/mcp', headers: { host: 'box.tail.ts.net:8443', origin: 'https://evil.example' } },
        proxied,
      ),
    ).toEqual({ ok: false, error: { status: 403, message: 'Forbidden Origin header: "https://evil.example"' } });
  });
});
