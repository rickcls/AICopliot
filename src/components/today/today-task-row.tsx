"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CircleAlert } from "lucide-react";
import { useLocale, useT } from "@/components/i18n-provider";
import { PRIORITY_TONE, PriorityBadge } from "@/components/priority-badge";
import { PillDate, PillSelect } from "@/components/property-pill";
import { priorityOptions } from "@/components/task-field-options";
import { CheckInActions } from "@/components/today/check-in-actions";
import { CheckInStrip } from "@/components/today/check-in-strip";
import { useToast } from "@/components/toast";
import { DatePicker } from "@/components/date-picker";
import { Badge, FOCUS_RING, Input } from "@/components/ui";
import { intlLocale } from "@/lib/i18n/locales";
import { cn, formatDay } from "@/lib/utils";

export interface TodayRowTask {
  id: string;
  title: string;
  projectId: string;
  projectName: string;
  /** Set when this task belongs to a larger one. Today still lists it on its own. */
  parentTitle: string | null;
  priority: "low" | "medium" | "high" | "urgent";
  /** `YYYY-MM-DD`, so the row can change a date that is already set. */
  dueDate: string | null;
  /** Already formatted on the server, so the row cannot disagree with it. */
  dueLabel: string | null;
  overdue: boolean;
  blockedLabel: string | null;
  staleDays: number | null;
}

/**
 * One line per task on Today. The name opens editors for the name, the due
 * date, and the priority — each saved on its own through the task PATCH —
 * and a link still opens the task on its project. The note button writes a
 * progress note; the tick completes the task.
 */
export function TodayTaskRow({ task }: { task: TodayRowTask }) {
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [savingDue, setSavingDue] = useState(false);

  async function saveDue(value: string) {
    setSavingDue(true);
    try {
      const response = await fetch(`/api/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dueDate: value }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        toast.error(t("today.dueSetFailed"), data.error);
        return;
      }
      toast.success(t("today.dueSet"));
      // The task moves to the bucket its new date belongs in.
      router.refresh();
    } catch {
      toast.error(t("common.couldNotReach"));
    } finally {
      setSavingDue(false);
    }
  }

  return (
    <li>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-5 py-3 transition-colors hover:bg-sand-50/70 sm:flex-nowrap">
        <button
          type="button"
          aria-expanded={editing}
          aria-controls={`${ids}-edit`}
          aria-label={t("today.quickEdit", { title: task.title })}
          onClick={() => setEditing((current) => !current)}
          className={cn(
            // A phone gives the title the whole first line. Sharing that line
            // with the badges left about 90px, so each word wrapped onto its
            // own line. From `sm` the row has room to keep one line and truncate.
            "min-w-0 basis-full rounded text-left text-[15px] font-medium break-words text-sand-900 underline-offset-2 hover:underline sm:basis-0 sm:flex-1 sm:truncate",
            FOCUS_RING,
          )}
        >
          {task.title}
        </button>
        <PriorityBadge priority={task.priority} />
        {task.staleDays !== null ? (
          <Badge tone="warning">{t("today.staleBadge", { count: task.staleDays })}</Badge>
        ) : null}
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-sand-500 sm:shrink-0 sm:flex-nowrap">
          {task.blockedLabel ? (
            <span className="font-medium text-red-700">{task.blockedLabel}</span>
          ) : null}
          <span className="max-w-40 truncate">{task.projectName}</span>
          <Link
            href={`/projects/${task.projectId}/tasks?task=${task.id}`}
            className={cn(
              "shrink-0 rounded font-medium text-sand-700 underline-offset-2 hover:text-sand-900 hover:underline",
              FOCUS_RING,
            )}
          >
            {t("today.openTask")}
          </Link>
          {task.parentTitle ? (
            <span className="max-w-40 truncate">
              {t("tasks.subtasks.partOf", { title: task.parentTitle })}
            </span>
          ) : null}
          {task.dueLabel ? (
            // Overdue carries a glyph as well as red: the brand terracotta sits
            // close enough to red that colour alone would not say "late".
            <span
              className={cn(
                "inline-flex items-center gap-1 tabular-nums",
                task.overdue ? "font-medium text-red-700" : undefined,
              )}
            >
              {task.overdue ? <CircleAlert aria-hidden className="size-3.5" /> : null}
              {task.dueLabel}
            </span>
          ) : (
            // The chip is the calendar's trigger: pick a day and it is saved,
            // so there is no form to fill and submit.
            <DatePicker
              value=""
              clearable={false}
              disabled={savingDue}
              aria-label={t("today.setDueLabel", { title: task.title })}
              onValueChange={(date) => void saveDue(date)}
              className={cn(
                "rounded-full bg-amber-50 px-2.5 py-0.5 font-medium text-amber-800 ring-1 ring-amber-200/70 ring-inset transition-colors hover:bg-amber-100",
              )}
            >
              {t("today.noDueDate")}
            </DatePicker>
          )}
        </span>
        <CheckInActions
          taskId={task.id}
          title={task.title}
          open={open}
          onToggle={() => setOpen(!open)}
          controls={`${ids}-actions`}
        />
      </div>

      {editing ? (
        <TodayQuickEdit
          id={`${ids}-edit`}
          task={task}
        />
      ) : null}

      {open ? (
        <CheckInStrip
          id={`${ids}-actions`}
          taskId={task.id}
          allowSnooze={task.staleDays !== null}
          onSaved={() => setOpen(false)}
        />
      ) : null}
    </li>
  );
}

/** Name, due date, and priority, each saved as its own task PATCH. */
function TodayQuickEdit({ id, task }: { id: string; task: TodayRowTask }) {
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const locale = useLocale();
  const dateLocale = intlLocale(locale);
  const [title, setTitle] = useState(task.title);
  const [saving, setSaving] = useState(false);

  async function patch(body: Record<string, unknown>, failed: string) {
    setSaving(true);
    try {
      const response = await fetch(`/api/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        toast.error(failed, typeof data.error === "string" ? data.error : undefined);
        return;
      }
      router.refresh();
    } catch {
      toast.error(t("common.couldNotReach"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div id={id} className="grid gap-3 border-t border-sand-100 bg-sand-50/70 px-5 py-3 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-end">
      <label className="block min-w-0">
        <span className="mb-1 block text-xs font-medium text-sand-600">{t("tasks.fields.name")}</span>
        <Input
          value={title}
          maxLength={200}
          disabled={saving}
          onChange={(event) => setTitle(event.target.value)}
          onBlur={() => {
            const next = title.trim();
            if (!next || next === task.title) {
              setTitle(task.title);
              return;
            }
            void patch({ title: next }, t("tasks.row.saveFailed"));
          }}
          className="h-8"
        />
      </label>
      <div>
        <span className="mb-1 block text-xs font-medium text-sand-600">{t("tasks.fields.dueDate")}</span>
        <PillDate
          value={task.dueDate ?? ""}
          display={
            task.dueDate ? formatDay(`${task.dueDate}T00:00:00.000Z`, dateLocale) : t("tasks.fields.setDate")
          }
          disabled={saving}
          aria-label={t("today.setDueLabel", { title: task.title })}
          onValueChange={(date) => {
            if (date === (task.dueDate ?? "")) return;
            void patch({ dueDate: date }, t("today.dueSetFailed"));
          }}
        />
      </div>
      <div>
        <span className="mb-1 block text-xs font-medium text-sand-600">{t("tasks.fields.priority")}</span>
        <PillSelect
          aria-label={t("tasks.fields.priority")}
          tone={PRIORITY_TONE[task.priority]}
          value={task.priority}
          disabled={saving}
          options={[...priorityOptions(t)].reverse()}
          onValueChange={(priority) => {
            if (priority === task.priority) return;
            void patch({ priority }, t("tasks.row.saveFailed"));
          }}
        />
      </div>
    </div>
  );
}
