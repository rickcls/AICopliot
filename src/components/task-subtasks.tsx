"use client";

import { useState } from "react";
import { useT } from "@/components/i18n-provider";
import { Button, Input, Spinner } from "@/components/ui";
import type { TaskRow } from "@/components/task-types";

/**
 * The smaller tasks that belong to this one. They are real tasks, shown here
 * and under the parent in the list, rather than as another stack of blockers.
 */
export function TaskSubtasks({
  task,
  allTasks,
  onCreated,
  onOpenTask,
  onError,
}: {
  task: TaskRow;
  allTasks: TaskRow[];
  onCreated: (task: TaskRow) => void;
  onOpenTask: (taskId: string) => void;
  onError: (message: string | null) => void;
}) {
  const t = useT();
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const children = allTasks.filter((other) => other.parentTaskId === task.id);
  const parent = task.parentTaskId
    ? allTasks.find((other) => other.id === task.parentTaskId)
    : undefined;

  async function add(event: React.FormEvent) {
    event.preventDefault();
    const name = title.trim();
    if (!name || busy) return;
    setBusy(true);
    onError(null);
    try {
      const response = await fetch(`/api/projects/${task.projectId}/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: name, parentTaskId: task.id }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        onError(data.error ?? t("tasks.subtasks.addFailed"));
        return;
      }
      onCreated(data.task);
      setTitle("");
    } catch {
      onError(t("common.couldNotReach"));
    } finally {
      setBusy(false);
    }
  }

  if (parent) {
    return (
      <p className="text-xs text-sand-600">
        <button
          type="button"
          className="hover:underline"
          onClick={() => onOpenTask(parent.id)}
        >
          {t("tasks.subtasks.partOf", { title: parent.title })}
        </button>
      </p>
    );
  }

  return (
    <div className="space-y-2">
      {children.length === 0 ? (
        <p className="text-xs text-sand-500">{t("tasks.subtasks.none")}</p>
      ) : (
        <ul className="space-y-1">
          {children.map((child) => (
            <li key={child.id}>
              <button
                type="button"
                className="flex w-full min-w-0 items-center gap-1.5 text-left text-xs hover:underline"
                onClick={() => onOpenTask(child.id)}
              >
                <span
                  aria-hidden
                  className={
                    child.status.category === "done"
                      ? "size-1.5 shrink-0 rounded-full bg-emerald-500"
                      : "size-1.5 shrink-0 rounded-full bg-amber-500"
                  }
                />
                <span className="truncate">{child.title}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={(event) => void add(event)} className="flex gap-2">
        <Input
          value={title}
          maxLength={200}
          disabled={busy}
          placeholder={t("tasks.subtasks.placeholder")}
          aria-label={t("tasks.subtasks.add")}
          onChange={(event) => setTitle(event.target.value)}
          className="h-8 min-w-0 flex-1 text-xs"
        />
        <Button type="submit" size="sm" variant="secondary" disabled={busy || !title.trim()}>
          {busy ? <Spinner /> : t("tasks.subtasks.add")}
        </Button>
      </form>
    </div>
  );
}
