"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useT } from "@/components/i18n-provider";
import { useToast } from "@/components/toast";
import { Button, Card, Input, SectionHeader, Spinner } from "@/components/ui";

/**
 * The workspace's name, edited by an admin. It is saved on purpose — a
 * keystroke must not rename the workspace everyone else is looking at.
 */
export function WorkspaceNameForm({
  name,
  embedded = false,
}: {
  name: string;
  /** Inside the workspace section, which already has the heading. */
  embedded?: boolean;
}) {
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const id = useId();
  const errorId = useId();
  const [draft, setDraft] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const unchanged = draft.trim() === name;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const next = draft.trim();
    if (!next || next === name || saving) return;
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: next }),
      });
      const data = (await response.json().catch(() => ({}))) as { code?: string };
      if (!response.ok) {
        if (response.status === 409 || data.code === "name_taken") {
          setError(t("workspace.nameTaken"));
          return;
        }
        toast.error(t("workspace.renameFailed"));
        return;
      }
      toast.success(t("common.saved"));
      router.refresh();
    } catch {
      toast.error(t("common.couldNotReach"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-3">
      {embedded ? null : (
        <SectionHeader title={t("workspace.nameTitle")} description={t("workspace.nameHint")} />
      )}
      <Card className="p-4">
        <form onSubmit={(event) => void save(event)} className="space-y-2">
          <label htmlFor={id} className={embedded ? "text-sm font-medium text-sand-800" : "sr-only"}>
            {t("workspace.nameTitle")}
          </label>
          <div className="flex flex-wrap gap-2">
            <Input
              id={id}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                setError(null);
              }}
              maxLength={120}
              disabled={saving}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              className="h-9 min-w-0 flex-1 basis-60"
            />
            <Button type="submit" disabled={saving || unchanged || !draft.trim()}>
              {saving ? (
                <>
                  <Spinner inverse />
                  {t("common.saving")}
                </>
              ) : (
                t("workspace.nameSave")
              )}
            </Button>
          </div>
          {error ? (
            <p id={errorId} className="text-xs text-red-700">
              {error}
            </p>
          ) : null}
        </form>
      </Card>
    </section>
  );
}
