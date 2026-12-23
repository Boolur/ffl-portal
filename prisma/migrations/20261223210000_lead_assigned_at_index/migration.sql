-- Keep this concurrent build in its own migration. The recovery sweep
-- reads a bounded time range in assignment order, as do lead health reports.
CREATE INDEX CONCURRENTLY "Lead_assignedAt_idx"
  ON public."Lead" ("assignedAt");
