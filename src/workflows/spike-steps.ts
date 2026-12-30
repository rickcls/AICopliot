import "server-only";
import { getStepMetadata } from "workflow";
import { prisma } from "@/lib/db";

/**
 * THROWAWAY spike for AGENT_PLAN.md phase 1a. Never merge.
 *
 * Imports `server-only` and the Prisma client on purpose: the real design runs
 * `advanceRun` inside a step, and this shows whether a step bundle can. The
 * only query is `SELECT 1`; nothing is written.
 */

const region = () => process.env.VERCEL_REGION ?? "local";

export async function probeStep() {
  "use step";
  const { attempt } = getStepMetadata();
  if (attempt === 1) throw new Error("Planned first failure, to see the retry");

  let database = "ok";
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch (error) {
    // The class name only: a driver message can carry a host name.
    database = error instanceof Error ? error.constructor.name : "failed";
  }
  return { attempt, region: region(), node: process.version, database };
}

export async function slowStep(index: number, seconds: number) {
  "use step";
  const started = Date.now();
  await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  return { index, region: region(), ranSeconds: Math.round((Date.now() - started) / 1000) };
}
