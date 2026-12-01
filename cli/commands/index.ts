import type { Command } from '../command.ts';
import {
  authenticateCommand,
  authStatusCommand,
  logoutCommand,
  refreshCredentialsCommand,
  resolveClientConfigCommand,
} from './auth.ts';
import { clock } from './clock.ts';
import { env } from './env.ts';
import { fs } from './fs.ts';
import { oauth } from './oauth.ts';

/**
 * Every harness command, by the name you type. Each context's domain commands live in `./<context>.ts`, and each
 * external system's world commands in `./<system>.ts`. `help` and `reset` belong to the session.
 */
export const commands: Readonly<Record<string, Command>> = {
  'resolve-client-config': resolveClientConfigCommand,
  'auth-status': authStatusCommand,
  authenticate: authenticateCommand,
  'refresh-credentials': refreshCredentialsCommand,
  logout: logoutCommand,
  clock,
  env,
  fs,
  oauth,
};
