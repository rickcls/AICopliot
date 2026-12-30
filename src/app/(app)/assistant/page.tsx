import { AssistantWorkspace } from "@/components/assistant/assistant-workspace";
import { withReports } from "@/lib/agent/report-service";
import { getThreadRun, getThreadRunStates } from "@/lib/agent/service";
import { PageHeader } from "@/components/ui";
import { getThread, listThreads } from "@/lib/assistant/service";
import { requireWorkspace } from "@/lib/auth-guard";
import { getCaptureProjectOptions } from "@/lib/capture/service";
import { getEnv } from "@/lib/env";
import { getT } from "@/lib/i18n/server";

export const dynamic = "force-dynamic";

/** The assistant. `?thread=` reopens one of the person's own conversations. */
export default async function AssistantPage({
  searchParams,
}: {
  searchParams: Promise<{ thread?: string }>;
}) {
  const access = await requireWorkspace();
  const { thread: threadId } = await searchParams;
  const [t, threads, thread, options] = await Promise.all([
    getT(),
    listThreads(access),
    threadId ? getThread(access, threadId) : Promise.resolve(null),
    getCaptureProjectOptions(access),
  ]);

  const [run, runStates, messages] = await Promise.all([
    thread ? getThreadRun(access, thread.id) : null,
    getThreadRunStates(access, threads.map((row) => row.id)),
    thread ? withReports(access, thread.id, thread.messages) : [],
  ]);

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title={t("assistant.title")} lead={t("assistant.lead")} />
      {/* The workspace keeps the web-search switch across thread changes.
          The conversation itself is keyed inside, so opening another one
          starts from that thread's messages. */}
      <AssistantWorkspace
        threads={threads.map((row) => ({ id: row.id, title: row.title, run: runStates.get(row.id) ?? null }))}
        run={run}
        threadId={thread?.id ?? null}
        messages={messages}
        projects={options.projects}
        colleagues={options.colleagues}
        webSearchAvailable={Boolean(getEnv().TAVILY_API_KEY)}
      />
    </div>
  );
}
