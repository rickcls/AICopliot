/**
 * The limits of a background run, and the decisions that follow from them.
 * Pure, so each is tested without a database or a model.
 */

export const MAX_RUN_STEPS = 25;
export const MAX_ACTIVE_MS = 10 * 60_000;
/** OpenRouter reports cost in credits, one to a US dollar. */
export const MAX_COST_CREDITS = 0.5;
export const MAX_RUNS_PER_DAY = 10;
export const MAX_CONCURRENT_RUNS = 3;
/** A run with no heartbeat this long was killed mid-step and will not finish. */
export const STALE_AFTER_MS = 5 * 60_000;

export const LIVE_STATES: ("queued" | "running")[] = ["queued", "running"];

export function isLive(state: string): boolean {
  return (LIVE_STATES as string[]).includes(state);
}

/** The first of slots 1–3 not in use, or null when three jobs are already going. */
export function freeSlot(taken: readonly number[]): number | null {
  for (let slot = 1; slot <= MAX_CONCURRENT_RUNS; slot++) {
    if (!taken.includes(slot)) return slot;
  }
  return null;
}

export type RunLimit = "steps" | "time" | "cost";

/**
 * Which limit means the next call has to be the answer. The step limit leaves
 * room for that last call, so a run makes at most `MAX_RUN_STEPS` calls.
 */
export function reachedLimit(run: { stepCount: number; activeMs: number; costCredits: number }): RunLimit | null {
  if (run.stepCount >= MAX_RUN_STEPS - 1) return "steps";
  if (run.activeMs >= MAX_ACTIVE_MS) return "time";
  if (run.costCredits >= MAX_COST_CREDITS) return "cost";
  return null;
}

export function isStale(run: { state: string; heartbeatAt: Date }, now: Date): boolean {
  return isLive(run.state) && now.getTime() - run.heartbeatAt.getTime() > STALE_AFTER_MS;
}
