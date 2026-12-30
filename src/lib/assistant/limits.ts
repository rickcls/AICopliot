import "server-only";
import { MAX_RUNS_PER_DAY } from "@/lib/agent/run-state";
import type { WorkspaceAccess } from "@/lib/auth-guard";
import { prisma } from "@/lib/db";

/**
 * Per-person caps on the assistant. A turn can make several model calls, so
 * without a ceiling a stuck loop or a burst of questions is an open cost.
 * Turns are counted in `AssistantUsage`, not in the messages: deleting a
 * conversation must not give the allowance back.
 */

export const ASSISTANT_TURNS_PER_MINUTE = 10;
export const ASSISTANT_TURNS_PER_DAY = 80;
export const ASSISTANT_TOKENS_PER_DAY = 200_000;

export type AssistantLimit = "minute" | "day" | "tokens";

export const LIMIT_MESSAGE: Record<AssistantLimit, string> = {
  minute: "Too many assistant requests. Wait a minute and try again.",
  day: "Today's assistant request limit has been reached. Try again tomorrow.",
  tokens: "Today's assistant usage limit has been reached. Try again tomorrow.",
};

export function limitExceeded(counts: {
  turnsLastMinute: number;
  turnsLastDay: number;
  tokensLastDay: number;
}): AssistantLimit | null {
  if (counts.turnsLastMinute >= ASSISTANT_TURNS_PER_MINUTE) return "minute";
  if (counts.turnsLastDay >= ASSISTANT_TURNS_PER_DAY) return "day";
  if (counts.tokensLastDay >= ASSISTANT_TOKENS_PER_DAY) return "tokens";
  return null;
}

/**
 * Takes one turn from the person's allowance, or says which cap is spent. The
 * row is written before the others are counted, so a burst of parallel
 * requests cannot all pass the same check.
 */
export async function reserveAssistantTurn(
  access: WorkspaceAccess,
  now: Date,
): Promise<{ ok: true; id: string } | { ok: false; limit: AssistantLimit }> {
  const owner = { workspaceId: access.workspaceId, userId: access.userId, kind: "turn" };
  const row = await prisma.assistantUsage.create({
    data: { ...owner, createdAt: now },
    select: { id: true },
  });
  const others = { ...owner, id: { not: row.id } };
  const minuteAgo = new Date(now.getTime() - 60_000);
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60_000);
  const [turnsLastMinute, turnsLastDay, tokens] = await Promise.all([
    prisma.assistantUsage.count({ where: { ...others, createdAt: { gte: minuteAgo } } }),
    prisma.assistantUsage.count({ where: { ...others, createdAt: { gte: dayAgo } } }),
    prisma.assistantUsage.aggregate({
      where: { ...others, createdAt: { gte: dayAgo } },
      _sum: { totalTokens: true },
    }),
  ]);
  const limit = limitExceeded({
    turnsLastMinute,
    turnsLastDay,
    tokensLastDay: tokens._sum.totalTokens ?? 0,
  });
  if (!limit) return { ok: true, id: row.id };
  // A refused turn costs nothing, so it does not count against the next one.
  await prisma.assistantUsage.deleteMany({ where: { id: row.id, ...owner } });
  return { ok: false, limit };
}

export async function recordAssistantTokens(access: WorkspaceAccess, id: string, totalTokens: number) {
  await prisma.assistantUsage.updateMany({
    where: { id, workspaceId: access.workspaceId, userId: access.userId },
    data: { totalTokens },
  });
}

/**
 * Takes one background job from the day's allowance. Jobs are counted apart
 * from instant turns: one job reads far more than a day of quick questions,
 * and is capped on its own steps, time, and cost.
 */
export async function reserveAgentRun(access: WorkspaceAccess, now: Date): Promise<{ ok: true; id: string } | { ok: false }> {
  const owner = { workspaceId: access.workspaceId, userId: access.userId, kind: "run" };
  const row = await prisma.assistantUsage.create({ data: { ...owner, createdAt: now }, select: { id: true } });
  const today = await prisma.assistantUsage.count({
    where: { ...owner, id: { not: row.id }, createdAt: { gte: new Date(now.getTime() - 24 * 60 * 60_000) } },
  });
  if (today < MAX_RUNS_PER_DAY) return { ok: true, id: row.id };
  await releaseAgentRun(access, row.id);
  return { ok: false };
}

/** Gives back a job that never started. */
export async function releaseAgentRun(access: WorkspaceAccess, id: string) {
  await prisma.assistantUsage.deleteMany({ where: { id, workspaceId: access.workspaceId, userId: access.userId } });
}
