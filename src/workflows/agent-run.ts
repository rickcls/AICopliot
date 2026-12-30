import { advanceStep, failStep } from "./agent-run-steps";

/** A ceiling on the engine's own loop; the run's limits stop it well before. */
const MAX_CALLS = 40;

/**
 * Drives one background run, a step at a time, after the request that started
 * it has ended. All state is in the database; this holds only the id.
 */
export async function agentRunWorkflow(runId: string, fromStep: number) {
  "use workflow";
  for (let position = fromStep; position < fromStep + MAX_CALLS; position++) {
    try {
      if ((await advanceStep(runId, position)) === "stop") return;
    } catch {
      // The step's own retries are spent.
      await failStep(runId);
      return;
    }
  }
  await failStep(runId);
}
