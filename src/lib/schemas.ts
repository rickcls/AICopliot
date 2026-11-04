import { z } from "zod";
import { LOCALES } from "@/lib/i18n/locales";
import { isValidTimeZone } from "@/lib/time";

/** Every API input and the model's JSON output are validated through this file. */

// --- Model output contract -------------------------------------------------

export const confidenceSchema = z.enum(["high", "medium", "low"]);
export type Confidence = z.infer<typeof confidenceSchema>;

/**
 * What the LLM must return. `sourceId` refers to the opaque S1..Sn labels we
 * put in the prompt, never a database ID — validated against the retrieved set
 * in src/lib/rag/citations.ts.
 */
export const TASK_PROPOSAL_FIELDS = [
  "description",
  "priority",
  "estimatedHours",
  "startDate",
  "dueDate",
] as const;

const modelCitationSchema = z.object({
  sourceId: z.string().min(1),
  quote: z.string().max(600).default(""),
});

export const modelAnswerSchema = z.object({
  answer: z.string().min(1),
  confidence: confidenceSchema,
  insufficientContext: z.boolean().default(false),
  citations: z.array(modelCitationSchema).default([]),
  /**
   * Task-focused threads only. `.catch([])` because proposals are optional
   * extras: a malformed list must cost the proposals, never a good answer.
   * Each value is checked per field downstream (see src/lib/rag/proposals.ts).
   */
  proposals: z
    .array(
      z.object({
        field: z.enum(TASK_PROPOSAL_FIELDS),
        value: z.union([z.string(), z.number()]),
        citations: z.array(modelCitationSchema).max(12).default([]),
      }),
    )
    .max(10)
    .catch([]),
});
export type ModelAnswer = z.infer<typeof modelAnswerSchema>;

/**
 * The opaque prompt label this citation was returned under ("S1", "Q3") — never
 * a database ID, so invariant 3 is untouched. Optional because every row
 * persisted to `ChatMessage.citations` before this field existed lacks the key,
 * and replaying a stored thread must keep parsing them.
 */
const citationLabel = z.string().optional();

const documentCitationSchema = z.object({
  kind: z.literal("document"),
  label: citationLabel,
  chunkId: z.string(),
  documentId: z.string(),
  filename: z.string(),
  pageNumber: z.number().int().nullable(),
  sectionTitle: z.string().nullable(),
  excerpt: z.string(),
  score: z.number(),
  matchType: z.enum(["semantic", "lexical", "hybrid", "read"]).optional(),
});

const projectCitationKindSchema = z.enum([
  "task",
  "milestone",
  "risk",
  "dependency",
  "requirement",
  "note",
  "project_snapshot",
]);

export const projectCitationSchema = z.object({
  kind: projectCitationKindSchema,
  label: citationLabel,
  title: z.string(),
  excerpt: z.string(),
  observedAt: z.string().datetime(),
  href: z.string().startsWith("/"),
  snapshot: z.record(
    z.string(),
    z.union([z.string(), z.number(), z.boolean(), z.null()]),
  ),
});

/** Citation as rendered to the user, resolved back to a frozen source record. */
export const citationSchema = z.discriminatedUnion("kind", [
  documentCitationSchema,
  projectCitationSchema,
]);

export interface DocumentCitation extends z.infer<typeof documentCitationSchema> {
  title?: never;
  observedAt?: never;
  href?: never;
  snapshot?: never;
}

export interface ProjectCitation extends z.infer<typeof projectCitationSchema> {
  chunkId?: never;
  documentId?: never;
  filename?: never;
  pageNumber?: never;
  sectionTitle?: never;
  score?: never;
  matchType?: never;
}

/** Discriminated union keeps existing document fields safe after narrowing. */
export type Citation = DocumentCitation | ProjectCitation;

/**
 * A validated edit a task-focused answer offers, as stored on the message and
 * sent to the client. `chunkId` is set only for document citations — the only
 * kind that can be saved as a TaskCitation when the proposal is applied.
 */
export const taskProposalSchema = z.object({
  field: z.enum(TASK_PROPOSAL_FIELDS),
  value: z.union([z.string(), z.number()]),
  citations: z.array(
    z.object({
      label: z.string(),
      kind: z.enum(["document", "record"]),
      chunkId: z.string().nullable(),
      excerpt: z.string(),
    }),
  ),
});
export type TaskProposal = z.infer<typeof taskProposalSchema>;

// --- API inputs ------------------------------------------------------------

export const MAX_FOCUS_DOCUMENTS = 20;

export const askQuestionSchema = z.object({
  question: z.string().trim().min(3, "Question is too short").max(2000),
  conversationId: z.string().optional(),
  projectId: z.string().min(1).nullable().optional(),
  /** Focus a new thread on one task. Its project is the task's own. */
  taskId: z.string().min(1).nullable().optional(),
  /** Focus a new thread on chosen documents. Ignored with `taskId`. */
  documentIds: z
    .array(z.string().trim().min(1))
    .transform((ids) => [...new Set(ids)])
    .pipe(
      z
        .array(z.string())
        .max(MAX_FOCUS_DOCUMENTS, `Choose no more than ${MAX_FOCUS_DOCUMENTS} documents`),
    )
    .optional(),
});

export const renameConversationSchema = z.object({
  title: z.string().trim().min(1, "Give the thread a name").max(120),
});

export const createProjectSchema = z.object({
  name: z.string().trim().min(1, "Project name is required").max(120),
  description: z.string().trim().max(1000).optional(),
});

export const updateProjectSchema = createProjectSchema
  .partial()
  .extend({
    deliveryEnabled: z.boolean().optional(),
    discoveryEnabled: z.boolean().optional(),
  })
  .refine(
    (value) =>
      value.name !== undefined ||
      value.description !== undefined ||
      value.deliveryEnabled !== undefined ||
      value.discoveryEnabled !== undefined,
    "Provide a name, description, or section setting",
  );

/**
 * One person's own preferences. The locale list and time-zone check live in
 * their own modules; this only says both are optional and at least one is
 * present, with no defaults — a PATCH must never reset the field it omits.
 */
export const updatePreferencesSchema = z
  .object({
    locale: z.enum(LOCALES).optional(),
    timeZone: z
      .string()
      .trim()
      .max(64)
      .refine(isValidTimeZone, "Unknown time zone")
      .optional(),
  })
  .refine(
    (value) => value.locale !== undefined || value.timeZone !== undefined,
    "Provide a language or time zone",
  );

export const assignDocumentProjectSchema = z.object({
  projectId: z.string().min(1).nullable(),
});

/**
 * A document's project and filing labels. Every field is optional with no
 * default, so a PATCH changes only what it names; editing a label marks the
 * labels as the person's own, which a later AI pass will not overwrite.
 */
export const updateDocumentSchema = z
  .object({
    projectId: z.string().min(1).nullable().optional(),
    title: z.string().trim().max(120).nullable().optional(),
    docType: z
      .enum([
        "contract",
        "proposal",
        "quotation",
        "invoice",
        "report",
        "minutes",
        "email",
        "specification",
        "policy",
        "plan",
        "presentation",
        "form",
        "other",
      ])
      .nullable()
      .optional(),
    tags: z.array(z.string().trim().min(1).max(30)).max(6).optional(),
  })
  .refine(
    (value) => Object.values(value).some((field) => field !== undefined),
    "Provide a project or a label to change",
  );

// --- Project management ----------------------------------------------------

export const taskStatusCategorySchema = z.enum(["open", "blocked", "done"]);
export const taskStatusColorSchema = z.enum([
  "slate",
  "blue",
  "amber",
  "red",
  "emerald",
  "violet",
  "pink",
  "cyan",
]);
export const taskPrioritySchema = z.enum(["low", "medium", "high", "urgent"]);
export const milestoneStatusSchema = z.enum([
  "not_started",
  "on_track",
  "at_risk",
  "blocked",
  "completed",
]);
export const riskLevelSchema = z.enum(["low", "medium", "high"]);
export const riskStatusSchema = z.enum([
  "open",
  "monitoring",
  "mitigated",
  "accepted",
]);

/**
 * `<input type="date">` submits `YYYY-MM-DD`, which coerces to UTC midnight —
 * the same granularity src/lib/pm/rules.ts compares at. An empty string means
 * "clear the date", so it maps to null rather than an Invalid Date.
 */
const optionalDate = z
  .union([z.literal(""), z.coerce.date()])
  .nullable()
  .optional()
  .transform((value) => (value === "" ? null : value));

/**
 * An omitted key stays `undefined` ("leave it alone"); an empty string or an
 * explicit null becomes null ("clear it"). Collapsing the two would make every
 * PATCH erase the text fields it did not mention.
 */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((value) => (value === undefined ? undefined : value || null));

/**
 * Rejects `{}` so a PATCH always states what it is changing.
 *
 * This only holds because the update schemas carry no defaults — `.partial()`
 * does not strip `.default()`, so a defaulted field would materialise on an
 * empty body and make every update look intentional.
 */
const requiresOneField = (value: object) =>
  Object.values(value).some((field) => field !== undefined);

export const MAX_TASK_DOCUMENTS = 20;
export const MAX_TASK_FILL_CITATIONS = 24;
export const MAX_TASK_REQUIREMENT_LINKS = 10;

/** Distinct, non-empty ids, capped. */
const idList = (max: number, noun: string) =>
  z
    .array(z.string().trim().min(1))
    .transform((ids) => [...new Set(ids)])
    .pipe(z.array(z.string()).max(max, `Link no more than ${max} ${noun}`));

const taskFields = {
  title: z.string().trim().min(1, "Task title is required").max(200),
  description: optionalText(4000),
  /** ProjectTaskStatus id — resolved against the project on every write. */
  statusId: z.string().min(1),
  priority: taskPrioritySchema,
  assigneeId: z.string().min(1).nullable().optional(),
  milestoneId: z.string().min(1).nullable().optional(),
  estimatedHours: z.coerce
    .number()
    .min(0, "Estimate cannot be negative")
    .max(10_000)
    .nullable()
    .optional(),
  startDate: optionalDate,
  dueDate: optionalDate,
  /**
   * The task this one belongs to. Null clears it. Omitted leaves it alone.
   * One level only — enforced when the task is written, not by this schema.
   */
  parentTaskId: z.string().trim().min(1).nullable().optional(),
  /**
   * Project documents the task works from. On create they are linked; on
   * update the list *replaces* the linked set, so omitting it leaves the links
   * alone and `[]` clears them.
   */
  documentIds: idList(MAX_TASK_DOCUMENTS, "documents").optional(),
  /**
   * Passages an AI fill drew on, kept as the task's Sources. Add-only: the
   * server re-reads each chunk and rebuilds the excerpt, so a client cannot put
   * words in a document's mouth.
   */
  citations: z
    .array(
      z.object({
        chunkId: z.string().trim().min(1),
        quote: z.string().max(2000).default(""),
      }),
    )
    .max(MAX_TASK_FILL_CITATIONS)
    .optional(),
  /** Requirements this task delivers. Add-only; unlinking is on the register. */
  requirementIds: idList(MAX_TASK_REQUIREMENT_LINKS, "requirements").optional(),
};

/** A bar cannot end before it begins; checked on both create and update. */
function startBeforeDue(value: {
  startDate?: Date | null;
  dueDate?: Date | null;
}) {
  if (!value.startDate || !value.dueDate) return true;
  return value.startDate.getTime() <= value.dueDate.getTime();
}

const DATE_ORDER_MESSAGE = "Start date must be on or before the due date";

export const createTaskSchema = z
  .object({
    ...taskFields,
    // Omitted → the project's default column (usually Backlog).
    statusId: taskFields.statusId.optional(),
    priority: taskFields.priority.default("medium"),
  })
  .refine(startBeforeDue, {
    message: DATE_ORDER_MESSAGE,
    path: ["startDate"],
  });

export const updateTaskSchema = z
  .object(taskFields)
  .partial()
  .refine(requiresOneField, "Provide at least one field to update")
  // Only checks the pair when both arrive together; a PATCH that moves one date
  // past the other is validated against the stored row in the route handler.
  .refine(startBeforeDue, { message: DATE_ORDER_MESSAGE, path: ["startDate"] });

export const createTaskStatusSchema = z.object({
  label: z.string().trim().min(1, "Status name is required").max(40),
  category: taskStatusCategorySchema.default("open"),
  color: taskStatusColorSchema.optional(),
});

export const updateTaskStatusSchema = z
  .object({
    label: z.string().trim().min(1, "Status name is required").max(40),
    category: taskStatusCategorySchema,
    color: taskStatusColorSchema.nullable(),
    isDefault: z.boolean(),
  })
  .partial()
  .refine(requiresOneField, "Provide at least one field to update");

export const createTaskDependencySchema = z.object({
  dependsOnTaskId: z.string().min(1, "Select a task"),
});

export const linkTaskDocumentSchema = z.object({
  documentId: z.string().trim().min(1, "Select a document"),
});

/** Moving tasks into another project the viewer can see; at most one board's worth. */
export const moveTasksSchema = z.object({
  taskIds: z.array(z.string().trim().min(1)).min(1, "Choose a task").max(100),
  projectId: z.string().trim().min(1, "Choose a project"),
});

/**
 * An AI fill request. The title and any description typed so far are the
 * question; `documentIds` narrows the evidence to the task's own documents,
 * and an empty list searches every ready document in the project.
 */
export const taskFillSchema = z.object({
  title: z.string().trim().min(3, "Give the task a name first").max(200),
  description: z.string().trim().max(4000).optional(),
  documentIds: idList(MAX_TASK_DOCUMENTS, "documents").default([]),
});

export const createTaskCommentSchema = z.object({
  // Trimmed before the length check so a comment of only whitespace is rejected
  // rather than stored as an empty row.
  body: z.string().trim().min(1, "Write a comment first").max(4000),
});

const milestoneFields = {
  title: z.string().trim().min(1, "Milestone title is required").max(200),
  description: optionalText(4000),
  targetDate: optionalDate,
  status: milestoneStatusSchema,
};

export const createMilestoneSchema = z.object({
  ...milestoneFields,
  status: milestoneFields.status.default("not_started"),
});

export const updateMilestoneSchema = z
  .object(milestoneFields)
  .partial()
  .refine(requiresOneField, "Provide at least one field to update");

const riskFields = {
  description: z.string().trim().min(1, "Risk description is required").max(4000),
  milestoneId: z.string().min(1).nullable().optional(),
  impact: riskLevelSchema,
  likelihood: riskLevelSchema,
  mitigation: optionalText(4000),
  status: riskStatusSchema,
};

export const createRiskSchema = z.object({
  ...riskFields,
  impact: riskFields.impact.default("medium"),
  likelihood: riskFields.likelihood.default("medium"),
  status: riskFields.status.default("open"),
});

export const updateRiskSchema = z
  .object(riskFields)
  .partial()
  .refine(requiresOneField, "Provide at least one field to update");

// --- Requirements ----------------------------------------------------------

export const requirementTypeSchema = z.enum([
  "business",
  "functional",
  "non_functional",
  "constraint",
]);
export const requirementPrioritySchema = z.enum([
  "must",
  "should",
  "could",
  "wont",
]);
export const requirementStatusSchema = z.enum([
  "draft",
  "needs_clarification",
  "validated",
  "approved",
  "rejected",
]);
export const requirementConfidenceSchema = z.enum(["high", "medium", "low"]);
export const requirementLinkTargetSchema = z.enum([
  "task",
  "milestone",
  "risk",
]);

const requirementFields = {
  title: z.string().trim().min(1, "Requirement title is required").max(200),
  description: optionalText(4000),
  type: requirementTypeSchema,
  priority: requirementPrioritySchema,
  status: requirementStatusSchema,
  acceptanceCriteria: optionalText(4000),
  assumptions: optionalText(4000),
  confidence: requirementConfidenceSchema,
  stakeholder: optionalText(200),
};

export const createRequirementSchema = z.object({
  ...requirementFields,
  type: requirementFields.type.default("functional"),
  priority: requirementFields.priority.default("should"),
  // Writing a requirement down is not agreeing it, so a manual record starts as
  // a draft exactly like an extracted one.
  status: requirementFields.status.default("draft"),
  confidence: requirementFields.confidence.default("medium"),
});

export const updateRequirementSchema = z
  .object(requirementFields)
  .partial()
  .refine(requiresOneField, "Provide at least one field to update");

export const createRequirementLinkSchema = z.object({
  targetType: requirementLinkTargetSchema,
  targetId: z.string().min(1, "Select a record to link"),
});

export const feedbackSchema = z.object({
  chatMessageId: z.string().min(1),
  rating: z.enum(["up", "down"]),
  comment: z.string().max(2000).optional(),
});

export const createEvaluationSchema = z.object({
  question: z.string().trim().min(3).max(2000),
  expectedAnswerNotes: z.string().max(4000).optional(),
  /** Golden-set expectation: the answer must mention all of these. */
  expectedKeywords: z.array(z.string().trim().min(1).max(120)).max(20).default([]),
  /** Golden-set expectation: this question is not answerable from the corpus. */
  shouldRefuse: z.boolean().default(false),
  projectId: z.string().min(1).nullable().optional(),
});

/** Re-runs stored cases against the live pipeline as a regression check. */
export const runEvaluationsSchema = z.object({
  action: z.literal("run-all"),
});

export const reviewEvaluationSchema = z.object({
  id: z.string().min(1),
  result: z.enum(["pass", "fail", "unreviewed"]),
});

const accountPasswordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(200);

export const registerSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  email: z.string().trim().toLowerCase().email("Enter a valid email"),
  password: accountPasswordSchema,
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email"),
});

/** A base64url token of 32 bytes is 43 characters; anything far off is not one. */
export const resetPasswordSchema = z.object({
  token: z.string().trim().min(20).max(200),
  password: accountPasswordSchema,
});

// --- Team workspaces ---------------------------------------------------------

export const workspaceRoleSchema = z.enum(["admin", "member"]);

export const switchWorkspaceSchema = z.object({
  workspaceId: z.string().trim().min(1),
});

/** An admin renames the workspace everyone in it sees. */
export const renameWorkspaceSchema = z.object({
  name: z.string().trim().min(1, "Workspace name is required").max(120),
});

/** Creating a workspace the caller will own. Same shape as a rename. */
export const createWorkspaceSchema = renameWorkspaceSchema;

/** The owner types the current name. A mismatch deletes nothing. */
export const deleteWorkspaceSchema = z.object({
  name: z.string().trim().min(1).max(120),
});

/**
 * An invite joins the current workspace unless `destination` is `new`, in
 * which case the caller names a workspace created for that link. The name is
 * required only then: inviting into the current workspace never creates one.
 */
export const createInviteSchema = z
  .object({
    role: workspaceRoleSchema.optional(),
    destination: z.enum(["current", "new"]).optional(),
    name: z.string().trim().min(1).max(120).optional(),
  })
  .refine((value) => value.destination !== "new" || value.name !== undefined, {
    path: ["name"],
    message: "Name the new workspace",
  });

/** A base64url token of 32 bytes is 43 characters; anything far off is not one. */
export const acceptInviteSchema = z.object({
  token: z.string().trim().min(20).max(200),
});

export const updateMemberSchema = z.object({
  role: workspaceRoleSchema,
});

// --- Today ------------------------------------------------------------------

export const CHECK_IN_ACTIONS = ["done", "progress", "blocked", "snooze"] as const;

/** A one-click report on a task from Today, with an optional note. */
export const checkInSchema = z.object({
  action: z.enum(CHECK_IN_ACTIONS),
  note: z.string().trim().max(4000).optional(),
  /** Snooze only: how many days to stop asking. */
  days: z.number().int().min(1).max(30).optional(),
});

export const dayPlanRequestSchema = z.object({
  availableHours: z.number().min(0.5).max(14),
  note: z.string().trim().max(500).optional(),
  /** Add a next batch to today's plan instead of replacing it. */
  append: z.boolean().optional(),
});

export const createTasksFromStepsSchema = z.object({
  stepIndexes: z.array(z.number().int().min(0).max(29)).min(1).max(10),
});

// --- Email drafts -------------------------------------------------------------

export const writingStyleSchema = z
  .object({
    samples: z.array(z.string().trim().min(1).max(4000)).max(10).optional(),
    profile: z.string().trim().max(2000).nullable().optional(),
    signature: z.string().trim().max(500).nullable().optional(),
  })
  .refine(
    (value) => Object.values(value).some((field) => field !== undefined),
    "Provide samples, a profile, or a signature",
  );

export const emailDraftRequestSchema = z.object({
  purpose: z.enum(["reply", "follow_up", "update", "request", "thanks", "other"]),
  recipient: z.string().trim().max(200).optional(),
  keyPoints: z.string().trim().min(1, "Say what the email should say").max(2000),
  incoming: z.string().trim().max(8000).optional(),
  taskId: z.string().trim().min(1).optional(),
  language: z.enum(["auto", "zh-Hant", "en"]).default("auto"),
});

export const assistantQuestionSchema = z.object({
  threadId: z.string().trim().min(1).optional(),
  question: z.string().trim().min(1, "Ask something first").max(2000),
  webSearch: z.boolean().optional().default(false),
  /** Asks about one project: documents, tasks, and new tasks stay in it. */
  projectId: z.string().trim().min(1).optional(),
  /** Answers from these documents only — files attached or chosen in the composer. */
  documentIds: idList(MAX_FOCUS_DOCUMENTS, "documents").optional(),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1),
});
