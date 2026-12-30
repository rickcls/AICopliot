import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { breakLines, splitParts } from "@/lib/agent/parts";
import type { AgentToolName } from "@/lib/agent/prompt";
import type { RecordKind } from "@/lib/assistant/protocol";
import type { ToolContext, ToolOutcome } from "@/lib/assistant/tools";
import { prisma } from "@/lib/db";
import { documentName } from "@/lib/documents/name";
import { getEnv } from "@/lib/env";
import { officialRecordWhere } from "@/lib/pm/rules";
import { visibleProjectWhere } from "@/lib/pm/visibility";
import { getProjectGroundingContext, type ProjectSourceKind } from "@/lib/rag/project-context";

/**
 * The tools only a background job has: reading a whole file, a whole web page,
 * and a project's official records. A turn answered while the person waits
 * has no room for any of them. All are read-only, and each re-checks what the
 * person may see, because a label says only that something was listed earlier.
 */

export interface AgentToolContext extends ToolContext {
  /** The web-search switch for this job. */
  webSearch: boolean;
  fetch?: typeof fetch;
}

const LISTED_FILES = 40;
const MAX_PAGE_CHARS = 40_000;
const RECENT_NOTE_DAYS = 14;
const RECENT_NOTES = 20;
const MAX_NOTE_CHARS = 600;
const EXTRACT_TIMEOUT_MS = 35_000;
const TAVILY_EXTRACT_URL = "https://api.tavily.com/extract";
/** Words that make the project snapshot list every kind of record. */
const STATUS_QUESTION =
  "project progress status: every task, milestone, risk, dependency and requirement; blocked, done, overdue, due this week. 進度狀態";

const RECORD_PREFIX: Record<Exclude<ProjectSourceKind, "task" | "note">, { prefix: string; record: RecordKind; heading: string }> = {
  project_snapshot: { prefix: "X", record: "summary", heading: "PROJECT SUMMARY" },
  milestone: { prefix: "M", record: "milestone", heading: "MILESTONE" },
  risk: { prefix: "R", record: "risk", heading: "RISK" },
  requirement: { prefix: "Q", record: "requirement", heading: "APPROVED REQUIREMENT" },
  dependency: { prefix: "K", record: "dependency", heading: "DEPENDENCY" },
};

const inputs = {
  list_documents: z.object({
    project: z.string().trim().max(12).optional(),
    query: z.string().trim().max(200).optional(),
  }),
  read_document: z.object({
    file: z.string().trim().min(1).max(12),
    part: z.coerce.number().int().min(1).max(500).catch(1),
  }),
  project_status: z.object({ project: z.string().trim().min(1).max(12) }),
  read_page: z.object({
    page: z.string().trim().min(1).max(12),
    part: z.coerce.number().int().min(1).max(50).catch(1),
  }),
} satisfies Record<AgentToolName, z.ZodType>;

/** Which files this job may see: the attached ones, else the chosen project's, else every visible one. */
function fileScope(ctx: AgentToolContext, projectId: string | null): Prisma.DocumentWhereInput {
  const { workspaceId, userId } = ctx.access;
  if (ctx.scope.documentIds.length > 0) return { id: { in: ctx.scope.documentIds } };
  if (projectId) return { projectId };
  return { OR: [{ projectId: null }, { project: visibleProjectWhere(workspaceId, userId) }] };
}

async function listDocuments(ctx: AgentToolContext, input: z.infer<typeof inputs.list_documents>): Promise<ToolOutcome> {
  const labelled = input.project ? ctx.registry.get(input.project) : undefined;
  const projectId = ctx.scope.projectId ?? (labelled?.kind === "project" ? labelled.projectId : null);
  const words = (input.query?.split(/[\s,，、]+/) ?? []).filter(Boolean).slice(0, 8);
  const documents = await prisma.document.findMany({
    where: {
      workspaceId: ctx.access.workspaceId,
      status: "ready",
      ...fileScope(ctx, projectId),
      ...(words.length
        ? {
            AND: [
              {
                OR: words.flatMap((word) => {
                  const match = { contains: word, mode: "insensitive" as const };
                  return [{ originalFilename: match }, { title: match }, { summary: match }];
                }),
              },
            ],
          }
        : {}),
    },
    orderBy: { createdAt: "desc" },
    take: LISTED_FILES + 1,
    select: {
      id: true,
      originalFilename: true,
      title: true,
      summary: true,
      chunkCount: true,
      createdAt: true,
      project: { select: { name: true } },
    },
  });
  if (documents.length === 0) return { text: "No files found.", summary: "0" };

  const lines = documents.slice(0, LISTED_FILES).map((document) => {
    const name = documentName(document);
    const source = ctx.registry.add("F", `file:${document.id}`, (label) => ({
      label,
      kind: "file" as const,
      documentId: document.id,
      name,
      projectName: document.project?.name ?? null,
    }));
    return [
      `[${source.label}] ${name}`,
      `project ${document.project?.name ?? "none"}`,
      `uploaded ${document.createdAt.toISOString().slice(0, 10)}`,
      `${document.chunkCount} passages`,
      document.summary ? document.summary.replace(/\s+/g, " ").slice(0, 160) : null,
    ]
      .filter(Boolean)
      .join(" | ");
  });
  if (documents.length > LISTED_FILES) lines.push("(More files not listed: use \"query\" or \"project\" to narrow.)");
  return { text: lines.join("\n"), summary: String(Math.min(documents.length, LISTED_FILES)) };
}

async function readDocument(ctx: AgentToolContext, input: z.infer<typeof inputs.read_document>): Promise<ToolOutcome> {
  const listed = ctx.registry.get(input.file);
  if (listed?.kind !== "file" && listed?.kind !== "document") {
    return { text: `Unknown file label ${input.file}. Call list_documents first.`, summary: "unknown" };
  }
  const { workspaceId } = ctx.access;
  const document = await prisma.document.findFirst({
    where: { AND: [{ id: listed.documentId, workspaceId, status: "ready" }, fileScope(ctx, ctx.scope.projectId)] },
    select: { id: true, originalFilename: true, title: true },
  });
  if (!document) return { text: "That file is not available to this job.", summary: "unavailable" };

  const chunks = await prisma.documentChunk.findMany({
    where: { workspaceId, documentId: document.id },
    orderBy: { chunkIndex: "asc" },
    select: { id: true, content: true, pageNumber: true },
  });
  if (chunks.length === 0) return { text: "That file has no readable text.", summary: "empty" };

  const name = documentName(document);
  const parts = splitParts(chunks, (chunk) => chunk.content.length);
  const part = parts[input.part - 1];
  if (!part) return { text: `${name} has ${parts.length} parts.`, summary: "no such part" };

  const passages = part.map((chunk) => {
    const source = ctx.registry.add("S", `chunk:${chunk.id}`, (label) => ({
      label,
      kind: "document" as const,
      documentId: document.id,
      chunkId: chunk.id,
      filename: name,
      pageNumber: chunk.pageNumber,
      content: chunk.content,
    }));
    return `[${source.label}]${chunk.pageNumber !== null ? ` (page ${chunk.pageNumber})` : ""}\n${chunk.content}`;
  });
  const more = input.part < parts.length ? `\n\n(Read on with "part": ${input.part + 1}.)` : "\n\n(End of file.)";
  return {
    text: `FILE: ${name} — part ${input.part} of ${parts.length}\n\n${passages.join("\n\n")}${more}`,
    summary: `${name} (${input.part}/${parts.length})`,
  };
}

async function projectStatus(ctx: AgentToolContext, input: z.infer<typeof inputs.project_status>): Promise<ToolOutcome> {
  const listed = ctx.registry.get(input.project);
  if (listed?.kind !== "project") return { text: `Unknown project label ${input.project}.`, summary: "unknown" };
  const { workspaceId, userId } = ctx.access;
  if (ctx.scope.projectId && ctx.scope.projectId !== listed.projectId) {
    return { text: "This job is about another project.", summary: "unavailable" };
  }
  const project = await prisma.project.findFirst({
    where: { AND: [{ id: listed.projectId }, visibleProjectWhere(workspaceId, userId)] },
    select: { id: true, name: true },
  });
  if (!project) return { text: "That project is no longer available.", summary: "unavailable" };

  const context = await getProjectGroundingContext(workspaceId, project.id, STATUS_QUESTION, ctx.today);
  if (!context.hasProjectData) {
    return { text: `${project.name} has no official tasks, milestones, risks, or requirements yet.`, summary: project.name };
  }
  const taskIds = context.sources.filter((source) => source.kind === "task").map((source) => source.id);
  const since = new Date(ctx.today.getTime() - RECENT_NOTE_DAYS * 24 * 60 * 60_000);
  const [tasks, comments] = await Promise.all([
    prisma.task.findMany({
      where: officialRecordWhere({ workspaceId, projectId: project.id, id: { in: taskIds } }),
      select: {
        id: true,
        priority: true,
        dueDate: true,
        completedAt: true,
        status: { select: { key: true, category: true } },
      },
    }),
    prisma.taskComment.findMany({
      where: { workspaceId, createdAt: { gte: since }, task: officialRecordWhere({ workspaceId, projectId: project.id }) },
      orderBy: { createdAt: "desc" },
      take: RECENT_NOTES,
      select: {
        id: true,
        body: true,
        createdAt: true,
        taskId: true,
        task: { select: { title: true } },
        author: { select: { name: true, email: true } },
      },
    }),
  ]);
  const taskById = new Map(tasks.map((task) => [task.id, task]));

  const record = (prefix: string, key: string, kind: RecordKind, title: string, href: string, content: string) =>
    ctx.registry.add(prefix, key, (label) => ({ label, kind: "record" as const, record: kind, title, href, content }));

  const blocks = context.sources.flatMap((source) => {
    if (source.kind === "task") {
      const task = taskById.get(source.id);
      if (!task) return [];
      const facts = task.completedAt
        ? `${source.content}\nCompleted: ${task.completedAt.toISOString().slice(0, 10)}`
        : source.content;
      const added = ctx.registry.add("T", `task:${task.id}`, (label) => ({
        label,
        kind: "task" as const,
        taskId: task.id,
        projectId: project.id,
        title: source.title,
        category: task.status.category,
        statusKey: task.status.key,
        dueDate: task.dueDate ? task.dueDate.toISOString().slice(0, 10) : null,
        priority: task.priority,
        facts,
      }));
      return [`[${added.label}] TASK\n${facts}`];
    }
    // Notes come from the comment query below, which covers every task.
    if (source.kind === "note") return [];
    const { prefix, record: kind, heading } = RECORD_PREFIX[source.kind];
    const added = record(prefix, `${kind}:${source.id}`, kind, source.title, source.href, source.content);
    return [`[${added.label}] ${heading}\n${source.content}`];
  });

  for (const comment of comments) {
    const content = [
      `Progress note on the task: ${comment.task.title}`,
      `Written by: ${comment.author?.name ?? comment.author?.email ?? "a former member"}`,
      `Written at: ${comment.createdAt.toISOString().slice(0, 10)}`,
      `Note: ${comment.body.slice(0, MAX_NOTE_CHARS)}`,
    ].join("\n");
    const added = record(
      "N",
      `comment:${comment.id}`,
      "note",
      comment.task.title,
      `/projects/${project.id}/tasks?task=${comment.taskId}`,
      content,
    );
    blocks.push(`[${added.label}] PROGRESS NOTE\n${content}`);
  }

  if (context.partial) blocks.push("(Not every record is listed; the summary's counts are exact.)");
  return { text: blocks.join("\n\n"), summary: project.name };
}

/** The first heading of a page a person typed, which has no title yet. */
function pageTitle(text: string, fallback: string): string {
  const heading = /^#{1,3}\s+(.+)$/m.exec(text)?.[1];
  return heading ? heading.replace(/\s+/g, " ").trim().slice(0, 200) : fallback;
}

/** One Tavily Extract request. Our own server never opens the page. */
async function extractPage(ctx: AgentToolContext, url: string): Promise<string | null> {
  const key = getEnv().TAVILY_API_KEY;
  if (!key) return null;
  try {
    const response = await (ctx.fetch ?? fetch)(TAVILY_EXTRACT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ urls: url, extract_depth: "basic", format: "markdown", timeout: 30 }),
      signal: AbortSignal.timeout(Math.min(EXTRACT_TIMEOUT_MS, ctx.timeoutMs ?? EXTRACT_TIMEOUT_MS)),
    });
    if (!response.ok) return null;
    // A failed address still answers 200, listed under `failed_results`.
    const payload = (await response.json()) as { results?: { raw_content?: unknown }[] };
    const raw = payload.results?.[0]?.raw_content;
    if (typeof raw !== "string") return null;
    return raw.replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim().slice(0, MAX_PAGE_CHARS) || null;
  } catch {
    return null;
  }
}

async function readPage(ctx: AgentToolContext, input: z.infer<typeof inputs.read_page>): Promise<ToolOutcome> {
  if (!ctx.webSearch) return { text: "Web search is off for this job.", summary: "unavailable" };
  // Only a W label: the address came from a search or the person, never from the model.
  const source = ctx.registry.get(input.page);
  if (source?.kind !== "web") {
    return { text: `Unknown page label ${input.page}. Only pages from search_web or typed by the person can be read.`, summary: "unknown" };
  }
  if (!source.text) {
    const text = await extractPage(ctx, source.url);
    if (!text) return { text: `[${source.label}] could not be read.`, summary: "failed" };
    source.text = text;
    if (source.title === source.url) source.title = pageTitle(text, source.url);
    if (!source.excerpt) source.excerpt = text.replace(/\s+/g, " ").slice(0, 400);
  }

  const parts = splitParts(breakLines(source.text), (line) => line.length + 1);
  const part = parts[input.part - 1];
  if (!part) return { text: `That page has ${parts.length} parts.`, summary: "no such part" };
  const more = input.part < parts.length ? `\n(Read on with "part": ${input.part + 1}.)` : "\n(End of page.)";
  return {
    text: `[${source.label}] ${source.title}\n${source.url}\nPage text, part ${input.part} of ${parts.length}. Cite anything from this page as [${source.label}].\n<<<\n${part.join("\n")}\n>>>${more}`,
    summary: `${source.title} (${input.part}/${parts.length})`,
  };
}

/** Runs one job tool. Bad input and errors come back as text, never an exception. */
export async function runAgentTool(
  tool: AgentToolName,
  rawInput: Record<string, unknown>,
  ctx: AgentToolContext,
): Promise<ToolOutcome> {
  const parsed = inputs[tool].safeParse(rawInput);
  if (!parsed.success) {
    return { text: `Invalid input for ${tool}: ${parsed.error.issues[0]?.message ?? "check the shape"}.`, summary: "invalid input" };
  }
  try {
    switch (tool) {
      case "list_documents":
        return await listDocuments(ctx, parsed.data as z.infer<typeof inputs.list_documents>);
      case "read_document":
        return await readDocument(ctx, parsed.data as z.infer<typeof inputs.read_document>);
      case "project_status":
        return await projectStatus(ctx, parsed.data as z.infer<typeof inputs.project_status>);
      case "read_page":
        return await readPage(ctx, parsed.data as z.infer<typeof inputs.read_page>);
    }
  } catch (error) {
    console.error(`[agent] ${tool}:`, error);
    return { text: "The tool failed. Continue with what you have, or answer.", summary: "failed" };
  }
}
