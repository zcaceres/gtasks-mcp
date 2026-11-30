import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, render, report, run } from './scenario.ts';
import { createSession } from './session.ts';

const folder = fileURLToPath(new URL('../scenarios/', import.meta.url));
const files = readdirSync(folder, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.txt'))
  .sort();

/** Every scenario replays exactly as written. To see one run: `bun run harness run scenarios/<journey>/<file>`. */
describe('scenarios', () => {
  it.each(files)('%s', async (file) => {
    const text = readFileSync(join(folder, file), 'utf8');
    const ran = await run(parse(text), createSession());
    const actual = render(ran);
    if (actual !== text) {
      throw new Error(`Scenario mismatch in ${file}:\n${report(ran)}`);
    }
    expect(actual).toBe(text);
  });
});

describe('a scenario', () => {
  const scenario = ['# the clock', '> clock', '2026-01-05T09:00:00.000Z', '', '> clock advance 1d', 'wrong', ''].join(
    '\n',
  );

  it('keeps comments and blank lines, and says what each command prints now', async () => {
    const ran = await run(parse(scenario), createSession());
    expect(render(ran)).toBe(
      [
        '# the clock',
        '> clock',
        '2026-01-05T09:00:00.000Z',
        '',
        '> clock advance 1d',
        '2026-01-06T09:00:00.000Z',
        '',
      ].join('\n'),
    );
  });

  it('marks what a command printed instead of what was expected', async () => {
    const ran = await run(parse(scenario), createSession());
    expect(report(ran)).toContain(['> clock advance 1d', '- wrong', '+ 2026-01-06T09:00:00.000Z'].join('\n'));
  });
});
