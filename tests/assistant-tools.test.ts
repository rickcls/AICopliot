import { beforeEach, describe, expect, it, vi } from "vitest";

const mockPrisma = {
  capture: { findMany: vi.fn() },
  task: { findFirst: vi.fn() },
  documentChunk: { findMany: vi.fn() },
};
const { mockEnv } = vi.hoisted(() => ({
  mockEnv: vi.fn(() => ({ RAG_MIN_SCORE: 0.25, TAVILY_API_KEY: undefined as string | undefined })),
}));
vi.mock("@/lib/db", () => ({ prisma: mockPrisma }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/env", () => ({ getEnv: () => mockEnv() }));
const mockMyTasks = vi.fn();
vi.mock("@/lib/pm/my-work", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pm/my-work")>()),
  getMyOpenTasks: mockMyTasks,
}));
const mockDraft = vi.fn();
vi.mock("@/lib/email/service", () => ({ draftEmail: mockDraft }));
vi.mock("@/lib/rag/retrieve", () => ({ retrieveChunks: vi.fn(async () => []) }));

const { runTool } = await import("@/lib/assistant/tools");
const { SourceRegistry } = await import("@/lib/assistant/protocol");

const access = {
  workspaceId: "ws-1",
  workspaceName: "Ops",
  userId: "u-1",
  role: "member" as const,
  user: { id: "u-1", email: "r@example.com", name: "R" },
};
const today = new Date("2026-10-16T00:00:00Z");

function context(scope: { projectId: string | null; documentIds: string[] } = { projectId: null, documentIds: [] }) {
  return { access, registry: new SourceRegistry(), today, draftIds: [] as string[], scope };
}

function task(id: string, due: string | null, category: "open" | "blocked" = "open") {
  return {
    id,
    title: `Task ${id}`,
    dueDate: due ? new Date(`${due}T00:00:00Z`) : null,
    priority: "medium",
    estimatedHours: null,
    updatedAt: new Date("2026-10-15T00:00:00Z"),
    status: { key: "todo", label: "To do", category },
    project: { id: "p1", name: "Ops" },
    comments: [],
    snoozes: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockEnv.mockReturnValue({ RAG_MIN_SCORE: 0.25, TAVILY_API_KEY: undefined });
});

describe("assistant tools", () => {
  it("searches only the caller's own notes", async () => {
    mockPrisma.capture.findMany.mockResolvedValue([
      { id: "cap-1", body: "Peter said the contract needs legal review", localDate: today },
    ]);
    const ctx = context();
    const outcome = await runTool("search_notes", { query: "contract" }, ctx);

    expect(mockPrisma.capture.findMany.mock.calls[0][0].where).toMatchObject({ workspaceId: "ws-1", userId: "u-1" });
    expect(outcome.text).toContain("[N1]");
    expect(outcome.text).not.toContain("cap-1");
    expect(ctx.registry.get("N1")).toMatchObject({ kind: "note", captureId: "cap-1" });
  });

  it("lists this week's tasks by label, keeping one label per task", async () => {
    mockMyTasks.mockResolvedValue([task("a", "2026-10-16"), task("b", "2026-10-20"), task("c", "2026-12-01")]);
    const ctx = context();
    const outcome = await runTool("list_my_tasks", { filter: "week" }, ctx);

    expect(outcome.summary).toBe("2");
    expect(outcome.text).toMatch(/^T1: Task a/);
    expect(outcome.text).not.toContain("Task c");
    await runTool("list_my_tasks", { filter: "open" }, ctx);
    expect(ctx.registry.get("T1")).toMatchObject({ taskId: "a" });
    expect(ctx.registry.get("T3")).toMatchObject({ taskId: "c" });
  });

  it("finds a task by the words in its title and skips the rest", async () => {
    mockMyTasks.mockResolvedValue([
      { ...task("task-secret-a", "2026-10-20"), title: "提交月報" },
      { ...task("b", "2026-10-16"), title: "Send quote" },
    ]);
    const ctx = context();
    const outcome = await runTool("find_tasks", { query: "月報" }, ctx);

    expect(outcome.summary).toBe("1");
    expect(outcome.text).toContain("T1: 提交月報");
    expect(outcome.text).not.toContain("Send quote");
    expect(outcome.text).not.toContain("task-secret-a");
    expect(ctx.registry.get("T1")).toMatchObject({ kind: "task", taskId: "task-secret-a" });

    const again = await runTool("find_tasks", { query: "月報" }, ctx);
    expect(again.text).toMatch(/^T1:/);
    expect(ctx.registry.get("T2")).toBeUndefined();
  });

  it("does not invent a task label when nothing matches", async () => {
    mockMyTasks.mockResolvedValue([task("a", "2026-10-20")]);
    const outcome = await runTool("find_tasks", { query: "月報" }, context());
    expect(outcome.summary).toBe("0");
    expect(outcome.text).toContain("Do not invent a T label");
  });

  it("will not read a task by a label it never issued", async () => {
    const outcome = await runTool("get_task", { task: "T9" }, context());
    expect(outcome.text).toContain("Unknown task label");
    expect(mockPrisma.task.findFirst).not.toHaveBeenCalled();
  });

  it("answers bad input with text the model can correct", async () => {
    const outcome = await runTool("search_documents", { query: "" }, context());
    expect(outcome.text).toContain("Invalid input");
  });

  it("saves a draft and labels it, never sends", async () => {
    mockDraft.mockResolvedValue({ id: "draft-1", subject: "Quote", body: "Hi Peter", flags: [] });
    const ctx = context();
    const outcome = await runTool("draft_email", { purpose: "follow_up", key_points: "chase the quote" }, ctx);

    expect(outcome.text).toContain("[D1] Draft saved");
    expect(outcome.text).toContain("Not sent");
    expect(ctx.draftIds).toEqual(["draft-1"]);
    expect(mockDraft.mock.calls[0][1]).toMatchObject({ purpose: "follow_up", keyPoints: "chase the quote" });
  });

  it("gives a draft the remaining time, and keeps the turn if drafting throws", async () => {
    mockDraft.mockRejectedValue(new Error("writer timed out"));
    const ctx = { ...context(), timeoutMs: 12_000 };
    const outcome = await runTool("draft_email", { purpose: "follow_up", key_points: "chase the quote" }, ctx);

    expect(mockDraft.mock.calls[0][2]).toMatchObject({ timeoutMs: 12_000 });
    expect(outcome.summary).toBe("failed");
    expect(outcome.text).toContain("The tool failed");
    expect(ctx.draftIds).toEqual([]);
  });

  it("labels https hits as W and drops anything that is not https", async () => {
    mockEnv.mockReturnValue({ RAG_MIN_SCORE: 0.25, TAVILY_API_KEY: "tavily-test" });
    const fetchMock = vi.fn(async () =>
      Response.json({
        results: [
          { title: "One", url: "https://example.com/one", content: "first snippet" },
          { title: "Two", url: "https://example.com/two", content: "second" },
          { title: "Three", url: "https://example.com/three", content: "third" },
          { title: "Four", url: "https://example.com/four", content: "fourth" },
          { title: "Five", url: "https://example.com/five", content: "fifth" },
          { title: "Script", url: "javascript:alert(1)", content: "must not be labelled" },
          { title: "Plain", url: "http://example.com/plain", content: "must not be labelled" },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const ctx = context();

    const outcome = await runTool("search_web", { query: "ABC quotation" }, ctx);

    expect(outcome.summary).toBe("5");
    expect(outcome.text).toContain("[W1] One\nhttps://example.com/one\nfirst snippet");
    expect(outcome.text).toContain("[W5]");
    expect(outcome.text).not.toContain("javascript:");
    expect(outcome.text).not.toContain("http://example.com");
    expect(outcome.text).not.toContain("ws-1");
    expect(outcome.text).not.toContain("tavily-test");
    expect(ctx.registry.get("W1")).toMatchObject({ kind: "web", url: "https://example.com/one" });
    expect(ctx.registry.get("W6")).toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.tavily.com/search");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toMatchObject({
      query: "ABC quotation",
      max_results: 5,
      include_raw_content: false,
    });
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tavily-test");
    vi.unstubAllGlobals();
  });
});

describe("a question pinned in the composer", () => {
  const embeddings = { modelName: "fake", dimensions: 3, embed: vi.fn(async () => [[0.1, 0.2, 0.3]]) };
  const passage = (id: string, score: number) => ({
    id,
    documentId: "doc-attached",
    filename: "報價.md",
    content: "Quote with 3 years of maintenance",
    chunkIndex: 0,
    pageNumber: null,
    sectionTitle: null,
    score,
    lexicalScore: 0,
    matchType: "semantic",
  });

  it("searches only the attached documents, and keeps their passages even when the wording scores low", async () => {
    const { retrieveChunks } = await import("@/lib/rag/retrieve");
    vi.mocked(retrieveChunks).mockResolvedValue([passage("chunk-1", 0.05)] as never);
    const ctx = { ...context({ projectId: "p1", documentIds: ["doc-attached"] }), embeddings };

    const outcome = await runTool("search_documents", { query: "summarise this" }, ctx);

    expect(vi.mocked(retrieveChunks).mock.calls[0].slice(4)).toEqual([null, ["doc-attached"]]);
    expect(outcome.summary).toBe("1");
    expect(outcome.text).toContain("[S1] (file: 報價.md)");
  });

  it("keeps searches in the chosen project, whatever project the model names", async () => {
    const { retrieveChunks } = await import("@/lib/rag/retrieve");
    vi.mocked(retrieveChunks).mockResolvedValue([passage("chunk-1", 0.05)] as never);
    const ctx = { ...context({ projectId: "p-chosen", documentIds: [] }), embeddings };
    ctx.registry.add("P", "project:p-other", (label) => ({ label, kind: "project" as const, projectId: "p-other", name: "Other" }));

    const outcome = await runTool("search_documents", { query: "maintenance", project: "P1" }, ctx);

    expect(vi.mocked(retrieveChunks).mock.calls[0].slice(4)).toEqual(["p-chosen", null]);
    // Without attachments the evidence bar still applies.
    expect(outcome.summary).toBe("0");
  });

  it("lists and finds only the chosen project's tasks", async () => {
    mockMyTasks.mockResolvedValue([
      task("a", "2026-10-20"),
      { ...task("b", "2026-10-20"), project: { id: "p2", name: "Client" } },
    ]);
    const ctx = context({ projectId: "p2", documentIds: [] });

    const listed = await runTool("list_my_tasks", { filter: "open" }, ctx);
    expect(listed.summary).toBe("1");
    expect(listed.text).toContain("Task b");
    expect(listed.text).not.toContain("Task a");

    const found = await runTool("find_tasks", { query: "Task" }, ctx);
    expect(found.text).not.toContain("Task a");
  });
});
