import type { Command } from '../command.ts';
import { authenticateTailscaleCommand, checkRequestSizeCommand, httpAccessStartupCommand } from './access.ts';
import {
  accessModeCommand,
  authenticateCommand,
  authStatusCommand,
  logoutCommand,
  refreshCredentialsCommand,
  resolveClientConfigCommand,
} from './auth.ts';
import { runCliHarnessCommand } from './cli.ts';
import { clock } from './clock.ts';
import { env } from './env.ts';
import { fs } from './fs.ts';
import { gtasks } from './gtasks.ts';
import { validateHttpRequestCommand } from './http.ts';
import { listTaskResourcesCommand, mcpCallToolCommand, mcpToolCatalogCommand, readTaskResourceCommand } from './mcp.ts';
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
  'access-mode': accessModeCommand,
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
  'mcp-tool-catalog': mcpToolCatalogCommand,
  'mcp-call-tool': mcpCallToolCommand,
  'list-task-resources': listTaskResourcesCommand,
  'read-task-resource': readTaskResourceCommand,
  'validate-http-request': validateHttpRequestCommand,
  'http-access-startup': httpAccessStartupCommand,
  'authenticate-tailscale': authenticateTailscaleCommand,
  'check-request-size': checkRequestSizeCommand,
  'run-cli': runCliHarnessCommand,
  clock,
  env,
  fs,
  gtasks,
  oauth,
};
