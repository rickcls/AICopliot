import { NextResponse } from "next/server";
import { getAgentRun } from "@/lib/agent/service";
import { handleRouteError } from "@/lib/api";
import { requireWorkspace } from "@/lib/auth-guard";

interface Params {
  params: Promise<{ id: string }>;
}

/** The caller's own job only; anyone else's id matches nothing. */
export async function GET(_request: Request, { params }: Params) {
  try {
    const access = await requireWorkspace();
    const { id } = await params;
    const run = await getAgentRun(access, id);
    if (!run) return NextResponse.json({ error: "Job not found" }, { status: 404 });
    return NextResponse.json({ run });
  } catch (error) {
    return handleRouteError(error, "GET /api/assistant/runs/[id]");
  }
}
