import { describe, expect, it } from "vitest";
import { freeSlot, isStale, MAX_ACTIVE_MS, MAX_RUN_STEPS, reachedLimit, STALE_AFTER_MS } from "@/lib/agent/run-state";
import { SourceRegistry } from "@/lib/assistant/protocol";

describe("run limits", () => {
  it("hands out the first free slot, and none past three", () => {
    expect(freeSlot([])).toBe(1);
    expect(freeSlot([1, 3])).toBe(2);
    expect(freeSlot([1, 2, 3])).toBeNull();
  });

  it("leaves room for the last call inside the step limit", () => {
    const fresh = { stepCount: 0, activeMs: 0, costCredits: 0 };
    expect(reachedLimit(fresh)).toBeNull();
    expect(reachedLimit({ ...fresh, stepCount: MAX_RUN_STEPS - 1 })).toBe("steps");
    expect(reachedLimit({ ...fresh, activeMs: MAX_ACTIVE_MS })).toBe("time");
  });

  it("calls only a live run stale", () => {
    const old = new Date(0);
    const now = new Date(STALE_AFTER_MS + 1);
    expect(isStale({ state: "running", heartbeatAt: old }, now)).toBe(true);
    expect(isStale({ state: "done", heartbeatAt: old }, now)).toBe(false);
    expect(isStale({ state: "running", heartbeatAt: now }, now)).toBe(false);
  });
});

describe("labels kept between steps", () => {
  it("reads back the same labels and carries on numbering", () => {
    const first = new SourceRegistry();
    first.add("P", "project:a", (label) => ({ label, kind: "project" as const, projectId: "a", name: "A" }));

    const second = SourceRegistry.restore(JSON.parse(JSON.stringify(first.snapshot())));

    expect(second.add("P", "project:a", () => ({ label: "x", kind: "project" as const, projectId: "a", name: "A" })).label).toBe("P1");
    expect(second.add("P", "project:b", (label) => ({ label, kind: "project" as const, projectId: "b", name: "B" })).label).toBe("P2");
  });
});
