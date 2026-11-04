-- A task may belong to one other task in the same project. Deleting the
-- parent clears the link and leaves the smaller tasks in the project.

-- AlterTable
ALTER TABLE "Task" ADD COLUMN "parentTaskId" TEXT;

-- CreateIndex
CREATE INDEX "Task_parentTaskId_idx" ON "Task"("parentTaskId");

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_parentTaskId_fkey" FOREIGN KEY ("parentTaskId") REFERENCES "Task"("id") ON DELETE SET NULL ON UPDATE CASCADE;
