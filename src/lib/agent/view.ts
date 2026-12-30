/** A run as the page shows it. Types only, so client components can import it. */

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
