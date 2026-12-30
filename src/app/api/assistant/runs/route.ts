import { NextResponse } from "next/server";
import { workflowEngine } from "@/lib/agent/engine";
import { AgentRunError, startAgentRun } from "@/lib/agent/service";
import { AssistantError } from "@/lib/assistant/service";
import { handleRouteError } from "@/lib/api";
import { requireWorkspace } from "@/lib/auth-guard";
import { assistantQuestionSchema } from "@/lib/schemas";

export const maxDuration = 60;

/** Hands the assistant a job that carries on after this request has ended. */
export async function POST(request: Request) {
  try {
    const access = await requireWorkspace();
    const body = await request.json().catch(() => null);
    const parsed = assistantQuestionSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
    }
    const started = await startAgentRun(access, parsed.data, { engine: workflowEngine });
    return NextResponse.json(started, { status: 201 });
  } catch (error) {
    if (error instanceof AgentRunError || error instanceof AssistantError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return handleRouteError(error, "POST /api/assistant/runs");
  }
}
