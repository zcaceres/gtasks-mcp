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
};

export const createWorld = (): World => {
  const clock = createClockMock();
  return {
    clock,
    env: createEnvMock(),
    fs: createFsMock(),
    oauth: createOAuthMock(clock.now),
    gtasks: createGTasksMock(clock.now),
  };
};
