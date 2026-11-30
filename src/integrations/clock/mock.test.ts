import { describe, expect, it } from 'bun:test';
import { createClockMock, parseDuration, startOfTime } from './mock.ts';

describe('the clock mock', () => {
  it('starts at the start of time and stands still', () => {
    const clock = createClockMock();
    expect(clock.now()).toEqual(startOfTime);
    expect(clock.now()).toEqual(startOfTime);
  });

  it('moves only when told to', () => {
    const clock = createClockMock();
    clock.advance({ ms: 60_000 });
    expect(clock.now().toISOString()).toBe('2026-01-05T09:01:00.000Z');
    clock.set(new Date('2026-02-01T00:00:00.000Z'));
    expect(clock.now().toISOString()).toBe('2026-02-01T00:00:00.000Z');
  });

  it("can't be changed through a time it handed out", () => {
    const clock = createClockMock();
    clock.now().setFullYear(1999);
    expect(clock.now()).toEqual(startOfTime);
  });

  it('parses durations', () => {
    expect(parseDuration('14d')).toEqual({ ok: true, value: { ms: 14 * 86_400_000 } });
    expect(parseDuration('3h')).toEqual({ ok: true, value: { ms: 3 * 3_600_000 } });
    expect(parseDuration('2w')).toEqual({ ok: false, error: 'not a duration: "2w" (try 30m, 3h or 14d)' });
  });
});
