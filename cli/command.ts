import type { Result } from '../src/shared/types.ts';
import type { World } from './world.ts';

/**
 * A harness command.
 *
 * - A **domain** command is something a user does or sees. It runs one of a context's verbs (`src/<context>/verbs.ts`)
 *   or queries (`src/<context>/queries.ts`) and is named as REQUIREMENTS.md → Terminology names it. It runs the same
 *   way every time: read through ports, call the pure function, write what a verb returns through ports, and say what
 *   happened.
 * - A **world** command is something the outside world does, played by a mock: time passing, a payment settling, a
 *   webhook arriving, a system refusing the next call.
 *
 * `run` returns the lines to print, or an error, which the session prints as `error: …`. Output has no blank lines and
 * no line starts with `#` or `>`, so a scenario can tell output from comments and commands.
 */
export type Command = {
  readonly kind: 'domain' | 'world';
  readonly usage: string;
  readonly summary: string;
  readonly run: (args: readonly string[], world: World) => Promise<Result<readonly string[], string>>;
};
