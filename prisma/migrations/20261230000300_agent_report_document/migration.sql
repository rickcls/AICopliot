-- A job's report, once the person keeps it as a document. Deleting that
-- document clears the column, so the report can be saved again.
ALTER TABLE "AgentRun" ADD COLUMN "reportDocumentId" TEXT;

ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_reportDocumentId_fkey"
    FOREIGN KEY ("reportDocumentId") REFERENCES "Document"("id") ON DELETE SET NULL ON UPDATE CASCADE;
