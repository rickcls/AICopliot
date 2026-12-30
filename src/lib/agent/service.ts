import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { AGENT_PROMPT_VERSION } from "@/lib/agent/prompt";
import { freeSlot, isStale, LIVE_STATES, MAX_CONCURRENT_RUNS, MAX_RUNS_PER_DAY } from "@/lib/agent/run-state";
import type { PlanItem, RunContext } from "@/lib/agent/advance";
import type { AgentRunView } from "@/lib/agent/view";
import { releaseAgentRun, reserveAgentRun } from "@/lib/assistant/limits";
import { describeStepInput, resolveAskContext, type AssistantAccess } from "@/lib/assistant/service";
import { getUserPreferences, type WorkspaceAccess } from "@/lib/auth-guard";
import { prisma } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { detectReplyLanguage } from "@/lib/language";
import { DEFAULT_TIME_ZONE, localToday } from "@/lib/time";

/**
 * Starting, watching, stopping, and retrying background runs. A run is private
 * to its person: every read and write here carries the workspace and the user.
 */

/** What drives a run's steps. A workflow in production, a fake in tests. */
export interface AgentEngine {
  start(runId: string, fromStep: number): Promise<string>;
  cancel(workflowRunId: string): Promise<void>;
}

export class AgentRunError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409 | 429 | 502,
  ) {
    super(message);
    this.name = "AgentRunError";
  }
}

const BUSY = `You already have ${MAX_CONCURRENT_RUNS} jobs running. Wait for one to finish, or stop one.`;
const DAILY = `Today's limit of ${MAX_RUNS_PER_DAY} jobs has been reached. Try again tomorrow.`;
/** Runs shown on Today after they end. */
const RECENT_MS = 24 * 60 * 60_000;

function scope(access: WorkspaceAccess) {
  return { workspaceId: access.workspaceId, userId: access.userId };
}

function isUniqueViolation(error: unknown) {
  return (error as { code?: string } | null)?.code === "P2002";
}

/**
 * Marks the person's abandoned runs as failed. A run killed mid-step would
 * otherwise hold its slot, and show as running, for ever.
 */
export async function failStaleAgentRuns(access: WorkspaceAccess, now: Date = new Date()) {
  const live = await prisma.agentRun.findMany({
    where: { ...scope(access), state: { in: LIVE_STATES } },
    select: { id: true, state: true, heartbeatAt: true },
  });
  const dead = live.filter((run) => isStale(run, now)).map((run) => run.id);
  if (dead.length === 0) return;
  await prisma.agentRun.updateMany({
    where: { id: { in: dead }, ...scope(access), state: { in: LIVE_STATES } },
    data: { state: "failed", errorCode: "stalled", finishedAt: now },
  });
}

async function takenSlots(access: WorkspaceAccess): Promise<number[]> {
  const live = await prisma.agentRun.findMany({
    where: { ...scope(access), state: { in: LIVE_STATES } },
    select: { slot: true },
  });
  return live.map((run) => run.slot);
}

/**
 * Runs `write` with a free slot. Two requests can pick the same one; the
 * partial unique index refuses the second, which then tries the next.
 */
async function withSlot<T>(access: WorkspaceAccess, write: (slot: number) => Promise<T>): Promise<T> {
  const taken = await takenSlots(access);
  for (;;) {
    const slot = freeSlot(taken);
    if (slot === null) throw new AgentRunError(BUSY, 409);
    try {
      return await write(slot);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      taken.push(slot);
    }
  }
}

async function launch(access: WorkspaceAccess, engine: AgentEngine, runId: string, fromStep: number) {
  try {
    const workflowRunId = await engine.start(runId, fromStep);
    await prisma.agentRun.updateMany({ where: { id: runId, ...scope(access) }, data: { workflowRunId } });
  } catch (error) {
    console.error("[agent] could not start a run:", error);
    await prisma.agentRun.updateMany({
      where: { id: runId, ...scope(access), state: { in: LIVE_STATES } },
      data: { state: "failed", errorCode: "start_failed", finishedAt: new Date() },
    });
    throw new AgentRunError("The job could not be started. Please try again.", 502);
  }
}

export async function startAgentRun(
  access: AssistantAccess,
  input: { question: string; projectId?: string; documentIds?: string[]; webSearch?: boolean },
  deps: { engine: AgentEngine; now?: Date },
): Promise<{ runId: string; threadId: string }> {
  const now = deps.now ?? new Date();
  const asked = await resolveAskContext(access, input);
  await failStaleAgentRuns(access, now);

  const allowance = await reserveAgentRun(access, now);
  if (!allowance.ok) throw new AgentRunError(DAILY, 429);

  const preferences = await getUserPreferences(access.userId);
  const timeZone = preferences?.timeZone ?? DEFAULT_TIME_ZONE;
  const context: RunContext = {
    projectId: asked.project?.id ?? null,
    documentIds: asked.documents.map((document) => document.id),
    webSearch: input.webSearch === true && Boolean(getEnv().TAVILY_API_KEY),
    language: detectReplyLanguage(input.question, preferences?.locale === "en" ? "en" : "zh-Hant"),
    today: localToday(timeZone, now).toISOString().slice(0, 10),
    timeZone,
  };
  const pinned = asked.project !== null || asked.documents.length > 0;
  const title = input.question.replace(/\s+/g, " ").slice(0, 80);
  const env = getEnv();

  let created: { runId: string; threadId: string };
  try {
    created = await withSlot(access, (slot) =>
      prisma.$transaction(async (tx) => {
        const thread = await tx.assistantThread.create({ data: { ...scope(access), title } });
        await tx.assistantMessage.create({
          data: {
            threadId: thread.id,
            role: "user",
            content: input.question,
            ...(pinned ? { sources: asked as unknown as Prisma.InputJsonValue } : {}),
          },
        });
        const run = await tx.agentRun.create({
          data: {
            ...scope(access),
            threadId: thread.id,
            goal: input.question,
            slot,
            context: context as unknown as Prisma.InputJsonValue,
            modelName: env.OPENROUTER_AGENT_MODEL ?? env.OPENROUTER_CHAT_MODEL,
            promptVersion: AGENT_PROMPT_VERSION,
            heartbeatAt: now,
          },
        });
        return { runId: run.id, threadId: thread.id };
      }),
    );
  } catch (error) {
    await releaseAgentRun(access, allowance.id);
    throw error;
  }

  await launch(access, deps.engine, created.runId, 0);
  return created;
}

const viewSelect = {
  id: true,
  threadId: true,
  goal: true,
  state: true,
  plan: true,
  errorCode: true,
  stepCount: true,
  createdAt: true,
  finishedAt: true,
  steps: { orderBy: { position: "asc" }, select: { tool: true, input: true, summary: true } },
} satisfies Prisma.AgentRunSelect;

type ViewRow = Prisma.AgentRunGetPayload<{ select: typeof viewSelect }>;

function toView(run: ViewRow): AgentRunView {
  return {
    id: run.id,
    threadId: run.threadId,
    goal: run.goal,
    state: run.state,
    plan: (run.plan ?? []) as unknown as PlanItem[],
    errorCode: run.errorCode,
    steps: run.steps
      .filter((step) => !["plan", "invalid", "unknown"].includes(step.tool))
      .map((step) => ({
        tool: step.tool,
        input: describeStepInput((step.input ?? {}) as Record<string, unknown>),
        summary: step.summary,
      })),
    createdAt: run.createdAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
  };
}

export async function getAgentRun(access: WorkspaceAccess, id: string, now: Date = new Date()) {
  await failStaleAgentRuns(access, now);
  const run = await prisma.agentRun.findFirst({ where: { id, ...scope(access) }, select: viewSelect });
  return run ? toView(run) : null;
}

/** The job a conversation was started for, if it was started for one. */
export async function getThreadRun(access: WorkspaceAccess, threadId: string) {
  await failStaleAgentRuns(access);
  const run = await prisma.agentRun.findFirst({
    where: { threadId, ...scope(access) },
    orderBy: { createdAt: "desc" },
    select: viewSelect,
  });
  return run ? toView(run) : null;
}

/** The state of each conversation's job, for the list beside the page. */
export async function getThreadRunStates(access: WorkspaceAccess, threadIds: string[]) {
  const runs = await prisma.agentRun.findMany({
    where: { ...scope(access), threadId: { in: threadIds } },
    orderBy: { createdAt: "asc" },
    select: { threadId: true, state: true },
  });
  return new Map(runs.map((run) => [run.threadId, run.state]));
}

/** For Today: what is still running, and what ended in the last day. */
export async function getTodayRuns(access: WorkspaceAccess, now: Date = new Date()) {
  await failStaleAgentRuns(access, now);
  return prisma.agentRun.findMany({
    where: {
      ...scope(access),
      OR: [
        { state: { in: LIVE_STATES } },
        { state: { in: ["done", "failed"] }, finishedAt: { gte: new Date(now.getTime() - RECENT_MS) } },
      ],
    },
    orderBy: { createdAt: "desc" },
    take: 5,
    select: { id: true, threadId: true, goal: true, state: true },
  });
}

/**
 * Stops a run. The row changes first, so a step already under way can no
 * longer store anything; then the engine is told not to start another.
 */
export async function cancelAgentRun(access: WorkspaceAccess, id: string, engine: AgentEngine, now: Date = new Date()) {
  const run = await prisma.agentRun.findFirst({ where: { id, ...scope(access) }, select: { workflowRunId: true } });
  if (!run) throw new AgentRunError("Job not found", 404);
  const { count } = await prisma.agentRun.updateMany({
    where: { id, ...scope(access), state: { in: LIVE_STATES } },
    data: { state: "cancelled", finishedAt: now },
  });
  if (count === 1 && run.workflowRunId) {
    await engine.cancel(run.workflowRunId).catch((error) => console.error("[agent] cancel:", error));
  }
}

/** Carries a failed run on from the step it stopped at. */
export async function retryAgentRun(access: WorkspaceAccess, id: string, engine: AgentEngine, now: Date = new Date()) {
  const run = await prisma.agentRun.findFirst({
    where: { id, ...scope(access) },
    select: { state: true, stepCount: true },
  });
  if (!run) throw new AgentRunError("Job not found", 404);
  if (run.state !== "failed") throw new AgentRunError("Only a failed job can be retried", 409);
  await failStaleAgentRuns(access, now);

  await withSlot(access, async (slot) => {
    const { count } = await prisma.agentRun.updateMany({
      where: { id, ...scope(access), state: "failed" },
      data: { state: "queued", slot, errorCode: null, finishedAt: null, heartbeatAt: now },
    });
    if (count !== 1) throw new AgentRunError("Only a failed job can be retried", 409);
  });
  await launch(access, engine, id, run.stepCount);
}
