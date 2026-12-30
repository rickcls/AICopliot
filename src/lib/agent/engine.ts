import "server-only";
import { getRun, start } from "workflow/api";
import type { AgentEngine } from "@/lib/agent/service";
import { agentRunWorkflow } from "@/workflows/agent-run";

/** The only file that knows runs are driven by Vercel Workflows. */
export const workflowEngine: AgentEngine = {
  async start(runId, fromStep) {
    const run = await start(agentRunWorkflow, [runId, fromStep]);
    return run.runId;
  },
  async cancel(workflowRunId) {
    await getRun(workflowRunId).cancel();
  },
};
