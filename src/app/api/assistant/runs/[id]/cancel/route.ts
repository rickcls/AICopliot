import { NextResponse } from "next/server";
import { workflowEngine } from "@/lib/agent/engine";
import { AgentRunError, cancelAgentRun, getAgentRun } from "@/lib/agent/service";
import { handleRouteError } from "@/lib/api";
import { requireWorkspace } from "@/lib/auth-guard";

export const maxDuration = 60;

interface Params {
  params: Promise<{ id: string }>;
}

/** Stops the job. The step under way finishes, but stores nothing. */
export async function POST(_request: Request, { params }: Params) {
  try {
    const access = await requireWorkspace();
    const { id } = await params;
    await cancelAgentRun(access, id, workflowEngine);
    return NextResponse.json({ run: await getAgentRun(access, id) });
  } catch (error) {
    if (error instanceof AgentRunError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return handleRouteError(error, "POST /api/assistant/runs/[id]/cancel");
  }
}
