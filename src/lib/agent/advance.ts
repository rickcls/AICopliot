import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { agentActions, agentSystemPrompt, isAgentTool } from "@/lib/agent/prompt";
import { isLive, LIVE_STATES, reachedLimit, type RunLimit } from "@/lib/agent/run-state";
import { runAgentTool } from "@/lib/agent/tools";
import {
  buildOpeningMessage,
  finalizeAnswer,
  foundSoFar,
  parseStep,
  SourceRegistry,
  toPublicSources,
  validateAssistantProposals,
  readsOutsideContent,
  type ToolName,
} from "@/lib/assistant/protocol";
import { describeInput, describeStepInput, type AssistantStep } from "@/lib/assistant/service";
import { runTool as runWorkspaceTool, type ToolContext } from "@/lib/assistant/tools";
import { AuthError, requireWorkspaceAccess } from "@/lib/auth-guard";
import { tasksMatchingText } from "@/lib/capture/candidates";
import { prisma } from "@/lib/db";
import type { ReplyLanguage } from "@/lib/language";
import { getMyOpenTasks } from "@/lib/pm/my-work";
import { visibleProjectWhere } from "@/lib/pm/visibility";
import {
  getAgentProvider,
  getEmbeddingProvider,
  trackUsage,
  type ChatProvider,
  type EmbeddingProvider,
} from "@/lib/providers";
import { readChosenDocuments } from "@/lib/rag/chosen-documents";

/**
 * One step of a background run: one model call, and at most one tool.
 *
 * `advanceRun(runId, position)` is the whole interface to whatever drives the
 * run — a workflow today — and it reads everything else from the database.
 * It is safe to call twice with the same position: the step's write is claimed
 * on the run's `stepCount`, and nothing a step produces is stored outside that
 * transaction. No session exists here, so membership is checked every time.
 */

export interface AdvanceDeps {
  chat?: ChatProvider;
  writer?: ChatProvider;
  embeddings?: EmbeddingProvider;
  now?: () => Date;
  runTool?: typeof runWorkspaceTool;
  /** The network, for reading a web page. */
  fetch?: typeof fetch;
}

export type AdvanceOutcome = "continue" | "stop";

/** Stored with the run when it starts; `opening` is added by its first step. */
export interface RunContext {
  projectId: string | null;
  documentIds: string[];
  webSearch: boolean;
  language: ReplyLanguage;
  /** The viewer's day when they asked, which "tomorrow" is counted from. */
  today: string;
  timeZone: string;
  opening?: string;
}

export interface PlanItem {
  text: string;
  done: boolean;
}

/** Each call must finish well inside a function's limit, with its tool. */
const MODEL_TIMEOUT_MS = 90_000;
const TOOL_TIMEOUT_MS = 90_000;
const RECENT_STEPS = 6;
const MAX_PLAN_ITEMS = 7;
/** A report with a table needs more room than a chat answer. */
const MAX_REPLY_TOKENS = 6000;
const MAX_TYPED_PAGES = 5;
/** Steps the person is not shown as lookups. */
const NOT_LOOKUPS = ["plan", "read_source", "invalid", "unknown"];
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const MALFORMED = "That was not one valid JSON object of the required shape. Reply with exactly one.";
const LIMIT_TEXT: Record<RunLimit, string> = {
  steps: "the step limit",
  time: "the time limit",
  cost: "the cost limit",
};
const STOPPED_SHORT: Record<ReplyLanguage, string> = {
  "zh-Hant": "（這項工作到達上限，未能全部完成。）",
  en: "(This job reached its limit before it was finished.)",
};

type Run = NonNullable<Awaited<ReturnType<typeof findRun>>>;
type StoredStep = { tool: string; input: unknown; summary: string; resultText: string };
type DraftData = Prisma.EmailDraftUncheckedCreateInput;

function findRun(runId: string) {
  // The one read with no workspace in hand: the run row is what names it, and
  // the id comes from our own engine, never from a request.
  return prisma.agentRun.findFirst({ where: { id: runId } });
}

/** A step or a cancel got there first; this one writes nothing. */
class Superseded extends Error {}

export async function failRun(runId: string, errorCode: string, now: Date = new Date()) {
  await prisma.agentRun.updateMany({
    where: { id: runId, state: { in: LIVE_STATES } },
    data: { state: "failed", errorCode, finishedAt: now },
  });
}

async function accessFor(run: Run) {
  const [access, user] = await Promise.all([
    requireWorkspaceAccess(run.userId, run.workspaceId),
    prisma.user.findFirst({ where: { id: run.userId }, select: { id: true, email: true, name: true } }),
  ]);
  if (!user) throw new AuthError("Account not found", 404);
  return { ...access, user };
}

type Access = Awaited<ReturnType<typeof accessFor>>;

/** The web pages a person wrote into the job: the only addresses a run takes from words. */
export function typedPages(goal: string): string[] {
  const found = goal.match(/https:\/\/[^\s<>"'`，。、（）【】「」]+/g) ?? [];
  const pages = found.flatMap((raw) => {
    try {
      return [new URL(raw.replace(/[.,;:!?)\]}]+$/, "")).toString()];
    } catch {
      return [];
    }
  });
  return [...new Set(pages)].slice(0, MAX_TYPED_PAGES);
}

/** What the first step tells the model, with every source in it labelled. */
async function buildRunOpening(
  run: Run,
  context: RunContext,
  access: Access,
  registry: SourceRegistry,
  embeddings: () => EmbeddingProvider,
): Promise<string> {
  const today = new Date(`${context.today}T00:00:00Z`);
  registry.add("U", "question", (label) => ({ label, kind: "question" as const, content: run.goal }));

  const projects = await prisma.project.findMany({
    where: visibleProjectWhere(access.workspaceId, access.userId),
    orderBy: { updatedAt: "desc" },
    take: 40,
    select: { id: true, name: true, personalOwnerId: true },
  });
  if (context.projectId && !projects.some((project) => project.id === context.projectId)) {
    const chosen = await prisma.project.findFirst({
      where: { AND: [{ id: context.projectId }, visibleProjectWhere(access.workspaceId, access.userId)] },
      select: { id: true, name: true, personalOwnerId: true },
    });
    if (chosen) projects.unshift(chosen);
  }
  const projectLabels = projects.map((project) => {
    const source = registry.add("P", `project:${project.id}`, (label) => ({
      label,
      kind: "project" as const,
      projectId: project.id,
      name: project.name,
    }));
    return { id: project.id, label: source.label, name: project.name, personal: project.personalOwnerId === access.userId };
  });

  const open = await getMyOpenTasks(access.workspaceId, access.userId);
  const inScope = context.projectId ? open.filter((task) => task.project.id === context.projectId) : open;
  const taskLines = tasksMatchingText(inScope, run.goal, today).map((task) => {
    const dueDate = task.dueDate ? task.dueDate.toISOString().slice(0, 10) : null;
    const line = `${task.title} | project ${task.project.name} | status ${task.status.category} | column ${task.status.key} | due ${dueDate ?? "none"} | priority ${task.priority}`;
    const source = registry.add("T", `task:${task.id}`, (label) => ({
      label,
      kind: "task" as const,
      taskId: task.id,
      projectId: task.project.id,
      title: task.title,
      category: task.status.category,
      statusKey: task.status.key,
      dueDate,
      priority: task.priority,
      facts: line,
    }));
    return { label: source.label, line };
  });

  const documents = context.documentIds.length
    ? await prisma.document.findMany({
        where: { id: { in: context.documentIds }, workspaceId: access.workspaceId, status: "ready" },
        select: { id: true, originalFilename: true, title: true },
      })
    : [];
  const passages = documents.length
    ? await readChosenDocuments(access.workspaceId, documents.map((d) => d.id), embeddings(), run.goal)
    : [];
  const attached = documents.map((document) => ({
    name: document.title || document.originalFilename,
    passages: passages
      .filter((passage) => passage.documentId === document.id)
      .map((passage) => {
        const source = registry.add("S", `chunk:${passage.id}`, (label) => ({
          label,
          kind: "document" as const,
          documentId: passage.documentId,
          chunkId: passage.id,
          filename: passage.filename,
          pageNumber: passage.pageNumber,
          content: passage.content,
        }));
        return { label: source.label, pageNumber: passage.pageNumber, content: passage.content };
      }),
  }));

  const pages = (context.webSearch ? typedPages(run.goal) : []).map((url) => {
    const source = registry.add("W", `web:${url}`, (label) => ({
      label,
      kind: "web" as const,
      title: url,
      url,
      excerpt: "",
    }));
    return { label: source.label, url };
  });

  return buildOpeningMessage({
    today: context.today,
    weekday: WEEKDAYS[(today.getUTCDay() + 6) % 7],
    timeZone: context.timeZone,
    language: context.language,
    projects: projectLabels,
    tasks: taskLines,
    scope: { project: projectLabels.find((project) => project.id === context.projectId) ?? null, attached },
    history: [],
    question: run.goal,
    pages,
  });
}

function labelsIn(text: string): string {
  return [...new Set(text.match(/\b[STNDWFXMRQK]\d{1,3}\b/g) ?? [])].slice(0, 24).join(", ");
}

/**
 * The conversation so far, rebuilt from stored steps. Recent steps are given in
 * full; older ones as one line each with their labels, which `read_source` can
 * reopen. The plan goes last, so a long job does not lose its goal.
 */
export function buildTranscript(opening: string, steps: StoredStep[], plan: PlanItem[]) {
  const older = steps.slice(0, -RECENT_STEPS);
  const recent = steps.slice(-RECENT_STEPS);
  const first = older.length
    ? `${opening}\n\nEARLIER STEPS (use read_source to reread one):\n${older
        .map((step, index) => {
          const labels = labelsIn(step.resultText);
          return `${index + 1}. ${step.tool} ${describeInput((step.input ?? {}) as Record<string, unknown>)} → ${step.summary}${labels ? ` [${labels}]` : ""}`;
        })
        .join("\n")}`
    : opening;

  const messages: { role: "user" | "assistant"; content: string }[] = [{ role: "user", content: first }];
  for (const step of recent) {
    if (step.tool === "invalid") {
      messages.push({ role: "user", content: step.resultText });
      continue;
    }
    messages.push({ role: "assistant", content: JSON.stringify({ action: step.tool, input: step.input }) });
    messages.push({ role: "user", content: `RESULT (${step.tool}):\n${step.resultText}` });
  }
  if (plan.length) {
    messages.push({
      role: "user",
      content: `YOUR PLAN:\n${plan.map((item, i) => `${i + 1}. [${item.done ? "x" : " "}] ${item.text}`).join("\n")}`,
    });
  }
  return messages;
}

/** The plan a `plan` action leaves: new items, or the old ones with more ticked. */
export function readPlan(input: Record<string, unknown>, current: PlanItem[]): PlanItem[] {
  const items = Array.isArray(input.items)
    ? input.items.filter((item): item is string => typeof item === "string" && item.trim() !== "").slice(0, MAX_PLAN_ITEMS)
    : [];
  const done = new Set(Array.isArray(input.done) ? input.done.map(Number) : []);
  const texts = items.length ? items.map((item) => item.trim().slice(0, 200)) : current.map((item) => item.text);
  return texts.map((text, index) => ({
    text,
    done: done.has(index + 1) || current.some((item) => item.done && item.text === text),
  }));
}

function sourceText(registry: SourceRegistry, label: string): string | null {
  const source = registry.get(label);
  if (!source) return null;
  switch (source.kind) {
    case "document":
      return `[${label}] (file: ${source.filename})\n${source.content}`;
    case "note":
    case "question":
      return `[${label}]\n${source.content}`;
    case "task":
      return `[${label}] ${source.facts}`;
    case "web":
      return `[${label}] ${source.title}\n${source.url}\n${source.excerpt}${source.text ? "\n(Use read_page to read the page again.)" : ""}`;
    case "record":
      return `[${label}]\n${source.content}`;
    case "file":
      return `[${label}] ${source.name} (use read_document to read it)`;
    default:
      return null;
  }
}

export async function advanceRun(runId: string, position: number, deps: AdvanceDeps = {}): Promise<AdvanceOutcome> {
  const clock = deps.now ?? (() => new Date());
  const run = await findRun(runId);
  if (!run || !isLive(run.state)) return "stop";
  // A retried call whose step already committed has nothing left to do.
  if (run.stepCount > position) return "continue";
  if (run.stepCount < position) return "stop";

  let access: Access;
  const context = run.context as unknown as RunContext;
  try {
    access = await accessFor(run);
  } catch (error) {
    if (!(error instanceof AuthError)) throw error;
    await failRun(run.id, "not_member", clock());
    return "stop";
  }
  if (context.projectId) {
    const project = await prisma.project.findFirst({
      where: { AND: [{ id: context.projectId }, visibleProjectWhere(access.workspaceId, access.userId)] },
      select: { id: true },
    });
    if (!project) {
      await failRun(run.id, "project_gone", clock());
      return "stop";
    }
  }

  const beat = await prisma.agentRun.updateMany({
    where: { id: run.id, state: { in: LIVE_STATES }, stepCount: position },
    data: { state: "running", heartbeatAt: clock() },
  });
  if (beat.count !== 1) return "stop";

  const started = clock().getTime();
  // Spent whether or not the step is kept, so it is added on its own.
  const usage = { costCredits: 0, totalTokens: 0 };
  const count = (part: { totalTokens: number; costCredits?: number }) => {
    usage.totalTokens += part.totalTokens;
    usage.costCredits += part.costCredits ?? 0;
  };

  try {
    return await takeStep(run, context, access, deps, clock, count);
  } finally {
    await prisma.agentRun.updateMany({
      where: { id: run.id },
      data: {
        activeMs: { increment: Math.max(0, clock().getTime() - started) },
        totalTokens: { increment: usage.totalTokens },
        costCredits: { increment: usage.costCredits },
      },
    });
  }
}

async function takeStep(
  run: Run,
  context: RunContext,
  access: Access,
  deps: AdvanceDeps,
  clock: () => Date,
  count: (part: { totalTokens: number; costCredits?: number }) => void,
): Promise<AdvanceOutcome> {
  const position = run.stepCount;
  const registry = SourceRegistry.restore(run.registry);
  const embeddings = () => deps.embeddings ?? getEmbeddingProvider();
  const opening = context.opening ?? (await buildRunOpening(run, context, access, registry, embeddings));
  const steps = await prisma.agentRunStep.findMany({
    where: { runId: run.id },
    orderBy: { position: "asc" },
    select: { tool: true, input: true, summary: true, resultText: true },
  });
  const plan = (run.plan ?? []) as unknown as PlanItem[];
  const limit = reachedLimit(run);

  const messages = [
    { role: "system" as const, content: agentSystemPrompt(context.webSearch) },
    ...buildTranscript(opening, steps, plan),
  ];
  if (limit) {
    messages.push({
      role: "user",
      content: `You have reached ${LIMIT_TEXT[limit]}. Answer now with {"action":"answer",...} using what you have found, and say what is unfinished.`,
    });
  }

  const chat = trackUsage(deps.chat ?? getAgentProvider(), count);
  const raw = await chat.complete(messages, {
    jsonMode: true,
    temperature: 0,
    maxTokens: MAX_REPLY_TOKENS,
    reasoning: false,
    timeoutMs: MODEL_TIMEOUT_MS,
  });
  const actions = agentActions(context.webSearch);
  const step = parseStep(raw, actions);

  const draftIds = [...run.draftIds];
  const pendingDrafts: DraftData[] = [];

  /** Stores one step, unless the run has moved on or been stopped. */
  const record = async (stored: StoredStep, nextPlan: PlanItem[] = plan): Promise<AdvanceOutcome> => {
    try {
      await prisma.$transaction(async (tx) => {
        const claimed = await tx.agentRun.updateMany({
          where: { id: run.id, state: "running", stepCount: position },
          data: {
            stepCount: position + 1,
            registry: registry.snapshot() as unknown as Prisma.InputJsonValue,
            context: { ...context, opening } as unknown as Prisma.InputJsonValue,
            plan: nextPlan as unknown as Prisma.InputJsonValue,
            draftIds,
            heartbeatAt: clock(),
          },
        });
        if (claimed.count !== 1) throw new Superseded();
        await tx.agentRunStep.create({
          data: {
            runId: run.id,
            position,
            tool: stored.tool,
            input: (stored.input ?? {}) as Prisma.InputJsonValue,
            summary: stored.summary.slice(0, 200),
            resultText: stored.resultText,
          },
        });
        for (const draft of pendingDrafts) await tx.emailDraft.create({ data: draft });
      });
    } catch (error) {
      if (error instanceof Superseded) return "stop";
      throw error;
    }
    return "continue";
  };

  /** Writes the report, its proposals, and the run's end in one transaction. */
  const finish = async (
    answer: { answer: string; citations: string[]; general: boolean; proposals: unknown[] } | null,
  ): Promise<AdvanceOutcome> => {
    const short = !answer;
    const text = answer
      ? answer.answer
      : `${foundSoFar(registry, context.language)}\n\n${STOPPED_SHORT[context.language]}`;
    const final = finalizeAnswer(text, answer?.citations ?? [], answer?.general ?? false, registry, context.language);
    const lookups = steps.filter((item) => !NOT_LOOKUPS.includes(item.tool));
    const readOutside = context.documentIds.length > 0 || readsOutsideContent(lookups.map((item) => item.tool));
    // Nothing a run proposes is ever written here: every change waits for Apply.
    const validated = answer
      ? validateAssistantProposals(answer.proposals, registry, context.today, context.language, { readOutside })
      : [];
    const proposals = validated.map((proposal) =>
      context.projectId && proposal.kind === "create_task" && !proposal.payload.projectId
        ? { ...proposal, payload: { ...proposal.payload, projectId: context.projectId } }
        : proposal,
    );
    const trace: AssistantStep[] = lookups.map((item) => ({
      tool: item.tool,
      input: describeStepInput((item.input ?? {}) as Record<string, unknown>),
      summary: item.summary,
    }));
    const finishedAt = clock();

    try {
      await prisma.$transaction(async (tx) => {
        const claimed = await tx.agentRun.updateMany({
          where: { id: run.id, state: "running", stepCount: position },
          data: {
            state: "done",
            stepCount: position + 1,
            registry: registry.snapshot() as unknown as Prisma.InputJsonValue,
            finishedAt,
            errorCode: short ? "limit" : null,
          },
        });
        if (claimed.count !== 1) throw new Superseded();
        const message = await tx.assistantMessage.create({
          data: {
            threadId: run.threadId,
            role: "assistant",
            content: final.content,
            sources: toPublicSources(registry, final.used) as unknown as Prisma.InputJsonValue,
            steps: trace as unknown as Prisma.InputJsonValue,
            general: final.general,
            draftIds,
            modelName: chat.modelName,
            latencyMs: run.activeMs,
          },
        });
        if (proposals.length > 0) {
          await tx.assistantProposal.createMany({
            data: proposals.map((proposal, index) => ({
              workspaceId: run.workspaceId,
              userId: run.userId,
              messageId: message.id,
              position: index,
              kind: proposal.kind,
              payload: proposal.payload as unknown as Prisma.InputJsonValue,
              citations: proposal.citations as unknown as Prisma.InputJsonValue,
              flags: proposal.flags,
              taskId: proposal.taskId,
            })),
          });
        }
        await tx.agentRun.updateMany({ where: { id: run.id }, data: { messageId: message.id } });
        await tx.assistantThread.update({ where: { id: run.threadId }, data: { lastMessageAt: finishedAt } });
      });
    } catch (error) {
      if (!(error instanceof Superseded)) throw error;
    }
    return "stop";
  };

  if (step?.kind === "answer") return finish(step);
  // Told to answer and it did not: report what was found rather than go on.
  if (limit) return finish(null);
  if (!step) {
    if (steps.at(-1)?.tool === "invalid") return finish(null);
    return record({ tool: "invalid", input: {}, summary: "", resultText: MALFORMED });
  }
  if (step.kind === "unknown_tool") {
    return record({
      tool: "unknown",
      input: { action: step.action },
      summary: step.action,
      resultText: `There is no tool called "${step.action}". Use one of the listed tools or answer.`,
    });
  }

  const action = step.tool as string;
  if (action === "plan") {
    const next = readPlan(step.input, plan);
    return record({ tool: "plan", input: step.input, summary: String(next.length), resultText: "Plan noted." }, next);
  }
  if (action === "read_source") {
    const label = String(step.input.label ?? "");
    const found = sourceText(registry, label);
    return record({
      tool: "read_source",
      input: { label },
      summary: label,
      resultText: found ?? `Unknown source label ${label}.`,
    });
  }

  const toolContext: ToolContext = {
    access,
    registry,
    today: new Date(`${context.today}T00:00:00Z`),
    draftIds,
    embeddings: deps.embeddings,
    writer: deps.writer,
    scope: { projectId: context.projectId, documentIds: context.documentIds },
    timeoutMs: TOOL_TIMEOUT_MS,
    onUsage: count,
    // A draft is stored with the step that wrote it, so a retry cannot leave two.
    deferDraft: (draft) => {
      const id = randomUUID();
      pendingDrafts.push({ ...draft, id });
      return id;
    },
  };
  const callTool = deps.runTool ?? runWorkspaceTool;
  const outcome = isAgentTool(action)
    ? await runAgentTool(action, step.input, { ...toolContext, webSearch: context.webSearch, fetch: deps.fetch })
    : await callTool(step.tool as ToolName, step.input, toolContext).catch(() => ({
        text: "The tool failed. Continue with what you have, or answer.",
        summary: "failed",
      }));
  return record({ tool: action, input: step.input, summary: outcome.summary, resultText: outcome.text });
}
