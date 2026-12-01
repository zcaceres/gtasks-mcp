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
import { gtasks } from './gtasks.ts';
import { oauth } from './oauth.ts';
import {
  createTaskListCommand,
  deleteTaskListCommand,
  getTaskListCommand,
  listTaskListsCommand,
  updateTaskListCommand,
} from './tasklists.ts';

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
  'list-task-lists': listTaskListsCommand,
  'get-task-list': getTaskListCommand,
  'create-task-list': createTaskListCommand,
  'update-task-list': updateTaskListCommand,
  'delete-task-list': deleteTaskListCommand,
  clock,
  env,
  fs,
  gtasks,
  oauth,
};
