"use client";

import { useEffect, useRef, useState } from "react";
import {
  CalendarClock,
  ChevronRight,
  GitBranch,
  GripVertical,
  PanelRight,
  Timer,
} from "lucide-react";
import { useDateLocale, useT } from "@/components/i18n-provider";
import { DateField } from "@/components/date-picker";
import { PillSelect } from "@/components/property-pill";
import { assigneeOptions, priorityOptions } from "@/components/task-field-options";
import { Avatar, Badge, CHECKBOX, FOCUS_RING, Input } from "@/components/ui";
import { PriorityBadge } from "@/components/priority-badge";
import { toPartialPayload, type TaskDraft } from "@/components/task-form";
import {
  STATUS_DOT,
  isTaskOverdue,
  statusColorToken,
  toDateInput,
  type MemberOption,
  type TaskPriority,
  type TaskRow,
} from "@/components/task-types";
import { displayStatusLabel } from "@/lib/i18n/status-labels";
import { cn, formatDay } from "@/lib/utils";

export type ListEditField =
  | "title"
  | "assigneeId"
  | "priority"
  | "dueDate"
  | "estimatedHours";

/**
 * One list row. A click on the name opens the detail panel. A second click
 * quickly after edits the name in place, so double-click still works and does
 * not race the panel open. Other cells stay double-click to edit.
 */
export function TaskListRow({
  task,
  todayIso,
  members,
  selected,
  selectedCount,
  dragging,
  busy,
  nested = false,
  subtaskCount = 0,
  expanded = false,
  onToggleSubtasks,
  onToggleSelect,
  onOpen,
  onTaskChange,
  onError,
  onDragStart,
  onDragEnd,
}: {
  task: TaskRow;
  todayIso: string;
  members: MemberOption[];
  selected: boolean;
  selectedCount: number;
  dragging: boolean;
  busy: boolean;
  /** Indented under the task it belongs to. */
  nested?: boolean;
  subtaskCount?: number;
  expanded?: boolean;
  onToggleSubtasks?: () => void;
  onToggleSelect: (shiftKey: boolean) => void;
  onOpen: () => void;
  onTaskChange: (task: TaskRow) => void;
  onError: (message: string) => void;
  onDragStart: (event: React.DragEvent) => void;
  onDragEnd: () => void;
}) {
  const [editing, setEditing] = useState<ListEditField | null>(null);
  const [saving, setSaving] = useState(false);
  const [titleDraft, setTitleDraft] = useState(task.title);
  const [estimateDraft, setEstimateDraft] = useState(
    task.estimatedHours === null ? "" : String(task.estimatedHours),
  );
  const titleRef = useRef<HTMLInputElement>(null);
  const openTimer = useRef<number | null>(null);
  const estimateRef = useRef<HTMLInputElement>(null);

  const overdue = isTaskOverdue(task, todayIso);
  const t = useT();
  const dateLocale = useDateLocale();
  const rowTone = statusColorToken(task.status);
  const disabled = busy || saving;

  useEffect(() => {
    if (editing === "title") titleRef.current?.focus();
    if (editing === "estimatedHours") estimateRef.current?.focus();
  }, [editing]);

  useEffect(
    () => () => {
      if (openTimer.current !== null) window.clearTimeout(openTimer.current);
    },
    [],
  );

  function beginEdit(field: ListEditField) {
    if (disabled) return;
    if (field === "title") setTitleDraft(task.title);
    if (field === "estimatedHours") {
      setEstimateDraft(
        task.estimatedHours === null ? "" : String(task.estimatedHours),
      );
    }
    setEditing(field);
  }

  /** One click opens the panel. A second click before that fires edits the name. */
  function onTitleClick() {
    if (disabled || editing === "title") return;
    if (openTimer.current !== null) {
      window.clearTimeout(openTimer.current);
      openTimer.current = null;
      beginEdit("title");
      return;
    }
    openTimer.current = window.setTimeout(() => {
      openTimer.current = null;
      onOpen();
    }, 250);
  }

  async function save(patch: Partial<TaskDraft>) {
    setSaving(true);
    try {
      const response = await fetch(`/api/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(toPartialPayload(patch)),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        onError(data.error ?? t("tasks.row.saveFailed"));
        return false;
      }
      onTaskChange(data.task);
      return true;
    } catch {
      onError(t("common.couldNotReach"));
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function commitTitle() {
    const next = titleDraft.trim();
    setEditing(null);
    if (next === "" || next === task.title) {
      setTitleDraft(task.title);
      return;
    }
    await save({ title: next });
  }

  async function commitEstimate() {
    const current =
      task.estimatedHours === null ? "" : String(task.estimatedHours);
    setEditing(null);
    if (estimateDraft === current) return;
    await save({ estimatedHours: estimateDraft });
  }

  async function commitDue(value: string) {
    const current = toDateInput(task.dueDate);
    setEditing(null);
    if (value === current) return;
    await save({ dueDate: value });
  }

  async function commitAssignee(value: string) {
    setEditing(null);
    if (value === (task.assigneeId ?? "")) return;
    await save({ assigneeId: value });
  }

  async function commitPriority(value: TaskPriority) {
    setEditing(null);
    if (value === task.priority) return;
    await save({ priority: value });
  }

  function onEditKeyDown(
    event: React.KeyboardEvent,
    commit: () => void,
  ) {
    if (event.key === "Enter") {
      event.preventDefault();
      commit();
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setEditing(null);
      setTitleDraft(task.title);
      setEstimateDraft(
        task.estimatedHours === null ? "" : String(task.estimatedHours),
      );
    }
  }

  return (
    <tr
      aria-selected={selected}
      className={cn(
        "group transition-colors hover:bg-sand-50",
        disabled && "pointer-events-none opacity-60",
        dragging && "opacity-40",
        selected && "bg-sand-100 hover:bg-sand-100",
      )}
    >
      <td className="px-2 py-2.5">
        <input
          type="checkbox"
          checked={selected}
          aria-label={t("tasks.row.select", { title: task.title })}
          onChange={(event) =>
            onToggleSelect((event.nativeEvent as MouseEvent).shiftKey)
          }
          className={CHECKBOX}
        />
      </td>
      <td className="px-1 py-2.5">
        <button
          type="button"
          draggable={!disabled}
          aria-label={
            selected && selectedCount > 1
              ? t("tasks.row.dragMany", { count: selectedCount })
              : t("tasks.row.dragOne", { title: task.title })
          }
          title={
            selected && selectedCount > 1
              ? t("tasks.row.dragManyShort", { count: selectedCount })
              : t("tasks.row.dragShort")
          }
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          className={cn(
            "inline-flex size-7 cursor-grab items-center justify-center rounded-md text-sand-300 transition-colors hover:bg-sand-200/80 hover:text-sand-500 active:cursor-grabbing",
            FOCUS_RING,
          )}
        >
          <GripVertical className="size-3.5" aria-hidden />
        </button>
      </td>
      <th
        scope="row"
        className="px-2 py-2.5 text-left font-normal"
        title={t("tasks.row.doubleClick")}
        onDoubleClick={() => {
          if (openTimer.current !== null) {
            window.clearTimeout(openTimer.current);
            openTimer.current = null;
          }
          beginEdit("title");
        }}
      >
        <span className={cn("flex items-center gap-2.5", nested && "pl-6")}>
          {!nested && subtaskCount > 0 ? (
            <button
              type="button"
              aria-expanded={expanded}
              aria-label={
                expanded
                  ? t("tasks.subtasks.hide", { title: task.title })
                  : t("tasks.subtasks.show", { title: task.title, count: subtaskCount })
              }
              onClick={onToggleSubtasks}
              onDoubleClick={(event) => event.stopPropagation()}
              className={cn(
                "inline-flex h-7 shrink-0 items-center gap-0.5 rounded-md px-1 text-sand-400 hover:bg-sand-200/80 hover:text-sand-700",
                FOCUS_RING,
              )}
            >
              <ChevronRight
                aria-hidden
                className={cn("size-3.5 transition-transform", expanded && "rotate-90")}
              />
              <span className="text-xs tabular-nums text-sand-500">{subtaskCount}</span>
            </button>
          ) : nested ? null : (
            <span className="inline-block h-7 w-11 shrink-0" aria-hidden />
          )}
          <span
            aria-hidden
            className={cn("size-2 shrink-0 rounded-full", STATUS_DOT[rowTone])}
          />
          <span className="min-w-0 flex-1">
            {editing === "title" ? (
              <Input
                ref={titleRef}
                value={titleDraft}
                maxLength={200}
                aria-label={t("tasks.fields.name")}
                onChange={(event) => setTitleDraft(event.target.value)}
                onBlur={() => void commitTitle()}
                onKeyDown={(event) =>
                  onEditKeyDown(event, () => void commitTitle())
                }
                className="h-8 text-sm font-medium"
              />
            ) : (
              <>
                <button
                  type="button"
                  onClick={onTitleClick}
                  className={cn(
                    "block w-full truncate rounded text-left font-medium text-sand-900 underline-offset-2 hover:underline",
                    FOCUS_RING,
                  )}
                >
                  {task.title}
                </button>
                {task.description ? (
                  <span className="mt-0.5 block truncate text-xs text-sand-500">
                    {task.description}
                  </span>
                ) : null}
              </>
            )}
          </span>
          {nested && editing !== "title" ? (
            <span className="shrink-0 text-xs text-sand-500">
              {displayStatusLabel(task.status, t)}
            </span>
          ) : null}
          {editing !== "title" ? (
            <button
              type="button"
              onClick={onOpen}
              aria-label={t("tasks.row.openDetails", { title: task.title })}
              title={t("tasks.row.openDetailsShort")}
              className={cn(
                "inline-flex size-7 shrink-0 items-center justify-center rounded-md text-sand-400 transition-colors hover:bg-sand-200/80 hover:text-sand-700",
                FOCUS_RING,
              )}
            >
              <PanelRight className="size-3.5" aria-hidden />
            </button>
          ) : null}
          {task.dependencies.length > 0 && editing !== "title" ? (
            <Badge
              title={t("tasks.card.dependsOn", { count: task.dependencies.length })}
              className="shrink-0 gap-1 px-1.5 tabular-nums"
            >
              <GitBranch className="size-3" aria-hidden />
              {task.dependencies.length}
            </Badge>
          ) : null}
        </span>
      </th>
      <td
        className="cursor-default px-3 py-2.5"
        title={t("tasks.row.doubleClick")}
        onDoubleClick={() => beginEdit("assigneeId")}
      >
        {editing === "assigneeId" ? (
          <PillSelect
            defaultOpen
            aria-label={t("tasks.fields.assignee")}
            className="h-7 text-xs"
            value={task.assigneeId ?? ""}
            options={assigneeOptions(members, t)}
            onValueChange={(value) => void commitAssignee(value)}
            onLeave={() => setEditing(null)}
          />
        ) : task.assignee ? (
          <span className="flex items-center gap-2">
            <Avatar
              name={task.assignee.name}
              email={task.assignee.email}
              className="size-5"
            />
            <span className="min-w-0 truncate text-xs text-sand-600">
              {task.assignee.name ?? task.assignee.email}
            </span>
          </span>
        ) : (
          <span className="text-xs text-sand-400">{t("common.unassigned")}</span>
        )}
      </td>
      <td
        className="cursor-default px-3 py-2.5"
        title={t("tasks.row.doubleClick")}
        onDoubleClick={() => beginEdit("priority")}
      >
        {editing === "priority" ? (
          <PillSelect
            defaultOpen
            aria-label={t("tasks.fields.priority")}
            className="h-7 text-xs"
            value={task.priority}
            options={[...priorityOptions(t)].reverse()}
            onValueChange={(value) => void commitPriority(value as TaskPriority)}
            onLeave={() => setEditing(null)}
          />
        ) : (
          <PriorityBadge priority={task.priority} />
        )}
      </td>
      <td
        className={cn(
          "cursor-default px-3 py-2.5 text-xs whitespace-nowrap",
          overdue ? "font-medium text-red-700" : "text-sand-600",
        )}
        title={t("tasks.row.doubleClick")}
        onDoubleClick={() => beginEdit("dueDate")}
      >
        {editing === "dueDate" ? (
          <DateField
            defaultOpen
            aria-label={t("tasks.fields.dueDate")}
            value={toDateInput(task.dueDate)}
            todayIso={todayIso}
            onValueChange={(value) => void commitDue(value)}
            onLeave={() => setEditing(null)}
            className="h-8 text-xs"
          />
        ) : task.dueDate ? (
          <span className="inline-flex items-center gap-1.5">
            <CalendarClock className="size-3.5 shrink-0" aria-hidden />
            {formatDay(task.dueDate, dateLocale)}
            {overdue ? ` · ${t("tasks.fields.overdue")}` : ""}
          </span>
        ) : (
          <span className="text-sand-300">—</span>
        )}
      </td>
      <td
        className="cursor-default px-4 py-2.5 text-right text-xs whitespace-nowrap text-sand-600 tabular-nums"
        title={t("tasks.row.doubleClick")}
        onDoubleClick={() => beginEdit("estimatedHours")}
      >
        {editing === "estimatedHours" ? (
          <Input
            ref={estimateRef}
            type="number"
            min={0}
            step="0.5"
            aria-label={t("tasks.row.estimateHours")}
            value={estimateDraft}
            onChange={(event) => setEstimateDraft(event.target.value)}
            onBlur={() => void commitEstimate()}
            onKeyDown={(event) =>
              onEditKeyDown(event, () => void commitEstimate())
            }
            className="ml-auto h-8 w-20 max-w-none text-xs"
          />
        ) : task.estimatedHours === null ? (
          <span className="text-sand-300">—</span>
        ) : (
          <span className="inline-flex items-center justify-end gap-1.5">
            <Timer className="size-3.5" aria-hidden />
            {t("common.hours", { hours: task.estimatedHours })}
          </span>
        )}
      </td>
    </tr>
  );
}
