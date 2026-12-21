import 'server-only';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { getAriveTransportMetrics } from './ariveTransportPrisma';
import { isArivePracticeFile } from './ariveRollout';
import { lookupCurrentLoanSubject } from './currentLoanSubject';
import { currentProcessingSubjectSelect, isEligibleSubjectTask, processingSubjectCandidate } from './currentProcessingSubject';
import { safeSubmissionObject, readSubmissionString } from './processingBorrowerDetails';

type Job = { loan_id: string; source_task: string; attempts: number; lease: string };
type DB = Prisma.TransactionClient;

export function submittedStreet(value: unknown, state?: string | null) {
  if (typeof value !== 'string' || value.length > 300 || /[<>\x00-\x1f]|\b(tbd|unknown|pending|to be determined|n\/?a)\b/i.test(value)) return null;
  const text = value.trim();
  const parts = text.split(',').map(x => x.trim());
  const region = /^([A-Z]{2}) \d{5}(?:-\d{4})?$/.exec(parts.at(-1) ?? '');
  if (!region || (state && state.trim().toUpperCase() !== region[1]) || parts.length < 3 ||
    parts.some(x => !x) || !/\d/.test(parts[0]) || !/[a-z]/i.test(parts[0]) || !/[a-z]/i.test(parts.at(-2)!)) return null;
  return text;
}

async function inspect(db: DB, job: Job) {
  const loan = await db.loan.findUnique({ where: { id: job.loan_id }, select: {
    ...currentProcessingSubjectSelect.loan.select, updatedAt: true,
    pendingStpDispositions: { where: { reopenedAt: null }, select: { id: true }, take: 1 },
    processingPipeline: { select: currentProcessingSubjectSelect },
    tasks: { where: { id: job.source_task }, select: { title: true, submissionData: true } },
  } });
  if (!loan || loan.propertyAddress?.trim()) return 'already_present';
  const task = loan.tasks[0];
  if (!task || loan.stage === 'CLOSED' || loan.payrollCompRequests.length ||
      (!loan.processingPipeline && loan.pendingStpDispositions.length)) return 'inactive';
  const data = safeSubmissionObject(task.submissionData);
  if (data.leadershipPilotTest || data.addressTbd || data.subjectTBDIndicator) return 'held';
  const state = readSubmissionString(data,'propertyState');
  const direct = readSubmissionString(data,'subjectPropertyAddress');
  if (await isArivePracticeFile(db, loan.loanNumber)) return 'practice';
  if (direct && !loan.processingPipeline) {
    const address = submittedStreet(direct,state);
    const number = readSubmissionString(data,'arriveLoanNumber','ariveLoanNumber');
    if (!address || number !== loan.loanNumber || !isEligibleSubjectTask(loan, {
      title: task.title, submissionData: { ...data, subjectPropertyAddress: null },
    })) return 'submission_review';
    return { loan, address, saved: { propertyState: state }, source: 'submission' };
  }
  if (!/^[1-9]\d{5,8}$/.test(loan.loanNumber)) return 'number_review';
  if (!isEligibleSubjectTask(loan,task)) return 'task_review';
  if (loan.processingPipeline) {
    const linked = processingSubjectCandidate(loan.processingPipeline);
    if (!linked || (state && linked.saved.propertyState && state.toUpperCase() !== linked.saved.propertyState)) return 'processing_hold';
    return { loan, address: null, saved: linked.saved, source: 'arive' };
  }
  return { loan, address: null, saved: { propertyState: state }, source: 'arive' };
}

async function finish(db: DB, job: Job, result: string, delay = 0) {
  const next = delay ? new Date(Date.now()+delay*1000) : null;
  return db.$executeRaw`UPDATE bisu_subject.jobs SET result=${result}, checked=now(), due=${next}, lease=NULL,
    attempts=attempts+CASE WHEN ${result}='capacity' THEN 0 ELSE 1 END
    WHERE loan_id=${job.loan_id} AND lease=${job.lease}`;
}

// Keep provider reads concurrent, but never race two serializable writes in
// one worker. Repeat all local checks after a conflict, without another API call.
export function subjectWriter() {
  let tail = Promise.resolve();
  return (work: () => Promise<void>) => {
    const next = tail.then(async () => {
      for (let attempt = 0; ; attempt++) {
        try { return await work(); }
        catch (error) {
          const failure = error as { code?: string; meta?: { code?: string } };
          if (attempt >= 2 || !(failure?.code === 'P2034' || failure?.meta?.code === '40001')) throw error;
        }
      }
    });
    tail = next.catch(() => undefined);
    return next;
  };
}

async function recover(job: Job, write: ReturnType<typeof subjectWriter>) {
  const before = await inspect(prisma,job);
  if (typeof before === 'string') return finish(prisma,job,before);
  if (!before.address) {
    const budget = await getAriveTransportMetrics();
    if (!budget.ready || (budget.remaining ?? 0)<4) {
      await finish(prisma,job,'capacity',65);
      return 'stop';
    }
  }
  const address = before.address ?? await lookupCurrentLoanSubject(before.loan,before.saved);
  if (!address) {
    const budget = await getAriveTransportMetrics();
    if (!budget.ready) {
      await finish(prisma,job,'capacity',65);
      return 'stop';
    }
    return finish(prisma,job,'unverified',job.attempts<2 ? [600,86400][job.attempts] : 0);
  }
  await write(() => prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Loan" WHERE id=${job.loan_id} FOR UPDATE`;
    const held = await tx.$queryRaw<unknown[]>`SELECT loan_id FROM bisu_subject.jobs WHERE loan_id=${job.loan_id} AND lease=${job.lease} FOR UPDATE`;
    if (!held.length) return;
    const after = await inspect(tx,job);
    if (typeof after === 'string') { await finish(tx,job,after); return; }
    if (JSON.stringify(before)!==JSON.stringify(after)) { await finish(tx,job,'changed',120); return; }
    const written = await tx.loan.updateMany({
      where: { id: job.loan_id, propertyAddress: after.loan.propertyAddress, updatedAt: after.loan.updatedAt },
      data: { propertyAddress: address },
    });
    await finish(tx,job,written.count ? 'saved_'+before.source : 'changed',written.count ? 0 : 120);
  }, { isolationLevel: 'Serializable', timeout: 10000 }));
}

export async function runSubjectRecovery() {
  const deadline = Date.now()+51000;
  const write=subjectWriter();
  let count=0, stop=false;
  async function drain() {
    while (!stop && Date.now()<deadline && count<40) {
      count++;
      const [job] = await prisma.$queryRaw<Job[]>`UPDATE bisu_subject.jobs SET lease=${randomUUID()}, due=now()+interval '5 minutes'
        WHERE loan_id=(SELECT loan_id FROM bisu_subject.jobs WHERE due<=now()
          ORDER BY cohort DESC,due,loan_id FOR UPDATE SKIP LOCKED LIMIT 1)
        RETURNING loan_id,source_task,attempts,lease`;
      if (!job) { stop=true; break; }
      try { if (await recover(job,write)==='stop') stop=true; }
      catch { await finish(prisma,job,'error',job.attempts<3 ? 300 : 0); stop=true; }
    }
  }
  await Promise.all([drain(),drain()]);
}
