import "server-only";
import { advanceRun, failRun, type AdvanceOutcome } from "@/lib/agent/advance";

/**
 * The workflow's steps. Only ids and numbers cross this boundary: the engine
 * stores each step's inputs and outputs, and a run's documents, notes, and
 * prompts stay in our own database.
 */

export async function advanceStep(runId: string, position: number): Promise<AdvanceOutcome> {
  "use step";
  return advanceRun(runId, position);
}

export async function failStep(runId: string): Promise<void> {
  "use step";
  await failRun(runId, "step_failed");
}
