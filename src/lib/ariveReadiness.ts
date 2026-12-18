import 'server-only';
import type { Prisma } from '@prisma/client';
import { ariveRolloutCohortWhere, rolloutLoanSelect, ARIVE_ACTIVE_INTERVAL_MS, ARIVE_QUIET_INTERVAL_MS } from './ariveSyncScope';
import { isCorrectedPilotLink, isMiddleNamePilotLink } from './ariveLeadershipPilotIdentity';
import { readAriveReadinessMetrics } from './ariveReadinessMetrics';
import { ariveSyncSameValue, jsonRecord, syncIssues } from './ariveSyncState';
import { isPilotAccessDenied, isPilotFileAccessError } from './ariveSyncTypes';
import { ariveFieldLabel } from './ariveSyncPresentation';
import { PROCESSING_ITEM_STATUS_OPTIONS, PROCESSING_PIPELINE_STATUS_OPTIONS } from './processingPipeline';
import {
  effectivePilotRow, managedLoanFields, managedPipelineFields, pilotIdentitySelect, readPilotProjections,
  usablePilotProjection, type Projection,
} from './leadershipPilotReads';
import type { ChangeArea, LaunchGroup, LaunchRow, PreviewChange, PreviewFolder, ReadinessData, ReadinessQuery, StaffFolder } from './ariveReadinessTypes';

const folders: StaffFolder[] = ['PIPELINE', 'RESTRUCTURE', 'FUNDING'];
const targets: PreviewFolder[] = [...folders, 'ARCHIVED'];
const groups: LaunchGroup[] = ['CHANGED', 'UNCHANGED', 'REVIEW', 'STALE', 'EXCLUDED'];
const pageSize = 25;
const areaKeys: ChangeArea[] = ['STAGE', 'SERVICES', 'LOAN', 'NOTES', 'LOCK', 'PAYMENTS'];
const omitted = new Set(['sheet', 'archivedAt', 'rateLockRequestedById', 'movedAt']);
const allowed = new Set([...managedPipelineFields, ...managedLoanFields, 'loanNumber'].filter(f => !omitted.has(f)));
function changeArea({ field }: PreviewChange): ChangeArea {
  if (field === 'pipelineStatus' || field === 'statusChangedAt' || field === 'approvedWithConditionsAt') return 'STAGE';
  if (field.startsWith('rateLock')) return 'LOCK';
  if (['estimatedSigningAt', 'missingItemsCurrentStatus', 'payoffExpiresAt'].includes(field)) return 'NOTES';
  if (['fundedAt', 'firstPaymentAt', 'sixthPaymentAt'].includes(field)) return 'PAYMENTS';
  if (/^(title|hoi|payoff|appraisal|cd)/.test(field)) return 'SERVICES';
  return 'LOAN';
}

export function validReadinessQuery(input: ReadinessQuery) {
  return !!input && typeof input === 'object' && !Array.isArray(input)
    && Object.keys(input).every(key => ['from', 'to', 'group', 'area', 'field', 'search', 'page'].includes(key))
    && (input.area === undefined || areaKeys.includes(input.area))
    && (input.field === undefined || allowed.has(input.field))
    && (input.from === undefined || folders.includes(input.from))
    && (input.to === undefined || input.to === 'UNMATCHED' || targets.includes(input.to))
    && (input.group === undefined || groups.includes(input.group))
    && (input.search === undefined || typeof input.search === 'string' && input.search.length <= 120)
    && (input.page === undefined || Number.isSafeInteger(input.page) && input.page >= 1);
}

// Only read managed fields and the evidence needed to verify the link. In particular,
// never fetch task contents, raw applications, note histories or compensation amounts.
const compareSelect = {
  id: true, ...Object.fromEntries(managedPipelineFields.map(field => [field, true])) as Record<typeof managedPipelineFields[number], true>,
  loan: { select: { ...rolloutLoanSelect, ...pilotIdentitySelect, program: true } },
  ariveSync: { select: { ariveGuid: true, everFunded: true, operatorPaused: true, enrollmentStatus: true } },
} satisfies Prisma.ProcessingPipelineLoanSelect;
export type StaffRecord = Prisma.ProcessingPipelineLoanGetPayload<{ select: typeof compareSelect }>;

const labels: Record<string, string> = {
  loanNumber: 'Arive number', amount: 'Loan amount', firstPaymentAt: 'First payment', sixthPaymentAt: 'Sixth payment',
  rateLockRequestedAt: 'Rate lock request', program: 'BISU program vs. lender product',
};
const masked = new Set([
  'borrowerName', 'borrowerFirstName', 'borrowerLastName', 'borrowerPhone', 'borrowerEmail',
  'propertyAddress', 'appraisalNotes', 'missingItemsCurrentStatus', 'amount',
]);
const amounts = (v: unknown) => v == null ? null : String(v);
function present(field: string, value: unknown, changed = false) {
  if (value === '' || value == null) return '—';
  if (masked.has(field)) return changed ? 'Updated' : 'On file';
  if (value instanceof Date) return value.toISOString().replace('T', ' ').replace(/\.000Z$/, ' UTC').replace(' 00:00:00 UTC', '');
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (field.endsWith('Status')) {
    const options = field === 'pipelineStatus' ? PROCESSING_PIPELINE_STATUS_OPTIONS : PROCESSING_ITEM_STATUS_OPTIONS;
    const label = options.find(option => option.value === value)?.label;
    if (label) return label;
  }
  return String(value).replaceAll('_', ' ').slice(0, 100);
}

function compare(before: StaffRecord, after: StaffRecord) {
  const changes: PreviewChange[] = [];
  function add(field: string, a: unknown, b: unknown) {
    if (field === 'amount' ? amounts(a) === amounts(b) : ariveSyncSameValue(field, a, b)) return;
    changes.push({ field, label: labels[field] || ariveFieldLabel(field), before: present(field, a), after: present(field, b, true) });
  }
  // Folder and archive are displayed together as one move. No worker timestamp
  // or employee ID should count as a business change on its own.
  for (const key of managedPipelineFields) {
    if (omitted.has(key)) continue;
    add(key, before[key], after[key]);
  }
  for (const key of [...managedLoanFields, 'loanNumber'] as const) add(key, before.loan[key], after.loan[key]);
  return changes;
}

function missingReason(p?: Projection) {
  if (!p || p.enrollmentStatus === 'PENDING') return 'Waiting for the first verified check.';
  if (p.reviewConnectionCurrent === false) return 'Recheck this link on the current branch connection.';
  const issue = p.lastError || p.enrollmentIssue;
  if (isPilotAccessDenied(issue) || isPilotFileAccessError(issue)) return 'The branch could not access this file.';
  if (/no exact|no accessible|no matching|zero loans/i.test(issue || '')) return 'No matching Arive file was found for this number.';
  return 'Confirm the borrower, loan number and originator before relying on this link.';
}

const routingReview = new Set([
  'UNKNOWN_ADVERSE_REASON', 'UNKNOWN_STAGE', 'ARCHIVE_REVIEW', 'ARCHIVED_REVIEW', 'ARCHIVE_INDICATOR_UNAVAILABLE',
  'ADVERSE_INDICATOR_UNAVAILABLE', 'MANUAL_ROUTE_REVIEW', 'EARLY_STAGE_ROUTE_REVIEW',
]);
function previewRow(record: StaffRecord, p: Projection | undefined, now: Date, excluded: boolean, duplicate: boolean): LaunchRow {
  const { id, loan, sheet: from } = record;
  const row: LaunchRow = {
    id, borrower: loan.borrowerName, loanNumber: loan.loanNumber, from, to: null, group: 'REVIEW',
    verified: false, reasons: [], lastCheck: null, stage: null, changes: [],
  };
  function hold(reason: string) {
    row.reasons.push(reason);
    return row;
  }
  if (excluded) {
    row.group = 'EXCLUDED';
    return hold('Test or practice file. Excluded from staff totals.');
  }
  if (duplicate) return hold('More than one loan points at this Arive file. Resolve the duplicate link first.');
  if (!p || !usablePilotProjection(loan, p) || !p.collectedAt || p.reviewConnectionCurrent !== true
      || !/^\d{1,15}$/.test(p.ariveLoanId)) return hold(missingReason(p));
  if (record.ariveSync?.ariveGuid && record.ariveSync.ariveGuid !== p.ariveGuid) {
    return hold('The saved staff link and Pilot point to different Arive files.');
  }
  const snapshot = jsonRecord(p.snapshot);
  const managed = jsonRecord(snapshot.managed);
  if (!folders.includes(managed.sheet as StaffFolder) || !managed.pipelineStatus || !p.sheet
      || managed.sheet !== p.sheet || Boolean(managed.archivedAt) !== Boolean(p.archivedAt)) {
    return hold('The saved routing details are incomplete. Wait for a complete check.');
  }
  const after = effectivePilotRow(record, p);
  row.verified = true;
  row.lastCheck = p.collectedAt.toISOString();
  row.stage = String(jsonRecord(snapshot.source).stageLabel || p.sourceStage || '').slice(0, 100) || null;
  row.to = after.archivedAt ? 'ARCHIVED' : after.sheet;
  row.changes = compare(record, after);
  const reasons = new Set<string>();
  if (p.hasAttestation || isMiddleNamePilotLink(p.identityHash) || isCorrectedPilotLink(p.identityHash)) {
    reasons.add('A Pilot-specific identity match needs confirmation before use by staff.');
  }
  if (record.ariveSync?.operatorPaused) reasons.add('Staff automation is paused for this loan.');
  if (from !== row.to) {
    reasons.add(from === 'RESTRUCTURE' && row.to === 'PIPELINE'
      ? 'Confirm this return to Pipeline. Pilot cannot reverse a manual staff move.'
      : 'Review this folder change before rollout.');
  }
  if ((row.to === 'FUNDING' && !after.fundedAt) || (from === 'FUNDING' && !record.fundedAt)) {
    reasons.add('Verify the funded date.');
  }
  if ((from === 'FUNDING' || record.fundedAt || record.ariveSync?.everFunded || p.everFunded || loan.payrollCompRequests.length)
      && row.to !== 'FUNDING') reasons.add('Funding history is protected. A manager must confirm routing.');
  if (row.changes.some(c => (c.field === 'firstPaymentAt' || c.field === 'sixthPaymentAt' || c.field === 'fundedAt')
      && record[c.field] != null)) reasons.add('Confirm the existing funding or payment date before any update.');
  if (record.rateLockRequestedAt && !after.rateLockRequestedAt && record.rateLockRequestedAt.toISOString() !== p.baseRateLockRequestedAt) {
    reasons.add('The staff lock request changed after the Pilot check. Recheck before clearing it.');
  }
  for (const issue of syncIssues(snapshot.issues)) {
    if (routingReview.has(issue.code)) reasons.add('Confirm the Arive stage and routing indicators.');
    if (issue.code === 'FUNDED_REVERSAL_REVIEW' || issue.code === 'FUNDED_ADVERSE_REVIEW') reasons.add('Funding history is protected. A manager must confirm routing.');
    if (issue.code === 'PAYMENT_DATE_DISAGREEMENT' || issue.field === 'fundedAt') reasons.add('Verify the funding and payment dates.');
  }
  const age = +now - +p.collectedAt;
  const quiet = row.to === 'FUNDING' || row.to === 'ARCHIVED';
  const stale = age < 0 || age > (quiet ? ARIVE_QUIET_INTERVAL_MS : ARIVE_ACTIVE_INTERVAL_MS) || !!p.lastError || !!p.failureCount;
  if (stale) reasons.add(p.lastError || p.failureCount ? 'The last check failed. Showing the previous complete result.'
    : 'The last successful check is outside the ' + (quiet ? 'one-hour' : '60-second') + ' window.');
  row.reasons = [...reasons];
  row.group = stale ? 'STALE' : reasons.size ? 'REVIEW' : row.changes.length ? 'CHANGED' : 'UNCHANGED';
  return row;
}

export function previewAriveFeed(records: StaffRecord[], projections: Map<string, Projection>, tests: Set<string>, now: Date, query: ReadinessQuery) {
  const totals: Record<LaunchGroup, number> = { CHANGED: 0, UNCHANGED: 0, REVIEW: 0, STALE: 0, EXCLUDED: 0 };
  const matrix: ReadinessData['matrix'] = folders.map(from => ({
    from, total: 0, unmatched: 0, targets: { PIPELINE: 0, RESTRUCTURE: 0, FUNDING: 0, ARCHIVED: 0 },
  }));
  const intervals: (number | null)[] = [];
  const areas = Object.fromEntries(areaKeys.map(key => [key, { total: 0, held: 0 }])) as ReadinessData['areas'];
  const fields = new Map<string, ReadinessData['fields'][number]>();
  const rows: LaunchRow[] = [];
  let scope = 0, verified = 0, active = 0, activeVerified = 0, activeFresh = 0, moves = 0;
  const owners = new Map<string, string>();
  const duplicate = new Set<string>();
  const excluded = new Set(tests);
  for (const record of records) {
    const p = projections.get(record.id);
    if (p?.enrollmentStatus === 'EXCLUDED' || record.ariveSync?.enrollmentStatus === 'EXCLUDED') excluded.add(record.id);
    if (excluded.has(record.id) || p?.enrollmentStatus !== 'VERIFIED') continue;
    for (const key of [p.ariveLoanId && 'number:' + p.ariveLoanId, p.ariveGuid && 'guid:' + p.ariveGuid]) {
      if (!key) continue;
      const previous = owners.get(key);
      if (previous) { duplicate.add(previous); duplicate.add(record.id); }
      owners.set(key, record.id);
    }
  }
  const term = query.search?.trim().toLowerCase();
  for (const record of records) {
    const p = projections.get(record.id);
    const row = previewRow(record, p, now, excluded.has(record.id), duplicate.has(record.id));
    totals[row.group]++;
    const held = row.group === 'REVIEW' || row.group === 'STALE';
    const changed = new Set<ChangeArea>();
    for (const change of row.changes) {
      const { field, label } = change;
      const area = changeArea(change);
      changed.add(area);
      const item = fields.get(field) ?? { field, label, area, total: 0, held: 0 };
      item.total++;
      if (held) item.held++;
      fields.set(field, item);
    }
    for (const area of changed) {
      areas[area].total++;
      if (held) areas[area].held++;
    }
    if (row.group !== 'EXCLUDED') {
      scope++;
      const origin = matrix.find(m => m.from === row.from)!;
      origin.total++;
      if (row.verified && row.to) {
        origin.targets[row.to]++;
        verified++;
        if (row.from !== row.to) moves++;
      } else origin.unmatched++;
      if (row.from === 'PIPELINE') {
        active++;
        if (row.verified && p?.collectedAt) {
          activeVerified++;
          intervals.push(p.lastIntervalMs ?? null);
          const age = +now - +p.collectedAt;
          if (age >= 0 && age <= ARIVE_ACTIVE_INTERVAL_MS) activeFresh++;
        }
      }
    }
    if (query.group ? query.group !== row.group : row.group === 'EXCLUDED') continue;
    if (query.area && !changed.has(query.area)) continue;
    if (query.field && !row.changes.some(c => c.field === query.field)) continue;
    if (query.from && query.from !== row.from || query.to && query.to !== (row.to ?? 'UNMATCHED')) continue;
    if (term && ![row.borrower, row.loanNumber, row.verified && p?.ariveLoanId].some(v => v && v.toLowerCase().includes(term))) continue;
    rows.push(row);
  }
  rows.sort((a, b) => a.borrower.localeCompare(b.borrower) || a.id.localeCompare(b.id));
  const page = Math.min(query.page || 1, Math.max(1, Math.ceil(rows.length / pageSize)));
  return {
    asOf: now.toISOString(), scope, verified, active, activeVerified, activeFresh, moves, groups: totals, matrix, areas,
    fields: Array.from(fields.values()).sort((a, b) => a.label.localeCompare(b.label)),
    total: rows.length, page, pageSize, rows: rows.slice((page - 1) * pageSize, page * pageSize), intervals,
  };
}

// Admin III has company-wide pipeline visibility. The caller pins every read,
// including saved feed ownership and metrics, to the same read-only snapshot.
export async function readAriveReadiness(tx: Prisma.TransactionClient, now: Date, query: ReadinessQuery): Promise<ReadinessData> {
  const where = ariveRolloutCohortWhere(now);
  const records = await tx.processingPipelineLoan.findMany({ where, select: compareSelect });
  const projections = await readPilotProjections(records.map(row => row.id), 'readiness', tx);
  const sharedTests = await tx.processingPipelineLoan.findMany({
    where: { AND: [where, { sourceTask: { is: { submissionData: { path: ['leadershipPilotTest'], equals: true } } } }] },
    select: { id: true },
  });
  const practice = await tx.arivePracticeLoan.findMany({ select: { ariveLoanId: true, ariveGuid: true } });
  const tests = new Set(sharedTests.map(row => row.id));
  for (const row of records) {
    const p = projections.get(row.id);
    if (practice.some(test => test.ariveLoanId === row.loan.loanNumber || test.ariveLoanId === p?.ariveLoanId
        || test.ariveGuid && (test.ariveGuid === p?.ariveGuid || test.ariveGuid === row.ariveSync?.ariveGuid))) tests.add(row.id);
  }
  const { intervals, ...report } = previewAriveFeed(records, projections, tests, now, query);
  return { ...report, metrics: await readAriveReadinessMetrics(tx, now, intervals) };
}
