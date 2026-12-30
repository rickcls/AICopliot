import Link from "next/link";
import { Badge, Card, FOCUS_RING_INSET } from "@/components/ui";
import type { AgentRunState } from "@/lib/agent/view";
import { getT } from "@/lib/i18n/server";
import { cn } from "@/lib/utils";

const BADGE = {
  queued: { key: "assistant.run.badge.running", tone: "info" },
  running: { key: "assistant.run.badge.running", tone: "info" },
  waiting: { key: "assistant.run.badge.running", tone: "info" },
  done: { key: "assistant.run.badge.done", tone: "success" },
  failed: { key: "assistant.run.badge.failed", tone: "danger" },
  cancelled: { key: "assistant.run.badge.cancelled", tone: "neutral" },
} as const;

/** Jobs handed to the assistant that are running, or ended in the last day. */
export async function JobsLine({
  jobs,
}: {
  jobs: { id: string; threadId: string; goal: string; state: AgentRunState }[];
}) {
  if (jobs.length === 0) return null;
  const t = await getT();

  return (
    <section aria-label={t("assistant.run.todayTitle")} className="mb-6">
      <p className="mb-2 text-xs font-semibold tracking-wide text-sand-500 uppercase">{t("assistant.run.todayTitle")}</p>
      <Card className="overflow-hidden">
        <ul className="divide-y divide-sand-100">
          {jobs.map((job) => (
            <li key={job.id}>
              <Link
                href={`/assistant?thread=${job.threadId}`}
                className={cn("flex items-center gap-2 px-4 py-2 text-sm hover:bg-sand-50", FOCUS_RING_INSET)}
              >
                <Badge tone={BADGE[job.state].tone}>{t(BADGE[job.state].key)}</Badge>
                <span className="truncate text-sand-800">{job.goal}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}
