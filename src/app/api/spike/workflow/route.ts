import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getRun, start } from "workflow/api";
import { getWorld } from "workflow/runtime";
import { spikeWorkflow } from "@/workflows/spike";

/**
 * THROWAWAY spike. Never merge. The repository is public, so starting a run
 * needs a token of which only the hash is here, and production answers 404.
 */
const TOKEN_HASH = "376f1892e97caaf9606d2e63d0513f75b2a788c712723f5eb4200c50bc643e16";

function refused(request: Request) {
  if (process.env.VERCEL_ENV === "production") return true;
  const given = createHash("sha256").update(request.headers.get("x-spike-token") ?? "").digest();
  return !timingSafeEqual(given, Buffer.from(TOKEN_HASH, "hex"));
}

const notFound = () => new NextResponse(null, { status: 404 });
const clamp = (value: unknown, max: number, fallback: number) =>
  Math.min(max, Math.max(1, Math.trunc(Number(value) || fallback)));
const runId = (request: Request) => new URL(request.url).searchParams.get("id") ?? "";

export async function POST(request: Request) {
  if (refused(request)) return notFound();
  const body = (await request.json().catch(() => ({}))) as { steps?: unknown; seconds?: unknown };
  const run = await start(spikeWorkflow, [clamp(body.steps, 6, 1), clamp(body.seconds, 90, 5)]);
  return NextResponse.json({ runId: run.runId, region: process.env.VERCEL_REGION ?? "local" });
}

export async function GET(request: Request) {
  if (refused(request)) return notFound();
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
  if (refused(request)) return notFound();
  await getRun(runId(request)).cancel();
  return NextResponse.json({ cancelled: true, at: new Date().toISOString() });
}
