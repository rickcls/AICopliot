-- Record token usage on each assistant turn, so a day's cost can be capped.

-- AlterTable
ALTER TABLE "AssistantMessage" ADD COLUMN "promptTokens" INTEGER;
ALTER TABLE "AssistantMessage" ADD COLUMN "completionTokens" INTEGER;
ALTER TABLE "AssistantMessage" ADD COLUMN "totalTokens" INTEGER;

-- Guard: Prisma cannot see raw-SQL indexes on Unsupported() columns and emits a
-- DROP for the pgvector index on every migration. Recreate it if that happened.
CREATE INDEX IF NOT EXISTS "DocumentChunk_embedding_hnsw_idx"
    ON "DocumentChunk" USING hnsw ("embedding" vector_cosine_ops);
