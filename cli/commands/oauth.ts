import type { CallbackFailureKind, RefreshFailureKind } from '../../src/integrations/oauth/mock.ts';
import { err, ok } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

const isCallbackFailure = (value: string): value is CallbackFailureKind =>
  value === 'state-mismatch' || value === 'access_denied' || value === 'timeout';

const isRefreshFailure = (value: string): value is RefreshFailureKind =>
  value === 'invalid_grant' || value === 'network';

export const oauth: Command = {
  kind: 'world',
  usage:
    'oauth fail-callback <state-mismatch|access_denied|timeout> | oauth fail-exchange <reason...> | oauth fail-revoke-next | oauth fail-refresh <invalid_grant|network> [reason...] | oauth omit-refresh-next | oauth rotate-refresh-next <token>',
  summary: 'control how the mocked Google OAuth 2.0 server responds',
  run: async ([action, arg, ...rest], world) => {
    if (action === 'fail-callback' && arg && isCallbackFailure(arg)) {
      world.oauth.failNextCallback(arg);
      return ok([`next oauth callback will fail: ${arg}`]);
    }
    if (action === 'fail-exchange' && arg) {
      const reason = [arg, ...rest].join(' ');
      world.oauth.failNextExchange(reason);
      return ok(['next oauth exchange will fail']);
    }
    if (action === 'fail-revoke-next') {
      world.oauth.failNextRevoke('network error');
      return ok(['next oauth revoke will fail']);
    }
    if (action === 'fail-refresh' && arg && isRefreshFailure(arg)) {
      const reason = rest.length > 0 ? rest.join(' ') : undefined;
      world.oauth.failNextRefresh(arg, reason);
      return ok([`next oauth refresh will fail: ${arg}`]);
    }
    if (action === 'omit-refresh-next') {
      world.oauth.omitRefreshTokenOnNextRefresh();
      return ok(['next oauth refresh will omit refresh_token']);
    }
    if (action === 'rotate-refresh-next' && arg) {
      world.oauth.rotateRefreshTokenOnNextRefresh(arg);
      return ok(['next oauth refresh will rotate refresh_token']);
    }
    return err(`usage: ${oauth.usage}`);
  },
};
