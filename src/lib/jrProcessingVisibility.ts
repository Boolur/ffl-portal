import { Prisma } from '@prisma/client';
import { normalizeProcessingAssignmentGroups } from './processingRouting';

// Shared by the Jr Processing new queue and the dashboard. "Task" is the
// outer table. An open LO request keeps a file out of the claimable queue.
export function jrNewProcessingWhere(processingAssignmentGroups: string[]) {
  const groups = normalizeProcessingAssignmentGroups(processingAssignmentGroups);
  const routeClause =
    groups.length > 0
      ? Prisma.sql`(("submissionData"->>'processingAssignmentGroup') IS NULL OR ("submissionData"->>'processingAssignmentGroup') IN (${Prisma.join(groups)}))`
      : Prisma.sql`("submissionData"->>'processingAssignmentGroup') IS NULL`;
  return Prisma.sql`(
    "kind" = 'SUBMIT_PROCESSING'
    AND "status" = 'PENDING'
    AND "workflowState" = 'NONE'
    AND "assignedUserId" IS NULL
    AND ${routeClause}
    AND NOT EXISTS (
      SELECT 1
      FROM "Task" child
      WHERE child."parentTaskId" = "Task"."id"
        AND child."kind" = 'LO_NEEDS_INFO'
        AND child."status" <> 'COMPLETED'
    )
  )`;
}
