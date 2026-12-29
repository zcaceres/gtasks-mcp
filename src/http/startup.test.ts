import { describe, expect, it } from 'bun:test';
import { allowPublicStartup, checkRequestSize, httpAccessStartup } from './verbs.ts';

describe('httpAccessStartup (D53)', () => {
  it('starts gated with a policy, open without one (as before), and refuses --no-auth beside a policy', () => {
    expect(httpAccessStartup(true, false)).toEqual({ ok: true, value: 'gated' });
    expect(httpAccessStartup(false, true)).toEqual({ ok: true, value: 'open' });
    expect(httpAccessStartup(false, false)).toEqual({ ok: true, value: 'open' });
    expect(httpAccessStartup(true, true)).toEqual({
      ok: false,
      error: '--no-auth was given but an access policy exists: remove one of them',
    });
  });
});

describe('checkRequestSize and allowPublicStartup (D54, D56)', () => {
  it('caps the body and, in public, needs its length', () => {
    expect(checkRequestSize('1048576', true)).toEqual({ ok: true, value: true });
    expect(checkRequestSize('1048577', false)).toEqual({
      ok: false,
      error: { status: 413, message: 'Payload Too Large' },
    });
    expect(checkRequestSize('abc', false).ok).toBe(false);
    expect(checkRequestSize(undefined, false)).toEqual({ ok: true, value: true });
    expect(checkRequestSize(undefined, true)).toEqual({
      ok: false,
      error: { status: 411, message: 'Length Required' },
    });
  });

  it('starts public only behind a proxy, with https OAuth and no --no-auth', () => {
    const good = {
      hasAccessPolicy: true,
      noAuth: false,
      oauthUrls: ['https://accounts.google.com', 'https://box.example.ts.net/mcp'],
      listensOnSocket: true,
      host: '127.0.0.1',
    };
    expect(allowPublicStartup(good)).toEqual({ ok: true, value: true });
    expect(allowPublicStartup({ ...good, listensOnSocket: false })).toEqual({ ok: true, value: true });
    expect(allowPublicStartup({ ...good, listensOnSocket: false, host: '0.0.0.0' }).ok).toBe(false);
    expect(allowPublicStartup({ ...good, noAuth: true }).ok).toBe(false);
    expect(allowPublicStartup({ ...good, hasAccessPolicy: false }).ok).toBe(false);
    expect(allowPublicStartup({ ...good, oauthUrls: [] }).ok).toBe(false);
    expect(allowPublicStartup({ ...good, oauthUrls: ['http://idp.local'] })).toEqual({
      ok: false,
      error: '--public needs https OAuth URLs, not http://idp.local',
    });
  });
});
