import type { Command } from '../command.ts';
import {
  authenticateCommand,
  authStatusCommand,
  logoutCommand,
  refreshCredentialsCommand,
  resolveAccessModeCommand,
  resolveClientConfigCommand,
} from './auth.ts';
import { runCliHarnessCommand } from './cli.ts';
import { clock } from './clock.ts';
import { env } from './env.ts';
import { fs } from './fs.ts';
import { gtasks } from './gtasks.ts';
import { checkHttpRequestCommand, parseServerArgsCommand } from './http.ts';
import { mcpCallToolCommand, mcpListResourcesCommand, mcpListToolsCommand, mcpReadResourceCommand } from './mcp.ts';
import { oauth } from './oauth.ts';
import {
  createTaskListCommand,
  deleteTaskListCommand,
  getTaskListCommand,
  listTaskListsCommand,
  updateTaskListCommand,
} from './tasklists.ts';
import {
  clearCompletedTasksCommand,
  createTaskCommand,
  deleteTaskCommand,
  getTaskCommand,
  listTasksCommand,
  moveTaskCommand,
  searchTasksCommand,
  updateTaskCommand,
} from './tasks.ts';

/**
 * Every harness command, by the name you type. Each context's domain commands live in `./<context>.ts`, and each
 * external system's world commands in `./<system>.ts`. `help` and `reset` belong to the session.
 */
export const commands: Readonly<Record<string, Command>> = {
  'resolve-client-config': resolveClientConfigCommand,
  'resolve-access-mode': resolveAccessModeCommand,
  'auth-status': authStatusCommand,
  authenticate: authenticateCommand,
  'refresh-credentials': refreshCredentialsCommand,
  logout: logoutCommand,
  'list-task-lists': listTaskListsCommand,
  'get-task-list': getTaskListCommand,
  'create-task-list': createTaskListCommand,
  'update-task-list': updateTaskListCommand,
  'delete-task-list': deleteTaskListCommand,
  'list-tasks': listTasksCommand,
  'get-task': getTaskCommand,
  'search-tasks': searchTasksCommand,
  'clear-completed-tasks': clearCompletedTasksCommand,
  'create-task': createTaskCommand,
  'update-task': updateTaskCommand,
  'move-task': moveTaskCommand,
  'delete-task': deleteTaskCommand,
  'mcp-list-tools': mcpListToolsCommand,
  'mcp-call-tool': mcpCallToolCommand,
  'mcp-list-resources': mcpListResourcesCommand,
  'mcp-read-resource': mcpReadResourceCommand,
  'parse-server-args': parseServerArgsCommand,
  'check-http-request': checkHttpRequestCommand,
  'run-cli': runCliHarnessCommand,
  clock,
  env,
  fs,
  gtasks,
  oauth,
};
