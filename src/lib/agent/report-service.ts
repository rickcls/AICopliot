import "server-only";
import { checkReport, exportReport, parseReport, reportTitle } from "@/lib/agent/report";
import type { RunContext } from "@/lib/agent/advance";
import type { ReportView } from "@/lib/agent/view";
import { SourceRegistry, type PublicSource } from "@/lib/assistant/protocol";
import type { AssistantAccess, AssistantMessageView } from "@/lib/assistant/service";
import type { WorkspaceAccess } from "@/lib/auth-guard";
import { prisma } from "@/lib/db";
import { storeDocument } from "@/lib/documents/store";
import type { Translate } from "@/lib/i18n/translate";
import { getOrCreatePersonalProject } from "@/lib/pm/personal-project";
import { visibleProjectWhere } from "@/lib/pm/visibility";
import { getStorage } from "@/lib/storage";

/**
 * A finished job's report: what needs checking in it, and keeping it as a
 * document. Both are read from the run, which holds everything each label
 * pointed to; both are the person's own only.
 */

export class ReportError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 422,
  ) {
    super(message);
    this.name = "ReportError";
  }
}

function scope(access: WorkspaceAccess) {
  return { workspaceId: access.workspaceId, userId: access.userId };
}

/** The text a label stands for when checking a figure; null when it is no evidence. */
function evidenceText(registry: SourceRegistry): (label: string) => string | null {
  return (label) => {
    const source = registry.get(label);
    switch (source?.kind) {
      case "document":
      case "note":
      case "record":
        return source.content;
      case "task":
        return source.facts;
      case "web":
        return `${source.title}\n${source.text ?? source.excerpt}`;
      // A draft the job wrote: a sentence about it has somewhere to point, but
      // its own words prove no figure.
      case "draft":
        return "";
      default:
        return null;
    }
  };
}

interface RunRow {
  id: string;
  goal: string;
  registry: unknown;
  context: unknown;
  reportDocumentId: string | null;
}

const runSelect = { id: true, goal: true, registry: true, context: true, reportDocumentId: true, messageId: true } as const;

function reportView(run: RunRow, content: string): ReportView {
  const context = run.context as RunContext;
  return {
    runId: run.id,
    title: reportTitle(content, run.goal),
    marks: checkReport(parseReport(content), evidenceText(SourceRegistry.restore(run.registry)), [run.goal, context.today]),
    documentId: run.reportDocumentId,
  };
}

/** Marks which messages in a conversation are a job's report. */
export async function withReports(
  access: WorkspaceAccess,
  threadId: string,
  messages: AssistantMessageView[],
): Promise<AssistantMessageView[]> {
  const runs = await prisma.agentRun.findMany({
    where: { threadId, ...scope(access), messageId: { not: null } },
    select: runSelect,
  });
  const byMessage = new Map(runs.map((run) => [run.messageId, run]));
  return messages.map((message) => {
    const run = byMessage.get(message.id);
    return run ? { ...message, report: reportView(run, message.content) } : message;
  });
}

/**
 * Keeps a report as a document, once. It goes into the project the job was
 * about, else the person's own, and from then on it is a document like any
 * other: colleagues can read it, which the button says before it is pressed.
 */
export async function saveReport(
  access: AssistantAccess,
  runId: string,
  t: Translate,
  locale: "en" | "zh-Hant",
): Promise<{ documentId: string; created: boolean }> {
  const run = await prisma.agentRun.findFirst({ where: { id: runId, ...scope(access), state: "done" }, select: runSelect });
  if (!run?.messageId) throw new ReportError("Report not found", 404);
  if (run.reportDocumentId) return { documentId: run.reportDocumentId, created: false };

  const message = await prisma.assistantMessage.findFirst({
    where: { id: run.messageId, thread: scope(access) },
    select: { content: true, sources: true },
  });
  if (!message) throw new ReportError("Report not found", 404);

  const context = run.context as unknown as RunContext;
  const chosen = context.projectId
    ? await prisma.project.findFirst({
        where: { AND: [{ id: context.projectId }, visibleProjectWhere(access.workspaceId, access.userId)] },
        select: { id: true },
      })
    : null;
  const project = chosen ?? (await getOrCreatePersonalProject(access.workspaceId, access.user, locale));

  const view = reportView(run, message.content);
  const markdown = exportReport(message.content, message.sources as unknown as PublicSource[], view.marks, t);
  const name = view.title.replace(/[/\\:*?"<>|]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "report";
  const stored = await storeDocument({
    workspaceId: access.workspaceId,
    projectId: project.id,
    filename: `${name}.md`,
    mimeType: "text/markdown",
    buffer: Buffer.from(markdown, "utf8"),
  });
  if (!stored.ok) throw new ReportError(stored.error, 422);

  const { count } = await prisma.agentRun.updateMany({
    where: { id: run.id, ...scope(access), reportDocumentId: null },
    data: { reportDocumentId: stored.id },
  });
  if (count === 1) return { documentId: stored.id, created: true };

  // Two clicks raced: keep the first file and remove this one.
  const orphan = await prisma.document.findFirst({
    where: { id: stored.id, workspaceId: access.workspaceId },
    select: { storageKey: true },
  });
  await prisma.document.deleteMany({ where: { id: stored.id, workspaceId: access.workspaceId } });
  if (orphan) await getStorage().delete(orphan.storageKey).catch(() => undefined);
  const winner = await prisma.agentRun.findFirst({ where: { id: run.id, ...scope(access) }, select: { reportDocumentId: true } });
  if (!winner?.reportDocumentId) throw new ReportError("Report not found", 404);
  return { documentId: winner.reportDocumentId, created: false };
}
