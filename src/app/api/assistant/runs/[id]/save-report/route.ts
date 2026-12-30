import { NextResponse } from "next/server";
import { ReportError, saveReport } from "@/lib/agent/report-service";
import { handleRouteError } from "@/lib/api";
import { requireWorkspace } from "@/lib/auth-guard";
import { getLocale, getT } from "@/lib/i18n/server";
import { runIngestion } from "@/lib/ingest/pipeline";

export const maxDuration = 60;

interface Params {
  params: Promise<{ id: string }>;
}

/** Keeps the job's report as a document and indexes it in the same request. */
export async function POST(_request: Request, { params }: Params) {
  try {
    const access = await requireWorkspace();
    const { id } = await params;
    const [t, locale] = await Promise.all([getT(), getLocale()]);
    const { documentId, created } = await saveReport(access, id, t, locale);
    if (created) await runIngestion(documentId).catch(() => undefined);
    return NextResponse.json({ documentId }, { status: created ? 201 : 200 });
  } catch (error) {
    if (error instanceof ReportError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return handleRouteError(error, "POST /api/assistant/runs/[id]/save-report");
  }
}
