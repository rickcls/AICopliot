/**
 * An in-memory stand-in for the tables a background run touches: enough of
 * `where`, increments, transactions that roll back, and the two unique keys
 * the design leans on (a step's position, and a live run's slot).
 */

type Row = Record<string, unknown>;

const isPlain = (value: unknown): value is Row =>
  typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (key === "OR") return (condition as Row[]).some((part) => matches(row, part));
    const value = row[key];
    if (!isPlain(condition)) return value === condition;
    if ("in" in condition) return (condition.in as unknown[]).includes(value);
    if ("not" in condition) return value !== condition.not;
    if ("gte" in condition) return (value as Date) >= (condition.gte as Date);
    // A filter through a relation, stored on the row as the related record.
    return isPlain(value) && matches(value, condition);
  });
}

function assign(row: Row, data: Row) {
  for (const [key, value] of Object.entries(data)) {
    if (isPlain(value) && "increment" in value) row[key] = (row[key] as number) + (value.increment as number);
    else row[key] = structuredClone(value);
  }
}

const conflict = () => Object.assign(new Error("Unique constraint failed"), { code: "P2002" });

const DEFAULTS: Record<string, () => Row> = {
  agentRun: () => ({
    state: "queued",
    plan: [],
    registry: {},
    draftIds: [],
    stepCount: 0,
    activeMs: 0,
    costCredits: 0,
    totalTokens: 0,
    messageId: null,
    workflowRunId: null,
    errorCode: null,
    finishedAt: null,
    createdAt: new Date(),
    heartbeatAt: new Date(),
  }),
  assistantUsage: () => ({ totalTokens: 0, kind: "turn" }),
  assistantProposal: () => ({ state: "pending" }),
};

export function createFakeDb() {
  const tables: Record<string, Row[]> = {};
  let nextId = 0;
  const rows = (name: string) => (tables[name] ??= []);

  function table(name: string) {
    const insert = (data: Row) => {
      const row: Row = { id: `${name}-${++nextId}`, ...DEFAULTS[name]?.() };
      assign(row, data);
      if (name === "agentRunStep" && rows(name).some((r) => r.runId === row.runId && r.position === row.position)) {
        throw conflict();
      }
      if (
        name === "agentRun" &&
        rows(name).some(
          (r) =>
            ["queued", "running"].includes(r.state as string) &&
            r.workspaceId === row.workspaceId &&
            r.userId === row.userId &&
            r.slot === row.slot,
        )
      ) {
        throw conflict();
      }
      rows(name).push(row);
      return row;
    };
    const find = (where?: Row) => rows(name).filter((row) => matches(row, where));
    return {
      create: async ({ data }: { data: Row }) => structuredClone(insert(data)),
      createMany: async ({ data }: { data: Row[] }) => ({ count: data.map(insert).length }),
      findFirst: async ({ where }: { where?: Row } = {}) => structuredClone(find(where)[0] ?? null),
      findMany: async ({ where }: { where?: Row } = {}) => structuredClone(find(where)),
      count: async ({ where }: { where?: Row } = {}) => find(where).length,
      update: async ({ where, data }: { where: Row; data: Row }) => {
        const [row] = find(where);
        if (!row) throw new Error(`${name}: nothing to update`);
        assign(row, data);
        return structuredClone(row);
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        const found = find(where);
        found.forEach((row) => assign(row, data));
        return { count: found.length };
      },
      deleteMany: async ({ where }: { where: Row }) => {
        const gone = find(where);
        tables[name] = rows(name).filter((row) => !gone.includes(row));
        return { count: gone.length };
      },
    };
  }

  const models = [
    "agentRun",
    "agentRunStep",
    "assistantThread",
    "assistantMessage",
    "assistantProposal",
    "assistantUsage",
    "emailDraft",
    "user",
    "project",
    "document",
  ] as const;
  const client = Object.fromEntries(models.map((name) => [name, table(name)])) as Record<
    (typeof models)[number],
    ReturnType<typeof table>
  >;

  const members = new Set<string>();
  // One transaction at a time: a rollback here restores a whole snapshot, so
  // overlapping ones would undo each other's writes, which a database does not.
  let queue: Promise<unknown> = Promise.resolve();
  const prisma = {
    ...client,
    workspaceMember: {
      findUnique: async ({ where }: { where: { workspaceId_userId: { workspaceId: string; userId: string } } }) => {
        const { workspaceId, userId } = where.workspaceId_userId;
        return members.has(`${workspaceId}/${userId}`) ? { role: "member", workspace: { name: "Ops" } } : null;
      },
    },
    /** All of it or none of it, like the real thing. */
    $transaction: (work: (tx: unknown) => Promise<unknown>) => {
      const result = queue.then(async () => {
        const before = structuredClone(tables);
        try {
          return await work(prisma);
        } catch (error) {
          for (const name of Object.keys(tables)) tables[name] = before[name] ?? [];
          throw error;
        }
      });
      queue = result.catch(() => undefined);
      return result;
    },
  };

  return {
    prisma,
    rows,
    members,
    reset() {
      for (const name of Object.keys(tables)) delete tables[name];
      members.clear();
    },
  };
}
