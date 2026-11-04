/**
 * Parent and subtask rules. One level only: a task that already has subtasks
 * cannot itself be nested, and a subtask cannot contain other tasks.
 *
 * Pure, so the list and the board can share the grouping without a query.
 */

export interface SubtaskNode {
  id: string;
  parentTaskId: string | null;
}

export type SubtaskRefusal =
  | "missing"
  | "self"
  | "other_project"
  | "parent_is_subtask"
  | "has_children";

/**
 * Top-level tasks, each with the tasks that belong to it.
 *
 * A subtask whose parent is not in `tasks` is promoted to the top level, so a
 * filter that hides the parent does not hide the work.
 */
export function nestSubtasks<T extends SubtaskNode>(
  tasks: readonly T[],
): Array<T & { subtasks: T[] }> {
  const ids = new Set(tasks.map((task) => task.id));
  const children = new Map<string, T[]>();
  for (const task of tasks) {
    const parentId = task.parentTaskId;
    if (!parentId || parentId === task.id || !ids.has(parentId)) continue;
    const list = children.get(parentId) ?? [];
    list.push(task);
    children.set(parentId, list);
  }
  return tasks
    .filter((task) => {
      const parentId = task.parentTaskId;
      return !parentId || parentId === task.id || !ids.has(parentId);
    })
    .map((task) => ({ ...task, subtasks: children.get(task.id) ?? [] }));
}

/**
 * Whether `parent` may contain `taskId`. `taskId` is null while the task is
 * still being created. `childCount` is how many tasks already belong to it.
 */
export function subtaskLinkError(input: {
  taskId: string | null;
  taskProjectId: string;
  childCount: number;
  parent: { id: string; projectId: string; parentTaskId: string | null } | null;
}): SubtaskRefusal | null {
  const { parent } = input;
  if (!parent) return "missing";
  if (input.taskId !== null && parent.id === input.taskId) return "self";
  if (parent.projectId !== input.taskProjectId) return "other_project";
  if (parent.parentTaskId) return "parent_is_subtask";
  if (input.childCount > 0) return "has_children";
  return null;
}
