import { NextResponse } from "next/server";
import { getRun, start } from "workflow/api";
import { getWorld } from "workflow/runtime";
import { spikeWorkflow } from "@/workflows/spike";

/**
 * THROWAWAY spike. Never merge. It has no guard of its own: it relies on the
 * preview sitting behind Vercel Authentication, and production answers 404.
 */
const refused = () => process.env.VERCEL_ENV === "production";

const notFound = () => new NextResponse(null, { status: 404 });
const clamp = (value: unknown, max: number, fallback: number) =>
  Math.min(max, Math.max(1, Math.trunc(Number(value) || fallback)));
const runId = (request: Request) => new URL(request.url).searchParams.get("id") ?? "";

export async function POST(request: Request) {
  if (refused()) return notFound();
  const body = (await request.json().catch(() => ({}))) as { steps?: unknown; seconds?: unknown };
  const run = await start(spikeWorkflow, [clamp(body.steps, 6, 1), clamp(body.seconds, 90, 5)]);
  return NextResponse.json({ runId: run.runId, region: process.env.VERCEL_REGION ?? "local" });
}

export async function GET(request: Request) {
  if (refused()) return notFound();
  const id = runId(request);
  const run = getRun(id);
  const status = await run.status;
  const world = await getWorld();
  const events = await world.events.list({ runId: id });
  return NextResponse.json({
    status,
    result: status === "completed" ? await run.returnValue : null,
    events: events.data.map((event) => ({ type: event.eventType, at: event.createdAt })),
  });
}

export async function DELETE(request: Request) {
  if (refused()) return notFound();
  await getRun(runId(request)).cancel();
  return NextResponse.json({ cancelled: true, at: new Date().toISOString() });
}
