"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Circle, RotateCcw, Search, Square } from "lucide-react";
import { BrandMark } from "@/components/brand-mark";
import { useT } from "@/components/i18n-provider";
import { Button, Card, ErrorState, Spinner } from "@/components/ui";
import type { AgentRunView } from "@/lib/agent/view";
import type { MessageKey } from "@/lib/i18n/translate";
import { cn } from "@/lib/utils";

const POLL_MS = 2000;

export function isRunLive(run: AgentRunView | null): boolean {
  return run !== null && (run.state === "queued" || run.state === "running");
}

/**
 * A background job while it runs, or after it stopped short: its plan, what it
 * has looked up, and Stop or Try again. A finished job shows its report as an
 * ordinary answer instead. Polls while the job is going; leaving the page does
 * not affect the job.
 */
export function RunCard({ run, onChange }: { run: AgentRunView; onChange: (run: AgentRunView) => void }) {
  const t = useT();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = isRunLive(run);
  const report = useRef(onChange);

  useEffect(() => {
    report.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (!live) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const response = await fetch(`/api/assistant/runs/${run.id}`).catch(() => null);
      const data = (await response?.json().catch(() => null)) as { run?: AgentRunView } | null;
      if (stopped) return;
      if (data?.run) report.current(data.run);
      timer = setTimeout(poll, POLL_MS);
    };
    timer = setTimeout(poll, POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [live, run.id]);

  async function act(action: "cancel" | "retry") {
    setPending(true);
    setError(null);
    const response = await fetch(`/api/assistant/runs/${run.id}/${action}`, { method: "POST" }).catch(() => null);
    const data = (await response?.json().catch(() => null)) as { run?: AgentRunView; error?: string } | null;
    if (data?.run) onChange(data.run);
    if (!response?.ok) setError(data?.error ?? t("common.couldNotReach"));
    setPending(false);
  }

  return (
    <div className="flex gap-3">
      <BrandMark className="mt-0.5 size-7" />
      <Card className="min-w-0 flex-1 space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="flex items-center gap-2 text-sm font-medium text-sand-900" aria-live="polite">
            {live ? <Spinner className="size-3.5" /> : null}
            {run.state === "queued"
              ? t("assistant.run.queued")
              : run.state === "running"
                ? t("assistant.run.running")
                : run.state === "cancelled"
                  ? t("assistant.run.stopped")
                  : t("assistant.run.failed")}
          </p>
          {live ? (
            <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={() => void act("cancel")}>
              <Square className="size-3" aria-hidden />
              {t("assistant.run.stop")}
            </Button>
          ) : run.state === "failed" ? (
            <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={() => void act("retry")}>
              <RotateCcw className="size-3.5" aria-hidden />
              {t("assistant.run.retry")}
            </Button>
          ) : null}
        </div>

        {run.state === "failed" && run.errorCode ? (
          <p className="text-sm text-red-700">{t(`assistant.run.error.${run.errorCode}` as MessageKey)}</p>
        ) : null}

        {run.plan.length > 0 ? (
          <ol className="space-y-1">
            {run.plan.map((item, index) => (
              <li key={index} className="flex items-start gap-2 text-sm">
                {item.done ? (
                  <Check className="mt-0.5 size-3.5 shrink-0 text-emerald-600" aria-hidden />
                ) : (
                  <Circle className="mt-0.5 size-3.5 shrink-0 text-sand-300" aria-hidden />
                )}
                <span className={cn(item.done ? "text-sand-500" : "text-sand-800")}>{item.text}</span>
              </li>
            ))}
          </ol>
        ) : live ? (
          <p className="text-sm text-sand-500">{t("assistant.run.planning")}</p>
        ) : null}

        {run.steps.length > 0 ? (
          <ul className="space-y-0.5 border-t border-sand-100 pt-2 text-xs text-sand-500">
            {run.steps.map((step, index) => (
              <li key={index}>
                <Search className="mr-1 inline size-3" aria-hidden />
                {t(`assistant.tool.${step.tool}` as MessageKey)}
                {step.input ? <span className="text-sand-400"> · {step.input}</span> : null}
                <span className="text-sand-400"> → {step.summary}</span>
              </li>
            ))}
          </ul>
        ) : null}

        {live ? (
          <p className="text-xs text-sand-400">
            {t("assistant.run.leave")} {t("assistant.run.stopHint")}
          </p>
        ) : null}
        {error ? <ErrorState message={error} /> : null}
      </Card>
    </div>
  );
}
