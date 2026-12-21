BEGIN;
CREATE SCHEMA bisu_subject;
REVOKE ALL ON SCHEMA bisu_subject FROM PUBLIC;
CREATE TABLE bisu_subject.jobs (
  loan_id text PRIMARY KEY REFERENCES public."Loan"(id) ON DELETE CASCADE,
  source_task text NOT NULL,
  cohort text NOT NULL,
  result text NOT NULL DEFAULT 'queued',
  attempts int NOT NULL DEFAULT 0,
  due timestamptz DEFAULT now(),
  lease text,
  checked timestamptz
);
CREATE INDEX jobs_due ON bisu_subject.jobs(due) WHERE due IS NOT NULL;

-- Enqueue only metadata. No provider request or copying a client-supplied
-- address inside the submission transaction.
CREATE FUNCTION bisu_subject.enqueue() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public."Loan" WHERE id=NEW."loanId" AND nullif(btrim("propertyAddress"),'') IS NULL AND stage <> 'CLOSED') THEN
    INSERT INTO bisu_subject.jobs(loan_id,source_task,cohort) VALUES(NEW."loanId",NEW.id,'submission')
    ON CONFLICT(loan_id) DO UPDATE SET source_task=excluded.source_task, due=now(), lease=null, attempts=0, result='queued', checked=null;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER queue_missing_subject AFTER INSERT ON public."Task" FOR EACH ROW
  WHEN (NEW.kind IN ('SUBMIT_PLUS_ONE','SUBMIT_DISCLOSURES','SUBMIT_PROCESSING','SUBMIT_QC'))
  EXECUTE FUNCTION bisu_subject.enqueue();

WITH tasks AS (
  SELECT "loanId", (array_agg(id ORDER BY "createdAt" DESC,id))[1] latest,
    bool_or(kind='SUBMIT_PLUS_ONE') plus,
    bool_or(kind='SUBMIT_DISCLOSURES' AND status='COMPLETED') sent,
    bool_or(kind IN ('SUBMIT_PROCESSING','SUBMIT_QC')) submitted,
    bool_or(kind IN ('SUBMIT_PROCESSING','SUBMIT_QC') AND status<>'COMPLETED') pending
  FROM public."Task" WHERE kind IN ('SUBMIT_PLUS_ONE','SUBMIT_DISCLOSURES','SUBMIT_PROCESSING','SUBMIT_QC') GROUP BY 1
)
INSERT INTO bisu_subject.jobs(loan_id,source_task,cohort,result,due)
SELECT l.id,coalesce(p."sourceTaskId",t.latest),'backfill',
  CASE WHEN nullif(btrim(l."propertyAddress"),'') IS NULL THEN 'queued' ELSE 'tbd' END,
  CASE WHEN nullif(btrim(l."propertyAddress"),'') IS NULL THEN now() END
FROM public."Loan" l JOIN tasks t ON t."loanId"=l.id LEFT JOIN public."ProcessingPipelineLoan" p ON p."loanId"=l.id
WHERE l.stage<>'CLOSED' AND (nullif(btrim(l."propertyAddress"),'') IS NULL OR l."propertyAddress" ~* 'tbd')
AND NOT EXISTS (SELECT 1 FROM public."PayrollCompRequest" r WHERE r."loanId"=l.id AND r.status='PAID')
AND ((p.id IS NULL AND (t.pending OR (NOT t.submitted AND (t.sent OR t.plus))) AND NOT EXISTS
  (SELECT 1 FROM public."PendingStpDisposition" d WHERE d."loanId"=l.id AND d."reopenedAt" IS NULL))
 OR (p.sheet IN ('PIPELINE','RESTRUCTURE') AND p."archivedAt" IS NULL AND p."fundedAt" IS NULL AND p."pipelineStatus"<>'FUNDED'))
ON CONFLICT DO NOTHING;
COMMIT;
