import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/** An in-memory `AssistantUsage`, enough for the queries the limits make. */
interface Row {
  id: string;
  workspaceId: string;
  userId: string;
  totalTokens: number;
  createdAt: Date;
}
interface Where {
  id?: string | { not: string };
  workspaceId?: string;
  userId?: string;
  createdAt?: { gte: Date };
}
let rows: Row[] = [];
let nextId = 0;
const matches = (row: Row, where: Where) =>
  (typeof where.id === "string" ? row.id === where.id : row.id !== where.id?.not) &&
  (!where.workspaceId || row.workspaceId === where.workspaceId) &&
  (!where.userId || row.userId === where.userId) &&
  (!where.createdAt || row.createdAt >= where.createdAt.gte);

vi.mock("@/lib/db", () => ({
  prisma: {
    assistantUsage: {
      create: async ({ data }: { data: Omit<Row, "id" | "totalTokens"> }) => {
        const row = { id: `u${++nextId}`, totalTokens: 0, ...data };
        rows.push(row);
        return { id: row.id };
      },
      count: async ({ where }: { where: Where }) => rows.filter((row) => matches(row, where)).length,
      aggregate: async ({ where }: { where: Where }) => ({
        _sum: { totalTokens: rows.filter((row) => matches(row, where)).reduce((sum, row) => sum + row.totalTokens, 0) },
      }),
      deleteMany: async ({ where }: { where: Where }) => {
        rows = rows.filter((row) => !matches(row, where));
      },
      updateMany: async ({ where, data }: { where: Where; data: { totalTokens: number } }) => {
        rows.filter((row) => matches(row, where)).forEach((row) => (row.totalTokens = data.totalTokens));
      },
    },
  },
}));

const {
  limitExceeded,
  recordAssistantTokens,
  reserveAssistantTurn,
  ASSISTANT_TURNS_PER_MINUTE,
  ASSISTANT_TURNS_PER_DAY,
  ASSISTANT_TOKENS_PER_DAY,
} = await import("@/lib/assistant/limits");

describe("assistant usage limits", () => {
  it("allows a turn under every cap", () => {
    expect(limitExceeded({ turnsLastMinute: 0, turnsLastDay: 0, tokensLastDay: 0 })).toBeNull();
  });

  it("stops a burst, a day's turns, and a day's tokens, in that order", () => {
    expect(
      limitExceeded({
        turnsLastMinute: ASSISTANT_TURNS_PER_MINUTE,
        turnsLastDay: 0,
        tokensLastDay: 0,
      }),
    ).toBe("minute");
    expect(
      limitExceeded({
        turnsLastMinute: 0,
        turnsLastDay: ASSISTANT_TURNS_PER_DAY,
        tokensLastDay: 0,
      }),
    ).toBe("day");
    expect(
      limitExceeded({
        turnsLastMinute: 0,
        turnsLastDay: 0,
        tokensLastDay: ASSISTANT_TOKENS_PER_DAY,
      }),
    ).toBe("tokens");
  });
});

describe("taking a turn from the allowance", () => {
  const rick = { workspaceId: "ws", workspaceName: "Ops", userId: "rick", role: "member" as const };
  const ann = { ...rick, userId: "ann" };
  const now = new Date("2026-12-30T02:00:00Z");

  beforeEach(() => {
    rows = [];
  });

  it("allows the cap and no more, without charging for a refused turn", async () => {
    for (let turn = 0; turn < ASSISTANT_TURNS_PER_MINUTE; turn++) {
      expect((await reserveAssistantTurn(rick, now)).ok).toBe(true);
    }
    expect(await reserveAssistantTurn(rick, now)).toEqual({ ok: false, limit: "minute" });
    expect(rows).toHaveLength(ASSISTANT_TURNS_PER_MINUTE);
    expect((await reserveAssistantTurn(ann, now)).ok).toBe(true);
  });

  it("never lets a burst of parallel requests past the cap", async () => {
    const burst = await Promise.all(
      Array.from({ length: ASSISTANT_TURNS_PER_MINUTE + 5 }, () => reserveAssistantTurn(rick, now)),
    );
    expect(burst.filter((turn) => turn.ok).length).toBeLessThanOrEqual(ASSISTANT_TURNS_PER_MINUTE);
  });

  it("stops at the day's tokens, and records them only on the caller's own turn", async () => {
    const first = await reserveAssistantTurn(rick, now);
    if (!first.ok) throw new Error("refused");
    await recordAssistantTokens(ann, first.id, 5);
    expect(rows[0].totalTokens).toBe(0);
    await recordAssistantTokens(rick, first.id, ASSISTANT_TOKENS_PER_DAY);
    expect(await reserveAssistantTurn(rick, now)).toEqual({ ok: false, limit: "tokens" });
  });
});
