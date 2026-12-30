/** A run as the page shows it. Types only, so client components can import it. */

import type { ReportMark } from "@/lib/agent/report";

/** A finished job's report, on the message that holds it. */
export interface ReportView {
  runId: string;
  title: string;
  marks: ReportMark[];
  /** Set once the report has been saved as a document. */
  documentId: string | null;
}

export type AgentRunState = "queued" | "running" | "waiting" | "done" | "failed" | "cancelled";

export interface AgentRunView {
  id: string;
  threadId: string;
  goal: string;
  state: AgentRunState;
  plan: { text: string; done: boolean }[];
  /** A code the page words in the viewer's language. */
  errorCode: string | null;
  steps: { tool: string; input: string; summary: string }[];
  createdAt: string;
  finishedAt: string | null;
}
