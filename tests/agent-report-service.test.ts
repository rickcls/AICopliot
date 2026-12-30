import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDb } from "./helpers/fake-db";

/**
 * Keeping a report as a document: only the person's own finished job, once,
 * and into a place they can see. Marks come from what the run actually read.
 */

const db = createFakeDb();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ prisma: db.prisma }));
vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
const mockStore = vi.fn(async (input: { buffer: Buffer }) => {
  const created = await db.prisma.document.create({ data: { workspaceId: "ws-1", body: input.buffer.toString(), storageKey: "k" } });
  return { ok: true as const, id: created.id as string };
});
vi.mock("@/lib/documents/store", () => ({ storeDocument: mockStore }));
vi.mock("@/lib/storage", () => ({ getStorage: () => ({ delete: vi.fn(async () => undefined) }) }));
vi.mock("@/lib/pm/personal-project", () => ({ getOrCreatePersonalProject: vi.fn(async () => ({ id: "personal", name: "Mine" })) }));

const { saveReport, withReports } = await import("@/lib/agent/report-service");
const { createTranslator } = await import("@/lib/i18n/translate");
const { en } = await import("@/lib/i18n/dictionaries/en");

const t = createTranslator("en", en, en);
const access = { workspaceId: "ws-1", userId: "u-1", user: { id: "u-1", email: "r@example.com", name: "R" } } as never;

async function finishedRun(userId = "u-1", state = "done") {
  await db.prisma.assistantThread.create({ data: { id: "thread-1", workspaceId: "ws-1", userId } });
  await db.prisma.assistantMessage.create({
    data: {
      id: "message-1",
      threadId: "thread-1",
      role: "assistant",
      content: "# Quotes\n\nAlpha is HK$48,000 [S1], which is HK$4,000 less.",
      sources: [{ label: "S1", kind: "document", documentId: "d1", chunkId: "c1", filename: "alpha.pdf", pageNumber: 1, excerpt: "x" }],
      thread: { workspaceId: "ws-1", userId },
    },
  });
  await db.prisma.agentRun.create({
    data: {
      id: "run-1",
      workspaceId: "ws-1",
      userId,
      threadId: "thread-1",
      goal: "Compare the quotes",
      state,
      slot: 1,
      messageId: "message-1",
      reportDocumentId: null,
      context: { projectId: null, today: "2026-12-30" },
      registry: {
        sources: [{ label: "S1", kind: "document", content: "Alpha quotes HK$48,000." }],
        keys: [],
        counters: {},
      },
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  db.reset();
});

describe("saveReport", () => {
  it("saves the report once, with footnotes and what needs checking", async () => {
    await finishedRun();

    const first = await saveReport(access, "run-1", t, "en");
    const again = await saveReport(access, "run-1", t, "en");

    expect(first.created).toBe(true);
    expect(again).toEqual({ documentId: first.documentId, created: false });
    expect(mockStore).toHaveBeenCalledTimes(1);
    expect(mockStore.mock.calls[0][0]).toMatchObject({ projectId: "personal", filename: "Quotes.md", mimeType: "text/markdown" });
    const body = db.rows("document")[0].body as string;
    expect(body).toContain("HK$48,000 [^1]");
    expect(body).toContain("[^1]: alpha.pdf, page 1");
    expect(body).toContain("not in the cited sources: HK$4,000");
  });

  it.each([
    ["another person's", "u-2", "done"],
    ["an unfinished", "u-1", "running"],
  ])("refuses %s run", async (_name, userId, state) => {
    await finishedRun(userId, state);
    await expect(saveReport(access, "run-1", t, "en")).rejects.toThrow("Report not found");
    expect(mockStore).not.toHaveBeenCalled();
  });
});

describe("withReports", () => {
  it("marks the report message, checking figures against what the run read", async () => {
    await finishedRun();
    const [message] = await withReports(access, "thread-1", [
      { id: "message-1", content: "# Quotes\n\nAlpha is HK$48,000 [S1], which is HK$4,000 less." } as never,
    ]);

    expect(message.report).toMatchObject({ runId: "run-1", title: "Quotes", documentId: null });
    expect(message.report!.marks).toEqual([{ at: "1", unsourced: false, missing: ["HK$4,000"] }]);
  });
});
