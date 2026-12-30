import { err, ok, type Result, type TaskId } from '../shared/types.ts';
import { MAX_CREATE_MANY_TASKS, MAX_TASK_TITLE_LENGTH, type OutlineItem, type Task, type TaskError } from './nouns.ts';
import { subtasksOf } from './queries.ts';

const findTask = (tasks: readonly Task[], taskId: TaskId): Result<Task, TaskError> => {
  const found = tasks.find((task) => task.id === taskId && task.deleted !== true);
  return found !== undefined ? ok(found) : err({ code: 'not_found', message: `Task not found: ${taskId}` });
};

/** Plans `tasks_move_tree` (D40): only a top-level task moves with its subtasks, which are returned in order. */
export const planMoveTree = (tasks: readonly Task[], taskId: TaskId): Result<readonly Task[], TaskError> => {
  const found = findTask(tasks, taskId);
  if (!found.ok) return found;
  if (found.value.parent !== undefined) {
    return err({ code: 'invalid_request', message: `Task ${taskId} is a subtask; use tasks_move to move it alone` });
  }
  return ok(subtasksOf(tasks, taskId));
};

/**
 * Plans `tasks_complete_tree` (D40): the open subtasks in order, then the task itself if open. Refused when
 * everything is already completed.
 */
export const planCompleteTree = (tasks: readonly Task[], taskId: TaskId): Result<readonly Task[], TaskError> => {
  const found = findTask(tasks, taskId);
  if (!found.ok) return found;
  const open = [...subtasksOf(tasks, taskId), found.value].filter((t) => t.status !== 'completed');
  if (open.length === 0) {
    return err({ code: 'invalid_request', message: `Task ${taskId} and its subtasks are already completed` });
  }
  return ok(open);
};

const BULLET_RE = /^(?:[-*•]\s+(?:\[[ xX]?\]\s+)?|\[[ xX]?\]\s+)/;

/**
 * Parses a `tasks_create_many` outline (D40): one task title per line, an indented line is a subtask of the
 * top-level line above it, a leading "- ", "* ", "• ", "[ ] ", or "- [ ] " is dropped, and blank lines are skipped.
 */
export const parseTaskOutline = (outline: string): Result<readonly OutlineItem[], TaskError> => {
  const items: { title: string; subtasks: string[] }[] = [];
  let count = 0;
  const lines = outline.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    if (line.trim().length === 0) continue;
    const indented = /^\s/.test(line);
    const title = line.trim().replace(BULLET_RE, '').trim();
    const where = `line ${index + 1}`;
    if (title.length === 0) return err({ code: 'invalid_request', message: `Outline ${where} has no title` });
    if (title.length > MAX_TASK_TITLE_LENGTH) {
      return err({
        code: 'invalid_request',
        message: `Outline ${where}: task title must be at most ${MAX_TASK_TITLE_LENGTH} characters`,
      });
    }
    count += 1;
    if (count > MAX_CREATE_MANY_TASKS) {
      return err({
        code: 'invalid_request',
        message: `Outline has more than ${MAX_CREATE_MANY_TASKS} tasks; split it into several calls`,
      });
    }
    if (indented) {
      const parent = items.at(-1);
      if (parent === undefined) {
        return err({ code: 'invalid_request', message: `Outline ${where} is indented but has no task above it` });
      }
      parent.subtasks.push(title);
    } else {
      items.push({ title, subtasks: [] });
    }
  }
  if (items.length === 0) return err({ code: 'invalid_request', message: 'Outline has no tasks' });
  return ok(items);
};
