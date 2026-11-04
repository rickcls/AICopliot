"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronRight,
  Columns3,
  LayoutGrid,
  List,
  Plus,
  Trash2,
} from "lucide-react";
import {
  Button,
  CHECKBOX,
  Card,
  EmptyState,
  ErrorState,
  FOCUS_RING,
  FilterChip,
  Input,
  SectionHeader,
  Segment,
  SegmentedControl,
  Select,
} from "@/components/ui";
import { useConfirm } from "@/components/confirm-dialog";
import { useT } from "@/components/i18n-provider";
import { useToast } from "@/components/toast";
import { TaskCard } from "@/components/task-card";
import { TaskDetail } from "@/components/task-detail";
import { TaskForm, type TaskDraft, emptyDraft } from "@/components/task-form";
import type { FillSummary } from "@/components/task-fill-client";
import { TaskFilterBar } from "@/components/task-filter-bar";
import { TaskListRow } from "@/components/task-list-row";
import { nestSubtasks } from "@/lib/pm/subtasks";
import {
  STATUS_DOT,
  STATUS_PILL,
  statusColorToken,
  type MemberOption,
  type MilestoneOption,
  type ProjectDocumentOption,
  type ProjectOption,
  type TaskRow,
  type TaskStatusCategory,
  type TaskStatusOption,
} from "@/components/task-types";
import {
  EMPTY_TASK_FILTER,
  isTaskFilterActive,
  matchesTaskQuickFilter,
  taskMatches,
  TASK_QUICK_FILTERS,
  type TaskFilter,
  type TaskQuickFilter,
} from "@/lib/pm/filters";
import { displayStatusLabel } from "@/lib/i18n/status-labels";
import { cn } from "@/lib/utils";

export type { TaskRow } from "@/components/task-types";

type TaskView = "board" | "list";
type StatusFilter = "all" | string;

/**
 * Tailwind needs the full class names in source — dynamic `grid-cols-${n}` is
 * purged, so the map is the only safe way to size the board to the columns.
 */
const BOARD_GRID: Record<number, string> = {
  1: "xl:grid-cols-1",
  2: "xl:grid-cols-2",
  3: "xl:grid-cols-3",
  4: "xl:grid-cols-4",
  5: "xl:grid-cols-5",
  6: "xl:grid-cols-6",
  7: "xl:grid-cols-7",
  8: "xl:grid-cols-8",
};

/**
 * Kanban board + list over project-scoped statuses.
 *
 * Columns are `ProjectTaskStatus` rows — users can create and delete them.
 * Category (open | blocked | done) is what overdue and completion key off;
 * the label is free text.
 *
 * Drag-and-drop uses native HTML5 drag events. The status dropdown in the
 * detail panel remains the keyboard path. List rows drag from a grip handle
 * so click-to-open does not fight the drag.
 */
export function TaskBoard({
  projectId,
  initialTasks,
  initialStatuses,
  members,
  milestones,
  initialDocuments,
  currentUserId,
  initialOpenTaskId = null,
  initialQuickFilter = null,
  nowIso,
  timeline,
  projects,
}: {
  projectId: string;
  initialTasks: TaskRow[];
  initialStatuses: TaskStatusOption[];
  members: MemberOption[];
  milestones: MilestoneOption[];
  /** The project's documents, for linking to tasks. Uploads join this list. */
  initialDocuments: ProjectDocumentOption[];
  currentUserId: string;
  initialOpenTaskId?: string | null;
  /** From `?filter=`, so an Overview card can land on the rows it counted. */
  initialQuickFilter?: TaskQuickFilter | null;
  /**
   * The viewer's day anchor from the server (`getViewerToday`): UTC midnight of
   * their local date. From the server, like the timeline's, because overdue
   * computed from the client clock at hydration could disagree with the server
   * render across midnight — and the browser's UTC day is not the viewer's.
   */
  nowIso: string;
  /** Whether the project draws a timeline (delivery tools on), which is what a start date is for. */
  timeline: boolean;
  /** Projects the viewer sees, this one included — where a task can be moved. */
  projects: ProjectOption[];
}) {
  const [tasks, setTasks] = useState(initialTasks);
  const [statuses, setStatuses] = useState(initialStatuses);
  const [draft, setDraft] = useState<TaskDraft | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [documents, setDocuments] = useState(initialDocuments);
  // A fill the detail panel ran before handing the task to the form.
  const [draftFill, setDraftFill] = useState<FillSummary | null>(null);
  // A dashboard link arrives as ?task=. Ignore an id this project does not
  // have so a stale link does not open an empty panel.
  const [openTaskId, setOpenTaskId] = useState<string | null>(() =>
    initialOpenTaskId && initialTasks.some((task) => task.id === initialOpenTaskId)
      ? initialOpenTaskId
      : null,
  );
  const [saving, setSaving] = useState(false);
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());
  const [draggingIds, setDraggingIds] = useState<string[]>([]);
  const [dragOverStatusId, setDragOverStatusId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [view, setView] = useState<TaskView>("board");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [filter, setFilter] = useState<TaskFilter>(() => ({
    ...EMPTY_TASK_FILTER,
    quick: initialQuickFilter,
  }));
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(
    () => new Set(),
  );
  const [expandedParents, setExpandedParents] = useState<Set<string>>(
    () => new Set(),
  );
  const [statusesOpen, setStatusesOpen] = useState(false);
  const [newStatusLabel, setNewStatusLabel] = useState("");
  const [newStatusCategory, setNewStatusCategory] =
    useState<TaskStatusCategory>("open");
  const [creatingStatus, setCreatingStatus] = useState(false);
  const [statusBusyId, setStatusBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const statusesMenuRef = useRef<HTMLDivElement>(null);
  const lastSelectedIdRef = useRef<string | null>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const confirm = useConfirm();
  const toast = useToast();
  const t = useT();
  const statusLabel = (status: TaskStatusOption) => displayStatusLabel(status, t);

  useEffect(() => {
    if (!statusesOpen) return;
    function onPointerDown(event: MouseEvent) {
      if (
        statusesMenuRef.current &&
        !statusesMenuRef.current.contains(event.target as Node)
      ) {
        setStatusesOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setStatusesOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [statusesOpen]);

  const openTask = tasks.find((task) => task.id === openTaskId) ?? null;
  const defaultStatusId =
    statuses.find((status) => status.isDefault)?.id ??
    statuses[0]?.id ??
    "";

  const filterContext = useMemo(
    () => ({ now: new Date(nowIso), currentUserId }),
    [nowIso, currentUserId],
  );
  const filterActive = isTaskFilterActive(filter);
  // Both views draw from this, so switching Board/List keeps the same rows.
  const matchingTasks = filterActive
    ? tasks.filter((task) => taskMatches(task, filter, filterContext))
    : tasks;
  const quickCounts = Object.fromEntries(
    TASK_QUICK_FILTERS.map((quick) => [
      quick,
      tasks.filter((task) => matchesTaskQuickFilter(task, quick, filterContext))
        .length,
    ]),
  ) as Record<TaskQuickFilter, number>;

  const nestedTasks = nestSubtasks(matchingTasks);
  const taskGroups = (
    statusFilter === "all"
      ? statuses
      : statuses.filter((status) => status.id === statusFilter)
  ).map((status) => {
    const parents = nestedTasks.filter((task) => task.statusId === status.id);
    if (statusFilter === "all") return { status, tasks: parents };
    // A status filter that hides the parent would hide its subtasks with it.
    // Those that match the filter are shown on their own.
    const shown = new Set(parents.flatMap((parent) => [parent.id, ...parent.subtasks.map((child) => child.id)]));
    const promoted = matchingTasks
      .filter((task) => task.statusId === status.id && !shown.has(task.id))
      .map((task) => ({ ...task, subtasks: [] }));
    return { status, tasks: [...parents, ...promoted] };
  });

  function toggleParent(taskId: string) {
    setExpandedParents((previous) => {
      const next = new Set(previous);
      if (!next.delete(taskId)) next.add(taskId);
      return next;
    });
  }

  function toggleGroup(statusId: string) {
    setCollapsedGroups((previous) => {
      const next = new Set(previous);
      if (!next.delete(statusId)) next.add(statusId);
      return next;
    });
  }

  function upsert(task: TaskRow) {
    setTasks((previous) =>
      previous.some((item) => item.id === task.id)
        ? previous.map((item) => (item.id === task.id ? task : item))
        : [...previous, task],
    );
  }

  function upsertStatus(status: TaskStatusOption) {
    setStatuses((previous) => {
      const without = previous.filter((item) => item.id !== status.id);
      const next = [...without, status].sort(
        (a, b) => a.position - b.position,
      );
      return status.isDefault
        ? next.map((item) =>
            item.id === status.id ? item : { ...item, isDefault: false },
          )
        : next;
    });
  }

  async function saveDraft(payload: Record<string, unknown>) {
    setSaving(true);
    setError(null);
    try {
      const editing = editingId !== null;
      const response = await fetch(
        editing ? `/api/tasks/${editingId}` : `/api/projects/${projectId}/tasks`,
        {
          method: editing ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(data.error ?? t("tasks.board.saveFailed"));
        return;
      }
      upsert(data.task);
      setDraft(null);
      setEditingId(null);
      setDraftFill(null);
    } catch {
      setError(t("common.couldNotReach"));
    } finally {
      setSaving(false);
    }
  }

  async function changeStatus(task: TaskRow, statusId: string) {
    await moveTasks([task.id], statusId);
  }

  async function moveTasks(taskIds: string[], statusId: string) {
    const nextStatus = statuses.find((status) => status.id === statusId);
    if (!nextStatus) return;

    const movers = tasks.filter(
      (task) => taskIds.includes(task.id) && task.statusId !== statusId,
    );
    if (movers.length === 0) return;

    const previousById = new Map(movers.map((task) => [task.id, task]));
    const moverIds = new Set(movers.map((task) => task.id));

    setTasks((current) =>
      current.map((item) =>
        moverIds.has(item.id)
          ? { ...item, statusId, status: nextStatus }
          : item,
      ),
    );
    setBusyIds(moverIds);
    setError(null);

    const failures: string[] = [];
    const succeeded: TaskRow[] = [];
    await Promise.all(
      movers.map(async (task) => {
        try {
          const response = await fetch(`/api/tasks/${task.id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ statusId }),
          });
          const data = await response.json().catch(() => ({}));
          if (!response.ok || !data.task) {
            failures.push(task.id);
            return;
          }
          succeeded.push(data.task);
        } catch {
          failures.push(task.id);
        }
      }),
    );

    if (succeeded.length > 0) {
      const byId = new Map(succeeded.map((task) => [task.id, task]));
      setTasks((current) =>
        current.map((item) => byId.get(item.id) ?? item),
      );
    }

    if (failures.length > 0) {
      setTasks((current) =>
        current.map((item) =>
          failures.includes(item.id)
            ? (previousById.get(item.id) ?? item)
            : item,
        ),
      );
      setError(
        failures.length === movers.length
          ? t("tasks.board.moveFailedAll")
          : t("tasks.board.moveFailedSome", { failed: failures.length, total: movers.length }),
      );
    }

    setBusyIds(new Set());
  }

  /**
   * Files tasks in another project, in one request so dependencies between
   * the tasks moved together survive. The confirmation names what stays
   * behind, counted from the board's rows: milestones, requirement links, and
   * dependencies on tasks that are not moving with them.
   */
  async function moveToProject(taskIds: string[], targetProjectId: string) {
    const project = projects.find((item) => item.id === targetProjectId);
    const targets = tasks.filter((task) => taskIds.includes(task.id));
    if (!project || targetProjectId === projectId || targets.length === 0) return;

    const moving = new Set(targets.map((task) => task.id));
    const milestoneCount = targets.filter((task) => task.milestoneId).length;
    const requirementCount = targets.reduce(
      (sum, task) => sum + task.requirementLinks.length,
      0,
    );
    const dependencyCount = tasks.reduce(
      (sum, task) =>
        sum +
        task.dependencies.filter(
          (dependency) => moving.has(task.id) !== moving.has(dependency.dependsOnTaskId),
        ).length,
      0,
    );
    const clears = [
      milestoneCount ? t("tasks.move.milestones", { count: milestoneCount }) : null,
      dependencyCount ? t("tasks.move.dependencies", { count: dependencyCount }) : null,
      requirementCount ? t("tasks.move.requirements", { count: requirementCount }) : null,
    ].filter((line): line is string => line !== null);

    const confirmed = await confirm({
      title:
        targets.length === 1
          ? t("tasks.move.titleOne", { title: targets[0].title, project: project.name })
          : t("tasks.move.titleMany", { count: targets.length, project: project.name }),
      body: (
        <div className="space-y-2">
          <p>{t("tasks.move.keeps")}</p>
          {clears.length > 0 ? (
            <div>
              <p className="font-medium text-amber-800">{t("tasks.move.clears")}</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {clears.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ),
      confirmLabel: t("tasks.move.confirm"),
    });
    if (!confirmed) return;

    setBusyIds(moving);
    setError(null);
    try {
      const response = await fetch("/api/tasks/move", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskIds: [...moving], projectId: targetProjectId }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(data.error ?? t("tasks.move.failed"));
        return;
      }
      setTasks((previous) =>
        previous
          .filter((item) => !moving.has(item.id))
          .map((item) => ({
            ...item,
            dependencies: item.dependencies.filter(
              (dependency) => !moving.has(dependency.dependsOnTaskId),
            ),
          })),
      );
      setSelectedIds((previous) => {
        const next = new Set(previous);
        for (const id of moving) next.delete(id);
        return next;
      });
      if (openTaskId && moving.has(openTaskId)) setOpenTaskId(null);
      toast.success(
        targets.length === 1
          ? t("tasks.move.movedOne", { title: targets[0].title, project: project.name })
          : t("tasks.move.movedMany", { count: targets.length, project: project.name }),
        data.fellBack
          ? t("tasks.move.fellBack", { count: data.fellBack, project: project.name })
          : undefined,
      );
    } catch {
      setError(t("common.couldNotReach"));
    } finally {
      setBusyIds(new Set());
    }
  }

  async function deleteTask(task: TaskRow) {
    await deleteTasks([task.id]);
  }

  async function deleteTasks(taskIds: string[]) {
    const targets = tasks.filter((task) => taskIds.includes(task.id));
    if (targets.length === 0) return;

    const blocks = tasks.filter((item) =>
      item.dependencies.some((d) => taskIds.includes(d.dependsOnTaskId)),
    ).length;

    const confirmed = await confirm({
      title:
        targets.length === 1
          ? t("tasks.board.deleteOneTitle", { title: targets[0].title })
          : t("tasks.board.deleteManyTitle", { count: targets.length }),
      body: blocks ? (
        <p className="font-medium text-red-700">
          {targets.length === 1
            ? t("tasks.board.dependentsOfOne", { count: blocks })
            : t("tasks.board.dependentsOfMany", { count: blocks })}
        </p>
      ) : undefined,
      confirmLabel:
        targets.length === 1 ? t("tasks.board.deleteTask") : t("tasks.board.deleteTasks"),
      tone: "danger",
    });
    if (!confirmed) return;

    const targetIds = new Set(targets.map((task) => task.id));
    setBusyIds(targetIds);
    setError(null);

    const deleted: string[] = [];
    const failures: string[] = [];
    await Promise.all(
      targets.map(async (task) => {
        try {
          const response = await fetch(`/api/tasks/${task.id}`, {
            method: "DELETE",
          });
          if (!response.ok) {
            failures.push(task.id);
            return;
          }
          deleted.push(task.id);
        } catch {
          failures.push(task.id);
        }
      }),
    );

    if (deleted.length > 0) {
      const deletedSet = new Set(deleted);
      setTasks((previous) =>
        previous
          .filter((item) => !deletedSet.has(item.id))
          .map((item) => ({
            ...item,
            dependencies: item.dependencies.filter(
              (d) => !deletedSet.has(d.dependsOnTaskId),
            ),
          })),
      );
      setSelectedIds((previous) => {
        const next = new Set(previous);
        for (const id of deleted) next.delete(id);
        return next;
      });
      if (openTaskId && deletedSet.has(openTaskId)) setOpenTaskId(null);
      toast.success(
        deleted.length === 1
          ? t("tasks.board.deletedOne", {
              title: targets.find((task) => task.id === deleted[0])?.title ?? "",
            })
          : t("tasks.board.deletedMany", { count: deleted.length }),
      );
    }

    if (failures.length > 0) {
      setError(
        failures.length === targets.length
          ? t("tasks.board.deleteFailedAll")
          : t("tasks.board.deleteFailedSome", { failed: failures.length, total: targets.length }),
      );
    }

    setBusyIds(new Set());
  }

  async function createStatus() {
    const label = newStatusLabel.trim();
    if (!label || creatingStatus) return;
    setCreatingStatus(true);
    setError(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/task-statuses`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label,
          category: newStatusCategory,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(data.error ?? t("tasks.board.statusCreateFailed"));
        return;
      }
      upsertStatus(data.status);
      setNewStatusLabel("");
      setNewStatusCategory("open");
      toast.success(t("tasks.board.statusAdded", { label: data.status.label }));
    } catch {
      setError(t("common.couldNotReach"));
    } finally {
      setCreatingStatus(false);
    }
  }

  async function removeStatus(status: TaskStatusOption) {
    const taskCount = tasks.filter((task) => task.statusId === status.id).length;
    if (taskCount > 0) {
      setError(
        t("tasks.board.statusHasTasks", { count: taskCount, label: statusLabel(status) }),
      );
      return;
    }

    const confirmed = await confirm({
      title: t("tasks.board.removeStatusTitle", { label: statusLabel(status) }),
      body: <p>{t("tasks.board.removeStatusBody")}</p>,
      confirmLabel: t("tasks.board.removeStatus"),
      tone: "danger",
    });
    if (!confirmed) return;

    setStatusBusyId(status.id);
    setError(null);
    try {
      const response = await fetch(`/api/task-statuses/${status.id}`, {
        method: "DELETE",
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(data.error ?? t("tasks.board.statusRemoveFailed"));
        return;
      }
      setStatuses((previous) => previous.filter((item) => item.id !== status.id));
      if (statusFilter === status.id) setStatusFilter("all");
      toast.success(t("tasks.board.statusRemoved", { label: statusLabel(status) }));
    } catch {
      setError(t("common.couldNotReach"));
    } finally {
      setStatusBusyId(null);
    }
  }

  function handleDrop(statusId: string, transferred: string) {
    setDragOverStatusId(null);
    const fromTransfer = transferred
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);
    const ids = fromTransfer.length > 0 ? fromTransfer : draggingIds;
    setDraggingIds([]);
    if (ids.length > 0) void moveTasks(ids, statusId);
  }

  function groupDropHandlers(statusId: string) {
    return {
      onDragOver: (event: React.DragEvent) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        if (dragOverStatusId !== statusId) setDragOverStatusId(statusId);
      },
      onDragLeave: (event: React.DragEvent<HTMLElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) {
          setDragOverStatusId(null);
        }
      },
      onDrop: (event: React.DragEvent) => {
        event.preventDefault();
        handleDrop(statusId, event.dataTransfer.getData("text/plain"));
      },
    };
  }

  const visibleTaskIds = taskGroups.flatMap((group) =>
    group.tasks.map((task) => task.id),
  );
  const allVisibleSelected =
    visibleTaskIds.length > 0 &&
    visibleTaskIds.every((id) => selectedIds.has(id));
  const someVisibleSelected = visibleTaskIds.some((id) => selectedIds.has(id));

  useEffect(() => {
    if (!selectAllRef.current) return;
    selectAllRef.current.indeterminate =
      someVisibleSelected && !allVisibleSelected;
  }, [someVisibleSelected, allVisibleSelected]);

  function toggleSelect(taskId: string, shiftKey: boolean) {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (shiftKey && lastSelectedIdRef.current) {
        const start = visibleTaskIds.indexOf(lastSelectedIdRef.current);
        const end = visibleTaskIds.indexOf(taskId);
        if (start >= 0 && end >= 0) {
          const [from, to] = start < end ? [start, end] : [end, start];
          for (let index = from; index <= to; index += 1) {
            next.add(visibleTaskIds[index]);
          }
          return next;
        }
      }
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
    lastSelectedIdRef.current = taskId;
  }

  function toggleSelectAll() {
    setSelectedIds((previous) => {
      if (allVisibleSelected) {
        const next = new Set(previous);
        for (const id of visibleTaskIds) next.delete(id);
        return next;
      }
      const next = new Set(previous);
      for (const id of visibleTaskIds) next.add(id);
      return next;
    });
  }

  function clearSelection() {
    setSelectedIds(new Set());
    lastSelectedIdRef.current = null;
  }

  function openCreate(statusId: string = defaultStatusId) {
    if (!statusId) return;
    setEditingId(null);
    setDraftFill(null);
    setDraft(emptyDraft(statusId, currentUserId));
  }

  /** An upload made from a task joins the project list every picker reads. */
  function upsertDocument(document: ProjectDocumentOption) {
    setDocuments((current) =>
      current.some((item) => item.id === document.id)
        ? current.map((item) => (item.id === document.id ? document : item))
        : [document, ...current],
    );
  }

  return (
    <div className="space-y-4">
      <SectionHeader
        title={view === "board" ? t("tasks.board.boardTitle") : t("tasks.board.listTitle")}
        description={`${t("tasks.count", { count: tasks.length })} · ${
          view === "board" ? t("tasks.board.boardHint") : t("tasks.board.listHint")
        }`}
      >
        <div className="flex flex-wrap items-center gap-2">
          {/* One segmented control for view + status columns. Statuses used to
              be a separate bordered Button beside List, which read as a second
              view toggle competing with Board/List rather than a column
              manager for the same statuses the board already shows. */}
          <div ref={statusesMenuRef} className="relative">
            <SegmentedControl label={t("tasks.board.viewLabel")}>
              <Segment
                pressed={view === "board" && !statusesOpen}
                onClick={() => {
                  setView("board");
                  setStatusesOpen(false);
                  clearSelection();
                }}
                className="h-8 px-2.5"
              >
                <LayoutGrid className="size-3.5" aria-hidden />
                {t("tasks.board.board")}
              </Segment>
              <Segment
                pressed={view === "list" && !statusesOpen}
                onClick={() => {
                  setView("list");
                  setStatusesOpen(false);
                }}
                className="h-8 px-2.5"
              >
                <List className="size-3.5" aria-hidden />
                {t("tasks.board.list")}
              </Segment>
              <Segment
                aria-expanded={statusesOpen}
                aria-haspopup="dialog"
                pressed={statusesOpen}
                onClick={() => setStatusesOpen((open) => !open)}
                className="h-8 px-2.5"
              >
                <Columns3 className="size-3.5" aria-hidden />
                {t("tasks.board.statuses")}
              </Segment>
            </SegmentedControl>
            {statusesOpen ? (
              <div
                role="dialog"
                aria-label={t("tasks.board.manageStatuses")}
                className="absolute right-0 z-20 mt-2 w-80 rounded-2xl border border-sand-200/80 bg-white p-3 shadow-xl"
              >
                <p className="px-1 text-xs text-sand-500">
                  {t("tasks.board.statusesHelp")}
                </p>
                <ul className="mt-2 max-h-56 space-y-0.5 overflow-y-auto">
                  {statuses.map((status) => {
                    const tone = statusColorToken(status);
                    const taskCount = tasks.filter(
                      (task) => task.statusId === status.id,
                    ).length;
                    return (
                      <li
                        key={status.id}
                        className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-sand-50"
                      >
                        <span
                          aria-hidden
                          className={cn("size-1.5 rounded-full", STATUS_DOT[tone])}
                        />
                        <span className="min-w-0 flex-1 truncate text-sm text-sand-800">
                          {statusLabel(status)}
                          <span className="ml-1.5 text-xs text-sand-400">
                            {t(`statusCategory.${status.category}`)}
                            {taskCount > 0 ? ` · ${taskCount}` : ""}
                          </span>
                        </span>
                        <button
                          type="button"
                          disabled={statusBusyId === status.id}
                          aria-label={t("tasks.board.removeStatusLabel", { label: statusLabel(status) })}
                          onClick={() => void removeStatus(status)}
                          className={cn(
                            "inline-flex size-7 items-center justify-center rounded-md text-sand-400 transition-colors hover:bg-red-50 hover:text-red-700 disabled:opacity-50",
                            FOCUS_RING,
                          )}
                        >
                          <Trash2 className="size-3.5" aria-hidden />
                        </button>
                      </li>
                    );
                  })}
                </ul>
                <form
                  className="mt-2 space-y-2 border-t border-sand-100 pt-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void createStatus();
                  }}
                >
                  <Input
                    value={newStatusLabel}
                    onChange={(event) => setNewStatusLabel(event.target.value)}
                    placeholder={t("tasks.board.newStatusName")}
                    maxLength={40}
                    disabled={creatingStatus}
                    aria-label={t("tasks.board.newStatusName")}
                    className="h-8 text-sm"
                  />
                  <div className="flex gap-2">
                    <Select
                      value={newStatusCategory}
                      onChange={(event) =>
                        setNewStatusCategory(
                          event.target.value as TaskStatusCategory,
                        )
                      }
                      disabled={creatingStatus}
                      aria-label={t("tasks.board.statusCategory")}
                      className="h-8 flex-1 text-xs"
                    >
                      <option value="open">{t("statusCategory.open")}</option>
                      <option value="blocked">{t("statusCategory.blocked")}</option>
                      <option value="done">{t("statusCategory.done")}</option>
                    </Select>
                    <Button
                      type="submit"
                      size="sm"
                      disabled={creatingStatus || newStatusLabel.trim() === ""}
                    >
                      <Plus className="size-3.5" aria-hidden />
                      {t("common.add")}
                    </Button>
                  </div>
                </form>
              </div>
            ) : null}
          </div>

          <Button type="button" onClick={() => openCreate()} disabled={!defaultStatusId}>
            <Plus className="size-4" aria-hidden />
            {t("tasks.board.newTask")}
          </Button>
        </div>
      </SectionHeader>

      {error ? <ErrorState message={error} /> : null}

      {tasks.length > 0 ? (
        <TaskFilterBar
          filter={filter}
          onChange={(next) => {
            setFilter(next);
            clearSelection();
          }}
          counts={quickCounts}
          milestones={milestones}
          shown={matchingTasks.length}
          total={tasks.length}
        />
      ) : null}

      {tasks.length === 0 ? (
        <EmptyState
          title={t("tasks.board.emptyTitle")}
          description={t("tasks.board.emptyBody")}
          action={
            <Button
              type="button"
              onClick={() => openCreate()}
              disabled={!defaultStatusId}
            >
              {t("tasks.board.createFirst")}
            </Button>
          }
        />
      ) : filterActive && matchingTasks.length === 0 ? (
        <EmptyState
          title={t("tasks.board.noMatchTitle")}
          description={t("tasks.board.noMatchBody")}
          action={
            <Button
              type="button"
              variant="secondary"
              onClick={() => setFilter(EMPTY_TASK_FILTER)}
            >
              {t("tasks.board.clearFilters")}
            </Button>
          }
        />
      ) : view === "board" ? (
        <div
          className={cn(
            "grid grid-cols-1 gap-3 sm:grid-cols-2",
            BOARD_GRID[Math.min(statuses.length, 8)] ?? "xl:grid-cols-5",
          )}
        >
          {statuses.map((status) => {
            const columnTasks = nestedTasks.filter(
              (task) => task.statusId === status.id,
            );
            const isTarget = dragOverStatusId === status.id;
            const tone = statusColorToken(status);

            return (
              <section
                key={status.id}
                aria-label={statusLabel(status)}
                {...groupDropHandlers(status.id)}
                className={cn(
                  // A tinted lane: the page itself is sand-50, so a sand-50
                  // column used to have no edge at all.
                  "flex min-h-40 flex-col rounded-2xl border border-transparent bg-sand-100/70 p-2 transition-colors",
                  isTarget && "border-brand-300 border-dashed bg-brand-50/60",
                )}
              >
                <div className="flex items-center justify-between gap-2 px-1.5 pt-0.5 pb-2">
                  <h3 className="flex min-w-0 items-center gap-1.5 text-xs font-semibold tracking-wide text-sand-600 uppercase">
                    <span
                      aria-hidden
                      className={cn("size-1.5 shrink-0 rounded-full", STATUS_DOT[tone])}
                    />
                    <span className="truncate">{statusLabel(status)}</span>
                  </h3>
                  <span className="rounded-full bg-white px-1.5 text-xs text-sand-500 tabular-nums">
                    {columnTasks.length}
                  </span>
                </div>

                <div className="flex-1 space-y-2">
                  {columnTasks.map((task) => (
                    <TaskCard
                      key={task.id}
                      task={task}
                      subtasks={task.subtasks}
                      todayIso={nowIso}
                      dragging={draggingIds.includes(task.id)}
                      busy={busyIds.has(task.id)}
                      onOpen={() => setOpenTaskId(task.id)}
                      onOpenSubtask={setOpenTaskId}
                      onDragStart={() => setDraggingIds([task.id])}
                      onDragEnd={() => {
                        setDraggingIds([]);
                        setDragOverStatusId(null);
                      }}
                    />
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => openCreate(status.id)}
                  className={cn(
                    "mt-2 flex w-full items-center justify-center gap-1 rounded-xl py-1.5 text-xs font-medium text-sand-500 transition-colors hover:bg-white hover:text-sand-900",
                    FOCUS_RING,
                  )}
                >
                  <Plus className="size-3.5" aria-hidden />
                  {t("common.add")}
                </button>
              </section>
            );
          })}
        </div>
      ) : (
        <Card className="overflow-hidden">
          <div
            role="group"
            aria-label={t("tasks.board.filterByStatus")}
            className="flex flex-wrap items-center gap-1.5 border-b border-sand-200 bg-sand-50/60 px-3 py-2.5"
          >
            <FilterChip
              pressed={statusFilter === "all"}
              count={matchingTasks.length}
              onClick={() => setStatusFilter("all")}
            >
              {t("common.all")}
            </FilterChip>
            {statuses.map((status) => {
              const count = matchingTasks.filter(
                (task) => task.statusId === status.id,
              ).length;
              const selected = statusFilter === status.id;
              const tone = statusColorToken(status);

              return (
                <FilterChip
                  key={status.id}
                  pressed={selected}
                  count={count}
                  onClick={() => setStatusFilter(status.id)}
                >
                  <span
                    aria-hidden
                    className={cn("size-1.5 rounded-full", STATUS_DOT[tone])}
                  />
                  {statusLabel(status)}
                </FilterChip>
              );
            })}
          </div>

          {selectedIds.size > 0 ? (
            <div className="flex flex-wrap items-center gap-2 border-b border-sand-200 bg-sand-100 px-3 py-2">
              <span className="text-xs font-medium text-sand-700">
                {t("tasks.board.selected", { count: selectedIds.size })}
              </span>
              <Select
                aria-label={t("tasks.board.moveSelected")}
                className="h-8 text-xs"
                defaultValue=""
                disabled={busyIds.size > 0}
                onChange={(event) => {
                  const statusId = event.target.value;
                  event.target.value = "";
                  if (!statusId) return;
                  void moveTasks([...selectedIds], statusId);
                }}
              >
                <option value="" disabled>
                  {t("tasks.board.moveTo")}
                </option>
                {statuses.map((status) => (
                  <option key={status.id} value={status.id}>
                    {statusLabel(status)}
                  </option>
                ))}
              </Select>
              {projects.length > 1 ? (
                <Select
                  aria-label={t("tasks.board.moveSelectedToProject")}
                  className="h-8 text-xs"
                  defaultValue=""
                  disabled={busyIds.size > 0}
                  onChange={(event) => {
                    const target = event.target.value;
                    event.target.value = "";
                    if (!target) return;
                    void moveToProject([...selectedIds], target);
                  }}
                >
                  <option value="" disabled>
                    {t("tasks.board.moveToProject")}
                  </option>
                  {projects
                    .filter((project) => project.id !== projectId)
                    .map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                </Select>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="danger"
                disabled={busyIds.size > 0}
                onClick={() => void deleteTasks([...selectedIds])}
              >
                {t("common.delete")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={clearSelection}
              >
                {t("common.clear")}
              </Button>
            </div>
          ) : null}

          {taskGroups.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-sm font-medium text-sand-900">
                {t("tasks.board.noStatuses")}
              </p>
              <p className="mt-1 text-xs text-sand-500">
                {t("tasks.board.noStatusesBody")}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[800px] table-fixed border-collapse text-left text-sm">
                <thead className="border-b border-sand-200 bg-sand-50 text-xs text-sand-500">
                  <tr>
                    <th scope="col" className="w-10 px-2 py-2.5">
                      <span className="sr-only">{t("tasks.board.selectColumn")}</span>
                      <input
                        ref={selectAllRef}
                        type="checkbox"
                        checked={allVisibleSelected}
                        onChange={toggleSelectAll}
                        aria-label={t("tasks.board.selectAll")}
                        className={CHECKBOX}
                      />
                    </th>
                    <th scope="col" className="w-8 px-1 py-2.5">
                      <span className="sr-only">{t("tasks.board.dragColumn")}</span>
                    </th>
                    <th scope="col" className="px-2 py-2.5 font-medium">
                      {t("tasks.board.taskColumn")}
                    </th>
                    <th scope="col" className="w-40 px-3 py-2.5 font-medium">
                      {t("tasks.board.assigneeColumn")}
                    </th>
                    <th scope="col" className="w-28 px-3 py-2.5 font-medium">
                      {t("tasks.board.priorityColumn")}
                    </th>
                    <th scope="col" className="w-32 px-3 py-2.5 font-medium">
                      {t("tasks.board.dueColumn")}
                    </th>
                    <th
                      scope="col"
                      className="w-24 px-4 py-2.5 text-right font-medium"
                    >
                      {t("tasks.board.estimateColumn")}
                    </th>
                  </tr>
                </thead>

                {taskGroups.map((group) => {
                  const collapsed = collapsedGroups.has(group.status.id);
                  const isTarget = dragOverStatusId === group.status.id;
                  const tone = statusColorToken(group.status);

                  return (
                    <tbody
                      key={group.status.id}
                      {...groupDropHandlers(group.status.id)}
                      className={cn(
                        "divide-y divide-sand-100 border-b border-sand-200 last:border-b-0",
                        isTarget &&
                          "bg-brand-50/60 outline outline-dashed outline-brand-300 -outline-offset-2",
                      )}
                    >
                      <tr className="bg-sand-50/70">
                        <th
                          scope="colgroup"
                          colSpan={7}
                          className="px-2.5 py-1.5 text-left font-normal"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              aria-expanded={!collapsed}
                              onClick={() => toggleGroup(group.status.id)}
                              className={cn(
                                "inline-flex items-center gap-2 rounded-md px-1.5 py-1 transition-colors hover:bg-sand-200/70",
                                FOCUS_RING,
                              )}
                            >
                              <ChevronRight
                                aria-hidden
                                className={cn(
                                  "size-3.5 shrink-0 text-sand-400 transition-transform",
                                  !collapsed && "rotate-90",
                                )}
                              />
                              <span
                                className={cn(
                                  "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset",
                                  STATUS_PILL[tone],
                                )}
                              >
                                <span
                                  aria-hidden
                                  className={cn("size-1.5 rounded-full", STATUS_DOT[tone])}
                                />
                                {statusLabel(group.status)}
                              </span>
                              <span className="text-xs text-sand-500 tabular-nums">
                                {group.tasks.length}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openCreate(group.status.id)}
                              className={cn(
                                "inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-sand-500 transition-colors hover:bg-sand-200/70 hover:text-sand-900",
                                FOCUS_RING,
                              )}
                            >
                              <Plus className="size-3.5" aria-hidden />
                              {t("common.add")}
                            </button>
                          </div>
                        </th>
                      </tr>

                      {collapsed
                        ? null
                        : group.tasks.map((task) => (
                            <Fragment key={task.id}>
                            <TaskListRow
                              task={task}
                              todayIso={nowIso}
                              members={members}
                              selected={selectedIds.has(task.id)}
                              selectedCount={selectedIds.size}
                              dragging={draggingIds.includes(task.id)}
                              busy={busyIds.has(task.id)}
                              subtaskCount={task.subtasks.length}
                              expanded={expandedParents.has(task.id)}
                              onToggleSubtasks={() => toggleParent(task.id)}
                              onToggleSelect={(shiftKey) =>
                                toggleSelect(task.id, shiftKey)
                              }
                              onOpen={() => setOpenTaskId(task.id)}
                              onTaskChange={upsert}
                              onError={setError}
                              onDragStart={(event) => {
                                event.stopPropagation();
                                const ids =
                                  selectedIds.has(task.id) &&
                                  selectedIds.size > 1
                                    ? [...selectedIds]
                                    : [task.id];
                                event.dataTransfer.effectAllowed = "move";
                                event.dataTransfer.setData(
                                  "text/plain",
                                  ids.join(","),
                                );
                                setDraggingIds(ids);
                              }}
                              onDragEnd={() => {
                                setDraggingIds([]);
                                setDragOverStatusId(null);
                              }}
                            />
                            {expandedParents.has(task.id)
                              ? task.subtasks.map((child) => (
                                  <TaskListRow
                                    key={child.id}
                                    task={child}
                                    todayIso={nowIso}
                                    members={members}
                                    selected={selectedIds.has(child.id)}
                                    selectedCount={selectedIds.size}
                                    dragging={draggingIds.includes(child.id)}
                                    busy={busyIds.has(child.id)}
                                    nested
                                    onToggleSelect={(shiftKey) =>
                                      toggleSelect(child.id, shiftKey)
                                    }
                                    onOpen={() => setOpenTaskId(child.id)}
                                    onTaskChange={upsert}
                                    onError={setError}
                                    onDragStart={(event) => {
                                      event.stopPropagation();
                                      event.dataTransfer.effectAllowed = "move";
                                      event.dataTransfer.setData("text/plain", child.id);
                                      setDraggingIds([child.id]);
                                    }}
                                    onDragEnd={() => {
                                      setDraggingIds([]);
                                      setDragOverStatusId(null);
                                    }}
                                  />
                                ))
                              : null}
                            </Fragment>
                          ))}

                      {!collapsed && group.tasks.length === 0 ? (
                        <tr>
                          <td
                            colSpan={7}
                            className="px-4 py-6 text-center text-xs text-sand-400"
                          >
                            {t("tasks.board.dropHere")}
                          </td>
                        </tr>
                      ) : null}
                    </tbody>
                  );
                })}
              </table>
            </div>
          )}
        </Card>
      )}

      {draft ? (
        <TaskForm
          projectId={projectId}
          draft={draft}
          statuses={statuses}
          members={members}
          milestones={milestones}
          documents={documents}
          linkedRequirementIds={
            tasks
              .find((task) => task.id === editingId)
              ?.requirementLinks.map((link) => link.requirement.id) ?? []
          }
          initialFill={draftFill}
          saving={saving}
          editing={editingId !== null}
          timeline={timeline}
          todayIso={nowIso}
          onChange={setDraft}
          onDocumentChange={upsertDocument}
          onCancel={() => {
            setDraft(null);
            setEditingId(null);
            setDraftFill(null);
          }}
          onSubmit={saveDraft}
        />
      ) : null}

      {openTask ? (
        <TaskDetail
          key={openTask.id}
          task={openTask}
          todayIso={nowIso}
          allTasks={tasks}
          statuses={statuses}
          members={members}
          milestones={milestones}
          documents={documents}
          currentUserId={currentUserId}
          busy={busyIds.has(openTask.id)}
          onClose={() => setOpenTaskId(null)}
          onExpand={(nextDraft, fill) => {
            setEditingId(openTask.id);
            setDraftFill(fill ?? null);
            setDraft(nextDraft);
            setOpenTaskId(null);
          }}
          onDocumentChange={upsertDocument}
          onDelete={() => void deleteTask(openTask)}
          projects={projects}
          onMove={(target) => void moveToProject([openTask.id], target)}
          onTaskChange={upsert}
          onError={setError}
          onOpenTask={setOpenTaskId}
          timeline={timeline}
        />
      ) : null}
    </div>
  );
}
