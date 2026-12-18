import type { ProcessingPipelineLoan } from '@prisma/client';
import type { AriveNote } from './ariveClient';
import type { AriveRolloutCurrent, AriveRolloutPlan } from './arivePipelineMapping';
import { ARIVE_STRUCTURED_NOTE_KEYS, parseAriveStructuredNotes, type AriveStructuredNoteKey, type AriveStructuredNoteSource } from './ariveStructuredNotes';
import { jsonRecord } from './ariveSyncState';
import { ariveSyncFieldLabel, type AriveSyncIssue } from './ariveSyncTypes';

export function previousObservation(snapshot: Record<string, unknown>) {
  const trackers = jsonRecord(snapshot.source).trackers;
  const one = (name: string) => { const matches = Array.isArray(trackers) ? trackers.map(jsonRecord).filter(t => t.name === name) : []; return matches.length === 1 ? matches[0] : {}; };
  const lock = one('RATE_LOCK').status;
  const rateLock = lock === 'Locked' ? true : typeof lock === 'string' && ['None', 'Requested', 'Expired', 'Rejected'].includes(lock) ? false : undefined;
  const appraisal = one('APPRAISAL').status; const needed = jsonRecord(snapshot.managed).appraisalNeeded;
  return {
    ...(typeof rateLock === 'boolean' && typeof snapshot.readStartedAt === 'string' ? { rateLock, observedAt: snapshot.readStartedAt } : {}),
    ...(typeof appraisal === 'string' && typeof needed === 'boolean' ? { appraisal: { status: appraisal, needed } } : {}),
  };
}

type NotePatch = Partial<Pick<ProcessingPipelineLoan, 'missingItemsCurrentStatus' | 'estimatedSigningAt' | 'payoffExpiresAt'>>;
const noteTargets: Partial<Record<AriveStructuredNoteKey, keyof NotePatch>> = {
  pendingItems: 'missingItemsCurrentStatus', scheduledSigning: 'estimatedSigningAt', payoffExpiry: 'payoffExpiresAt',
};

/** Both views retain all eight structured fields, but only the mapped three
 * affect the pipeline. Resolve missing dates after applying note instructions. */
export function projectAriveNoteFields(input: {
  plan: Pick<AriveRolloutPlan, 'patch' | 'source' | 'issues'>;
  current: Pick<AriveRolloutCurrent, 'estimatedSigningAt' | 'payoffExpiresAt' | 'payoffStatus'>;
  notes: readonly AriveNote[];
  priorSources: Partial<Record<AriveStructuredNoteKey, AriveStructuredNoteSource>>;
  priorValues: Partial<Record<AriveStructuredNoteKey, string | null>>;
}) {
  const { plan, current } = input;
  const fieldSources = { ...input.priorSources };
  const structuredValues = { ...input.priorValues };
  const parsed = parseAriveStructuredNotes(input.notes, fieldSources);
  const issues: AriveSyncIssue[] = plan.issues.filter(issue => !['estimatedSigningAt', 'payoffExpiresAt'].includes(issue.field));
  const notePatch: NotePatch = {};
  for (const key of ARIVE_STRUCTURED_NOTE_KEYS) {
    const field = parsed.fields[key];
    if (field.action === 'KEEP') continue;
    const target = noteTargets[key];
    const value = field.action === 'CLEAR' ? null : field.value;
    structuredValues[key] = value;
    if (field.source) fieldSources[key] = field.source;
    if (target === 'missingItemsCurrentStatus') notePatch[target] = value;
    else if (target) notePatch[target] = value === null ? null : new Date(`${value}T00:00:00.000Z`);
  }
  for (const issue of parsed.issues) {
    const field = noteTargets[issue.field] || issue.field;
    issues.push({ field, code: issue.code,
      message: `${ariveSyncFieldLabel(field)}: ${issue.code.replaceAll('_', ' ').toLowerCase()}. The previous value was retained; correct the source note in Arive.` });
  }
  const signing = 'estimatedSigningAt' in notePatch ? notePatch.estimatedSigningAt : current.estimatedSigningAt;
  const expiry = 'payoffExpiresAt' in notePatch ? notePatch.payoffExpiresAt : current.payoffExpiresAt;
  const payoff = 'payoffStatus' in plan.patch ? plan.patch.payoffStatus : current.payoffStatus;
  if (['DOCS_OUT', 'DOCS_SIGNED'].includes(plan.source.stage) && !signing)
    issues.push({ field: 'estimatedSigningAt', code: 'MISSING_SIGNING_DATE', message: 'Documents are out/signed, but no valid Scheduled Signing note supplies a date.' });
  if (payoff === 'RECEIVED' && !expiry)
    issues.push({ field: 'payoffExpiresAt', code: 'MISSING_PAYOFF_EXPIRY', message: 'Payoff is received, but no valid Payoff Expiry note supplies a date.' });
  return { notePatch, issues, structuredValues, fieldSources };
}
