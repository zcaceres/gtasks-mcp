import { type ClockMock, createClockMock } from '../src/integrations/clock/mock.ts';
import { createEnvMock, type EnvMock } from '../src/integrations/env/mock.ts';
import { createFsMock, type FsMock } from '../src/integrations/fs/mock.ts';
import { createGTasksMock, type GTasksMock } from '../src/integrations/gtasks/mock.ts';
import { createOAuthMock, type OAuthMock } from '../src/integrations/oauth/mock.ts';

/**
 * The outside world, as the harness plays it: one in-memory mock per external system, each in
 * `src/integrations/<system>/mock.ts`, starting from its fixtures. A mock implements the ports the contexts declare and
 * adds the controls that world commands drive (`clock advance 14d`, `env set ...`, `fs write ...`, `oauth ...`,
 * `gtasks ...`). Contexts never see the world; a command hands each verb or query only the ports and payloads it needs.
 */
export type World = {
  readonly clock: ClockMock;
  readonly env: EnvMock;
  readonly fs: FsMock;
  readonly oauth: OAuthMock;
  readonly gtasks: GTasksMock;
  /** Other signed-in Accounts' Google Tasks, each its own mock (D43); `gtasks` is `default`'s. */
  readonly gtasksAccounts: Map<string, GTasksMock>;
  /** How long each Google Tasks API call takes on the world clock (`gtasks slow 70s`); 0 by default (D45). */
  readonly gtasksLatency: { ms: number };
};

export const createWorld = (): World => {
  const clock = createClockMock();
  return {
    clock,
    env: createEnvMock(),
    fs: createFsMock(),
    oauth: createOAuthMock(clock.now),
    gtasks: createGTasksMock(clock.now),
    gtasksAccounts: new Map(),
    gtasksLatency: { ms: 0 },
  };
};
