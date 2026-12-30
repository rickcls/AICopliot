-- Background jobs for the assistant: a run, its steps, and a separate daily
-- count for them.

-- CreateEnum
CREATE TYPE "AgentRunState" AS ENUM ('queued', 'running', 'waiting', 'done', 'failed', 'cancelled');

-- AlterTable
ALTER TABLE "AssistantUsage" ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'turn';

-- CreateTable
CREATE TABLE "AgentRun" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "goal" TEXT NOT NULL,
    "state" "AgentRunState" NOT NULL DEFAULT 'queued',
    "slot" INTEGER NOT NULL,
    "context" JSONB NOT NULL,
    "plan" JSONB NOT NULL DEFAULT '[]',
    "registry" JSONB NOT NULL DEFAULT '{}',
    "draftIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "stepCount" INTEGER NOT NULL DEFAULT 0,
    "activeMs" INTEGER NOT NULL DEFAULT 0,
    "costCredits" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "totalTokens" INTEGER NOT NULL DEFAULT 0,
    "messageId" TEXT,
    "workflowRunId" TEXT,
    "errorCode" TEXT,
    "modelName" TEXT NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "heartbeatAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "AgentRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentRunStep" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "tool" TEXT NOT NULL,
    "input" JSONB NOT NULL DEFAULT '{}',
    "summary" TEXT NOT NULL,
    "resultText" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentRunStep_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AgentRun_workspaceId_userId_createdAt_idx" ON "AgentRun"("workspaceId", "userId", "createdAt");

-- CreateIndex
CREATE INDEX "AgentRun_threadId_idx" ON "AgentRun"("threadId");

-- CreateIndex
CREATE UNIQUE INDEX "AgentRunStep_runId_position_key" ON "AgentRunStep"("runId", "position");

-- AddForeignKey
ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "AssistantThread"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentRunStep" ADD CONSTRAINT "AgentRunStep_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AgentRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- At most three jobs at once per person: a queued or running run holds a slot
-- from 1 to 3, and no two of a person's live runs may hold the same one.
ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_slot_range" CHECK ("slot" BETWEEN 1 AND 3);
CREATE UNIQUE INDEX "AgentRun_live_slot_per_person"
    ON "AgentRun"("workspaceId", "userId", "slot")
    WHERE "state" IN ('queued', 'running');
