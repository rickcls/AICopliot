import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDb } from "./helpers/fake-db";

/** Starting, stopping, and retrying: the caps, and that a run is its owner's alone. */

const db = createFakeDb();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ OPENROUTER_CHAT_MODEL: "fake", TAVILY_API_KEY: undefined }) }));
vi.mock("@/lib/auth-guard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth-guard")>()),
  getUserPreferences: vi.fn(async () => ({ locale: "en", timeZone: "Asia/Hong_Kong" })),
}));

const service = await import("@/lib/agent/service");
const { MAX_RUNS_PER_DAY, STALE_AFTER_MS } = await import("@/lib/agent/run-state");

const access = {
  workspaceId: "ws-1",
  workspaceName: "Ops",
  userId: "u-1",
  role: "member" as const,
  user: { id: "u-1", email: "r@example.com", name: "R" },
};
const NOW = new Date("2026-12-30T02:00:00Z");
const engine = { start: vi.fn(async () => "wf-1"), cancel: vi.fn(async () => undefined) };
const start = (question = "Compare the quotes") => service.startAgentRun(access, { question }, { engine, now: NOW });
const runs = () => db.rows("agentRun");

beforeEach(() => {
  vi.clearAllMocks();
  db.reset();
});

describe("startAgentRun", () => {
  it("gives the job its own conversation and starts it", async () => {
    const started = await start();

    expect(runs()).toMatchObject([{ state: "queued", slot: 1, userId: "u-1", workflowRunId: "wf-1", threadId: started.threadId }]);
    expect(runs()[0].context).toMatchObject({ today: "2026-12-30", webSearch: false });
    expect(db.rows("assistantMessage")).toMatchObject([{ role: "user", content: "Compare the quotes" }]);
    expect(engine.start).toHaveBeenCalledWith(started.runId, 0);
  });

  it("runs three at once and refuses the fourth, without charging for it", async () => {
    await start();
    await start();
    await start();

    await expect(start()).rejects.toMatchObject({ status: 409 });

    expect(runs().map((run) => run.slot)).toEqual([1, 2, 3]);
    expect(db.rows("assistantUsage")).toHaveLength(3);
  });

  it("never lets two requests at once take the same slot", async () => {
    await Promise.allSettled([start(), start(), start(), start(), start()]);

    const slots = runs().map((run) => run.slot).sort();
    expect(slots).toEqual([1, 2, 3]);
  });

  it("stops at the day's number of jobs, however the earlier ones ended", async () => {
    for (let i = 0; i < MAX_RUNS_PER_DAY; i++) {
      await start();
      runs().at(-1)!.state = "done";
    }
    db.rows("agentRun").length = 0; // deleting conversations gives nothing back

    await expect(start()).rejects.toMatchObject({ status: 429 });
  });

  it("marks the run failed when the engine cannot start it", async () => {
    engine.start.mockRejectedValueOnce(new Error("no queue"));

    await expect(start()).rejects.toMatchObject({ status: 502 });

    expect(runs()).toMatchObject([{ state: "failed", errorCode: "start_failed" }]);
  });
});

describe("stopping and retrying", () => {
  it("matches nothing for another person's run", async () => {
    const { runId } = await start();
    const other = { ...access, userId: "u-2" };

    expect(await service.getAgentRun(other, runId, NOW)).toBeNull();
    await expect(service.cancelAgentRun(other, runId, engine)).rejects.toMatchObject({ status: 404 });
    await expect(service.retryAgentRun(other, runId, engine)).rejects.toMatchObject({ status: 404 });
    expect(runs()[0].state).toBe("queued");
  });

  it("stops the record first, then the engine", async () => {
    const { runId } = await start();
    engine.cancel.mockImplementationOnce(async () => {
      expect(runs()[0].state).toBe("cancelled");
    });

    await service.cancelAgentRun(access, runId, engine);

    expect(engine.cancel).toHaveBeenCalledWith("wf-1");
  });

  it("carries a failed run on from the step it reached", async () => {
    const { runId } = await start();
    Object.assign(runs()[0], { state: "failed", errorCode: "step_failed", stepCount: 4 });

    await service.retryAgentRun(access, runId, engine, NOW);

    expect(runs()[0]).toMatchObject({ state: "queued", errorCode: null });
    expect(engine.start).toHaveBeenLastCalledWith(runId, 4);
  });

  it("retries only a failed run", async () => {
    const { runId } = await start();
    await expect(service.retryAgentRun(access, runId, engine)).rejects.toMatchObject({ status: 409 });
  });

  it("fails a run that stopped answering, which frees its slot", async () => {
    await start();
    const later = new Date(NOW.getTime() + STALE_AFTER_MS + 1);

    await service.failStaleAgentRuns(access, later);

    expect(runs()).toMatchObject([{ state: "failed", errorCode: "stalled" }]);
  });
});
