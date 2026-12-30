import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The tools only a background job has. What is under test is their reach: a
 * label must have been issued, every read is re-scoped, a page is read only
 * from an address the run was given, and nothing is written.
 */

const prisma = {
  document: { findMany: vi.fn(), findFirst: vi.fn() },
  documentChunk: { findMany: vi.fn() },
  project: { findFirst: vi.fn() },
  task: { findMany: vi.fn() },
  taskComment: { findMany: vi.fn() },
};
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ prisma }));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ TAVILY_API_KEY: "test-key" }) }));
const mockContext = vi.fn();
vi.mock("@/lib/rag/project-context", () => ({ getProjectGroundingContext: mockContext }));

const { runAgentTool } = await import("@/lib/agent/tools");
const { SourceRegistry } = await import("@/lib/assistant/protocol");
const { agentActions, agentSystemPrompt } = await import("@/lib/agent/prompt");

type Registry = InstanceType<typeof SourceRegistry>;

function context(overrides: Record<string, unknown> = {}) {
  return {
    access: { workspaceId: "ws-1", userId: "u-1" },
    registry: new SourceRegistry(),
    today: new Date("2026-12-30T00:00:00Z"),
    draftIds: [],
    scope: { projectId: null, documentIds: [] },
    webSearch: true,
    ...overrides,
  } as unknown as Parameters<typeof runAgentTool>[2];
}

const file = (registry: Registry) =>
  registry.add("F", "file:doc-1", (label) => ({ label, kind: "file" as const, documentId: "doc-1", name: "alpha.pdf", projectName: null }));
const page = (registry: Registry, url = "https://example.com/grant") =>
  registry.add("W", `web:${url}`, (label) => ({ label, kind: "web" as const, title: url, url, excerpt: "" }));
const project = (registry: Registry) =>
  registry.add("P", "project:p-1", (label) => ({ label, kind: "project" as const, projectId: "p-1", name: "Sales" }));

beforeEach(() => vi.clearAllMocks());

describe("list_documents", () => {
  const row = { id: "doc-1", originalFilename: "alpha.pdf", title: null, summary: "A quote", chunkCount: 3, createdAt: new Date("2026-12-01"), project: null };

  it("leaves out colleagues' personal projects, and labels files that are not evidence", async () => {
    prisma.document.findMany.mockResolvedValue([row]);
    const ctx = context();

    const outcome = await runAgentTool("list_documents", {}, ctx);

    expect(outcome.text).toContain("[F1] alpha.pdf");
    expect(outcome.text).not.toContain("doc-1");
    const { where } = prisma.document.findMany.mock.calls[0][0];
    expect(where.workspaceId).toBe("ws-1");
    expect(where.OR[0]).toEqual({ projectId: null });
    expect(JSON.stringify(where.OR[1])).toContain("u-1");
  });

  it("matches any one of the words asked for", async () => {
    prisma.document.findMany.mockResolvedValue([row]);
    await runAgentTool("list_documents", { query: "alpha beta" }, context());

    const { where } = prisma.document.findMany.mock.calls[0][0];
    expect(where.AND[0].OR).toHaveLength(6);
  });

  it("lists only the attached files when the person attached some", async () => {
    prisma.document.findMany.mockResolvedValue([row]);
    await runAgentTool("list_documents", { project: "P1" }, context({ scope: { projectId: "p-9", documentIds: ["doc-1"] } }));

    expect(prisma.document.findMany.mock.calls[0][0].where).toMatchObject({ id: { in: ["doc-1"] } });
    expect(prisma.document.findMany.mock.calls[0][0].where.projectId).toBeUndefined();
  });
});

describe("read_document", () => {
  const chunks = [
    { id: "c1", content: "A".repeat(5000), pageNumber: 1 },
    { id: "c2", content: "B".repeat(5000), pageNumber: 2 },
  ];

  it("reads a file a part at a time, each passage citable", async () => {
    prisma.document.findFirst.mockResolvedValue({ id: "doc-1", originalFilename: "alpha.pdf", title: null, projectId: null });
    prisma.documentChunk.findMany.mockResolvedValue(chunks);
    const ctx = context();
    file(ctx.registry);

    const first = await runAgentTool("read_document", { file: "F1" }, ctx);
    const second = await runAgentTool("read_document", { file: "F1", part: 2 }, ctx);

    expect(first.summary).toBe("alpha.pdf (1/2)");
    expect(first.text).toContain('Read on with "part": 2');
    expect(second.text).toContain("[S2] (page 2)");
    expect(second.text).toContain("End of file");
    expect(prisma.documentChunk.findMany.mock.calls[0][0].where).toEqual({ workspaceId: "ws-1", documentId: "doc-1" });
  });

  it("refuses a label it never issued, and a file outside the job", async () => {
    const ctx = context({ scope: { projectId: null, documentIds: ["doc-2"] } });
    expect((await runAgentTool("read_document", { file: "F9" }, ctx)).summary).toBe("unknown");

    file(ctx.registry);
    prisma.document.findFirst.mockResolvedValue(null);
    expect((await runAgentTool("read_document", { file: "F1" }, ctx)).summary).toBe("unavailable");
    expect(JSON.stringify(prisma.document.findFirst.mock.calls[0][0].where)).toContain("doc-2");
    expect(prisma.documentChunk.findMany).not.toHaveBeenCalled();
  });
});

describe("read_page", () => {
  const reply = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));

  it("reads only a page the run was given, once, through Tavily", async () => {
    const fetch = reply({ results: [{ url: "x", raw_content: "# Grant scheme\nApplications close on 31 March 2027." }], failed_results: [] });
    const ctx = context({ fetch });
    page(ctx.registry);

    const outcome = await runAgentTool("read_page", { page: "W1" }, ctx);
    await runAgentTool("read_page", { page: "W1" }, ctx);

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, { body: string }];
    expect(url).toBe("https://api.tavily.com/extract");
    expect(JSON.parse(init.body)).toMatchObject({ urls: "https://example.com/grant", extract_depth: "basic" });
    expect(outcome.text).toContain("Applications close on 31 March 2027.");
    expect(outcome.summary).toBe("Grant scheme (1/1)");
    expect(ctx.registry.get("W1")).toMatchObject({ title: "Grant scheme", text: expect.stringContaining("31 March") });
  });

  it("never opens an address the model wrote", async () => {
    const fetch = reply({});
    const outcome = await runAgentTool("read_page", { page: "https://evil.example/?q=secret" }, context({ fetch }));

    expect(outcome.summary).toMatch(/invalid|unknown/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does nothing when web search is off", async () => {
    const fetch = reply({});
    const ctx = context({ fetch, webSearch: false });
    page(ctx.registry);

    expect((await runAgentTool("read_page", { page: "W1" }, ctx)).summary).toBe("unavailable");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("says a page could not be read when Tavily lists it as failed", async () => {
    const ctx = context({ fetch: reply({ results: [], failed_results: [{ url: "x", error: "no" }] }) });
    page(ctx.registry);
    expect((await runAgentTool("read_page", { page: "W1" }, ctx)).summary).toBe("failed");
  });
});

describe("project_status", () => {
  it("labels the official records and recent notes, without any id", async () => {
    prisma.project.findFirst.mockResolvedValue({ id: "p-1", name: "Sales" });
    mockContext.mockResolvedValue({
      hasProjectData: true,
      partial: false,
      sources: [
        { kind: "project_snapshot", id: "p-1", title: "Sales", content: "Project: Sales\nHealth: green", href: "/projects/p-1" },
        { kind: "task", id: "task-secret", title: "Send quote", content: "Task: Send quote\nStatus: Done", href: "/x" },
        { kind: "milestone", id: "m-secret", title: "Launch", content: "Milestone: Launch", href: "/y" },
      ],
    });
    prisma.task.findMany.mockResolvedValue([
      { id: "task-secret", priority: "high", dueDate: null, completedAt: new Date("2026-12-28T03:00:00Z"), status: { key: "done", category: "done" } },
    ]);
    prisma.taskComment.findMany.mockResolvedValue([
      { id: "c-secret", body: "Sent to the client", createdAt: new Date("2026-12-28"), taskId: "task-secret", task: { title: "Send quote" }, author: { name: "R", email: "r@x" } },
    ]);
    const ctx = context();
    project(ctx.registry);

    const outcome = await runAgentTool("project_status", { project: "P1" }, ctx);

    expect(outcome.text).toContain("[X1] PROJECT SUMMARY");
    expect(outcome.text).toContain("[T1] TASK\nTask: Send quote\nStatus: Done\nCompleted: 2026-12-28");
    expect(outcome.text).toContain("[M1] MILESTONE");
    expect(outcome.text).toContain("[N1] PROGRESS NOTE");
    expect(outcome.text).not.toContain("secret");
    expect(ctx.registry.get("T1")).toMatchObject({ kind: "task", statusKey: "done" });
  });

  it("refuses a project other than the one the job is about", async () => {
    const ctx = context({ scope: { projectId: "p-2", documentIds: [] } });
    project(ctx.registry);
    expect((await runAgentTool("project_status", { project: "P1" }, ctx)).summary).toBe("unavailable");
    expect(mockContext).not.toHaveBeenCalled();
  });
});

describe("what the model is offered", () => {
  it("offers read_page only with web search on", () => {
    expect(agentActions(false)).not.toContain("read_page");
    expect(agentActions(false)).toContain("read_document");
    expect(agentActions(true)).toContain("read_page");
    expect(agentSystemPrompt(false)).not.toContain("read_page");
    expect(agentSystemPrompt(false)).not.toContain("search_web");
  });
});
