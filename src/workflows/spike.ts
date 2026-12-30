import { probeStep, slowStep } from "./spike-steps";

/**
 * THROWAWAY spike. Several slow steps in a row, so the run can outlast one
 * function's ceiling while no single step does.
 */
export async function spikeWorkflow(steps: number, seconds: number) {
  "use workflow";
  const probe = await probeStep();
  const results = [];
  for (let index = 0; index < steps; index++) results.push(await slowStep(index, seconds));
  return { probe, results };
}
