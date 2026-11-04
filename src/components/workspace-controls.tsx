"use client";

import { useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, ChevronDown, Plus, Settings, Trash2 } from "lucide-react";
import { useT } from "@/components/i18n-provider";
import { Modal, ModalBody, ModalFooter } from "@/components/modal";
import { placeMenu, usePopoverDismiss } from "@/components/popover-menu";
import { useToast } from "@/components/toast";
import { WorkspaceNameForm } from "@/components/workspace-name-form";
import { WorkspaceSwitcher, type WorkspaceOption } from "@/components/workspace-switcher";
import { Button, Card, FOCUS_RING, Input, SectionHeader, Spinner } from "@/components/ui";
import { cn } from "@/lib/utils";

interface DeletionPreview {
  name: string;
  projects: number;
  tasks: number;
  documents: number;
  otherMembers: number;
}

/**
 * Create and delete, shared by the sidebar menu and the Settings section.
 * Both talk to `/api/workspace`; the server checks ownership and the typed name.
 */
function useWorkspaceMutations() {
  const t = useT();
  const toast = useToast();
  const router = useRouter();

  async function create(name: string): Promise<"ok" | "taken" | "failed"> {
    try {
      const response = await fetch("/api/workspace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const data = (await response.json().catch(() => ({}))) as { code?: string };
      if (!response.ok) {
        if (response.status === 409 || data.code === "name_taken") return "taken";
        toast.error(t("workspace.createFailed"));
        return "failed";
      }
      router.push("/today");
      router.refresh();
      return "ok";
    } catch {
      toast.error(t("common.couldNotReach"));
      return "failed";
    }
  }

  async function loadPreview(): Promise<DeletionPreview | null> {
    try {
      const response = await fetch("/api/workspace");
      const data = (await response.json().catch(() => ({}))) as { preview?: DeletionPreview };
      if (!response.ok || !data.preview) {
        toast.error(t("workspace.previewFailed"));
        return null;
      }
      return data.preview;
    } catch {
      toast.error(t("common.couldNotReach"));
      return null;
    }
  }

  async function remove(name: string): Promise<"ok" | "mismatch" | "failed"> {
    try {
      const response = await fetch("/api/workspace", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const data = (await response.json().catch(() => ({}))) as { code?: string };
      if (!response.ok) {
        if (data.code === "name_mismatch") return "mismatch";
        toast.error(t("workspace.deleteFailed"));
        return "failed";
      }
      router.push("/today");
      router.refresh();
      return "ok";
    } catch {
      toast.error(t("common.couldNotReach"));
      return "failed";
    }
  }

  return { create, loadPreview, remove };
}

/** Opens the create and delete dialogs. The delete counts load from the click, not from render. */
function useWorkspaceDialogs() {
  const { create, loadPreview, remove } = useWorkspaceMutations();
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [preview, setPreview] = useState<DeletionPreview | null>(null);

  async function openDelete() {
    setPreview(null);
    setDeleting(true);
    const next = await loadPreview();
    if (!next) {
      setDeleting(false);
      return;
    }
    setPreview(next);
  }

  return {
    creating,
    openCreate: () => setCreating(true),
    closeCreate: () => setCreating(false),
    deleting,
    preview,
    openDelete,
    closeDelete: () => {
      setDeleting(false);
      setPreview(null);
    },
    create,
    remove,
  };
}

function CreateWorkspaceDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const { create } = useWorkspaceMutations();
  const id = useId();
  const errorId = useId();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (!open) return null;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const next = name.trim();
    if (!next || saving) return;
    setSaving(true);
    setError(null);
    const result = await create(next);
    setSaving(false);
    if (result === "taken") {
      setError(t("workspace.createNameTaken"));
      return;
    }
    if (result === "ok") onClose();
  }

  return (
    <Modal
      title={t("workspace.createTitle")}
      description={t("workspace.createHint")}
      onClose={onClose}
      className="max-w-md"
    >
      <form onSubmit={(event) => void submit(event)}>
        <ModalBody className="space-y-2">
          <label htmlFor={id} className="text-sm font-medium text-sand-800">
            {t("workspace.nameTitle")}
          </label>
          <Input
            id={id}
            data-autofocus
            value={name}
            maxLength={120}
            disabled={saving}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
          />
          {error ? (
            <p id={errorId} className="text-xs text-red-700">
              {error}
            </p>
          ) : null}
        </ModalBody>
        <ModalFooter>
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={saving || !name.trim()}>
            {saving ? (
              <>
                <Spinner inverse />
                {t("common.saving")}
              </>
            ) : (
              t("workspace.createSubmit")
            )}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}

function DeleteWorkspaceDialog({
  preview,
  onClose,
  remove,
}: {
  /** Null while the counts are still loading. The dialog only mounts once delete was asked for. */
  preview: DeletionPreview | null;
  onClose: () => void;
  remove: (name: string) => Promise<"ok" | "mismatch" | "failed">;
}) {
  const t = useT();
  const id = useId();
  const errorId = useId();
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const matches = preview !== null && typed.trim() === preview.name;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!preview || !matches || saving) return;
    setSaving(true);
    setError(null);
    const result = await remove(typed.trim());
    setSaving(false);
    if (result === "mismatch") {
      setError(t("workspace.deleteMismatch"));
      return;
    }
    if (result === "ok") onClose();
  }

  return (
    <Modal
      title={preview ? t("workspace.deleteTitle", { name: preview.name }) : t("workspace.delete")}
      description={t("workspace.deleteLead")}
      onClose={onClose}
      className="max-w-md"
    >
      <form onSubmit={(event) => void submit(event)}>
        <ModalBody className="space-y-3">
          {preview ? (
            <>
              <ul className="space-y-1 text-sm text-sand-700">
                <li>{t("workspace.deleteProjects", { count: preview.projects })}</li>
                <li>{t("workspace.deleteTasks", { count: preview.tasks })}</li>
                <li>{t("workspace.deleteDocuments", { count: preview.documents })}</li>
                <li>
                  {preview.otherMembers > 0
                    ? t("workspace.deleteOthers", { count: preview.otherMembers })
                    : t("workspace.deleteOnlyYou")}
                </li>
              </ul>
              <label htmlFor={id} className="block text-sm font-medium text-sand-800">
                {t("workspace.deleteTypeLabel", { name: preview.name })}
              </label>
              <Input
                id={id}
                data-autofocus
                value={typed}
                maxLength={120}
                disabled={saving}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : undefined}
                onChange={(event) => {
                  setTyped(event.target.value);
                  setError(null);
                }}
              />
              {error ? (
                <p id={errorId} className="text-xs text-red-700">
                  {error}
                </p>
              ) : null}
            </>
          ) : (
            <p className="flex items-center gap-2 text-sm text-sand-500">
              <Spinner />
              {t("common.loading")}
            </p>
          )}
        </ModalBody>
        <ModalFooter>
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="danger" disabled={saving || !matches}>
            {saving ? (
              <>
                <Spinner inverse />
                {t("common.saving")}
              </>
            ) : (
              t("workspace.deleteSubmit")
            )}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}

/**
 * The workspace name in the sidebar. Always a menu, even with one workspace:
 * switch, settings, create, and — for the owner — delete.
 */
export function WorkspaceMenu({
  currentId,
  currentName,
  workspaces,
  isOwner,
}: {
  currentId: string;
  currentName: string;
  workspaces: WorkspaceOption[];
  isOwner: boolean;
}) {
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const dialogs = useWorkspaceDialogs();

  function closeMenu(returnFocus = false) {
    const menu = menuRef.current;
    if (menu?.matches(":popover-open")) menu.hidePopover();
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  }

  function openMenu() {
    const menu = menuRef.current;
    const trigger = triggerRef.current;
    if (!menu || !trigger) return;
    if (!menu.matches(":popover-open")) menu.showPopover();
    placeMenu(trigger, menu, 220);
    setOpen(true);
  }

  usePopoverDismiss(open, triggerRef, menuRef, () => closeMenu(false), 220);

  async function choose(workspaceId: string) {
    if (workspaceId === currentId || switching) return;
    setSwitching(true);
    try {
      const response = await fetch("/api/me/workspace", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId }),
      });
      if (!response.ok) {
        toast.error(t("workspace.switchFailed"));
        return;
      }
      closeMenu(false);
      router.push("/today");
      router.refresh();
    } catch {
      toast.error(t("common.couldNotReach"));
    } finally {
      setSwitching(false);
    }
  }

  const itemClass = cn(
    "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-sand-800 hover:bg-sand-100",
    FOCUS_RING,
  );

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("workspace.menuLabel")}
        disabled={switching}
        onClick={() => (open ? closeMenu(false) : openMenu())}
        className={cn(
          "flex w-full min-w-0 items-center gap-1 rounded-lg text-left text-sm font-medium text-sand-900",
          FOCUS_RING,
        )}
      >
        <span className="truncate">{currentName}</span>
        <ChevronDown aria-hidden className="size-3.5 shrink-0 text-sand-400" />
      </button>
      <div
        ref={menuRef}
        popover="manual"
        role="menu"
        aria-label={t("workspace.menuLabel")}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            closeMenu(true);
          }
        }}
        className="inset-auto m-0 w-max max-w-[min(18rem,calc(100vw-1rem))] rounded-2xl border border-sand-200/80 bg-white p-1.5 text-sand-900 shadow-xl animate-dialog-in"
      >
        {workspaces.length > 1 ? (
          <ul className="mb-1 border-b border-sand-100 pb-1">
            {workspaces.map((workspace) => {
              const current = workspace.id === currentId;
              return (
                <li key={workspace.id}>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={switching}
                    onClick={() => void choose(workspace.id)}
                    className={itemClass}
                  >
                    <Check
                      aria-hidden
                      className={cn("size-3.5 shrink-0", current ? "text-brand-700" : "opacity-0")}
                    />
                    <span className="truncate">{workspace.name}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
        <Link
          href="/settings#workspace"
          role="menuitem"
          className={itemClass}
          onClick={() => closeMenu(false)}
        >
          <Settings aria-hidden className="size-3.5 shrink-0 text-sand-500" />
          {t("workspace.settingsLink")}
        </Link>
        <button
          type="button"
          role="menuitem"
          className={itemClass}
          onClick={() => {
            closeMenu(false);
            dialogs.openCreate();
          }}
        >
          <Plus aria-hidden className="size-3.5 shrink-0 text-sand-500" />
          {t("workspace.create")}
        </button>
        {isOwner ? (
          <button
            type="button"
            role="menuitem"
            className={cn(itemClass, "text-red-700 hover:bg-red-50")}
          onClick={() => {
            closeMenu(false);
            void dialogs.openDelete();
          }}
          >
            <Trash2 aria-hidden className="size-3.5 shrink-0" />
            {t("workspace.delete")}
          </button>
        ) : null}
      </div>
      {dialogs.creating ? (
        <CreateWorkspaceDialog open onClose={dialogs.closeCreate} />
      ) : null}
      {dialogs.deleting ? (
        <DeleteWorkspaceDialog
          preview={dialogs.preview}
          onClose={dialogs.closeDelete}
          remove={dialogs.remove}
        />
      ) : null}
    </>
  );
}

/**
 * Workspace management on Settings, above personal preferences. The sidebar
 * name is hidden on the phone rail, so this is where those actions always are.
 */
export function WorkspaceSection({
  name,
  currentId,
  workspaces,
  isAdmin,
  isOwner,
}: {
  name: string;
  currentId: string;
  workspaces: WorkspaceOption[];
  isAdmin: boolean;
  isOwner: boolean;
}) {
  const t = useT();
  const dialogs = useWorkspaceDialogs();

  return (
    <section id="workspace" className="scroll-mt-6 space-y-3">
      <SectionHeader title={t("workspace.sectionTitle")} description={t("workspace.sectionHint")} />
      {isAdmin ? (
        <WorkspaceNameForm key={name} name={name} embedded />
      ) : (
        <Card className="space-y-1 p-4">
          <p className="text-sm font-medium text-sand-900">{name}</p>
          <p className="text-xs text-sand-500">{t("workspace.renameAdminOnly")}</p>
        </Card>
      )}
      {workspaces.length > 1 ? (
        <WorkspaceSwitcher current={currentId} workspaces={workspaces} />
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" onClick={dialogs.openCreate}>
          <Plus aria-hidden className="size-4" />
          {t("workspace.create")}
        </Button>
        {isOwner ? (
          <Button type="button" variant="danger" onClick={() => void dialogs.openDelete()}>
            <Trash2 aria-hidden className="size-4" />
            {t("workspace.delete")}
          </Button>
        ) : null}
      </div>
      {dialogs.creating ? (
        <CreateWorkspaceDialog open onClose={dialogs.closeCreate} />
      ) : null}
      {dialogs.deleting ? (
        <DeleteWorkspaceDialog
          preview={dialogs.preview}
          onClose={dialogs.closeDelete}
          remove={dialogs.remove}
        />
      ) : null}
    </section>
  );
}
