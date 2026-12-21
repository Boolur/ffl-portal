import 'server-only';
import { ariveReadOnlySession } from './ariveClient';
import { isAriveBudgetReady } from './ariveTransportPrisma';
import { projectAriveApplicationSnapshot } from './ariveApplicationSnapshot';
import { isArivePracticeFile, verifyAriveRolloutIdentity } from './ariveRollout';
import { normalizeAriveIdentity, withAriveDetailTeamEvidence, type AriveLoanIdentity, type AriveSavedIdentity } from './ariveIdentity';
import { jsonRecord } from './ariveSyncState';
import { importedSubjectProperty } from './mismoSubjectProperty';
import { prisma } from './prisma';

type Saved = AriveSavedIdentity & { propertyState?: string | null };
const inFlight = new Map<string, Promise<string | null>>();

function exactNumber(value: unknown, number: string) {
  return value === number || (Number.isSafeInteger(value) && String(value) === number);
}

function subjectAddress(details: Record<string, unknown>, number: string, state?: string | null) {
  if (details.subjectTBDIndicator != null && details.subjectTBDIndicator !== false) return null;
  const property = projectAriveApplicationSnapshot(details).property;
  if (!property?.street || !property.city || !property.state || !property.postalCode) return null;
  if (!/\d/.test(property.street) || !/^\d{5}(?:-?\d{4})?$/.test(property.postalCode)) return null;
  if ([property.street, property.city].some(value => /\b(?:tbd|unknown|pending|to be determined|n\/?a)\b/i.test(value))) return null;
  if (state?.trim() && normalizeAriveIdentity(state) !== normalizeAriveIdentity(property.state)) return null;
  // Do not silently omit a supplied unit if the projection rejected it.
  const unit = jsonRecord(details.subjectProperty).addressUnitIdentifier;
  if (unit != null && String(unit).trim() && !property.unit) return null;
  return importedSubjectProperty({
    loanNumber: number, subjectCount: 1, addressCount: 1, street: property.street, unit: property.unit ?? '',
    city: property.city, state: property.state, zip: property.postalCode,
  })?.address ?? null;
}

async function readSubject(loan: AriveLoanIdentity, saved: Saved): Promise<string | null> {
  const number = loan.loanNumber;
  if (await isArivePracticeFile(prisma, number, saved.ariveGuid)) return null;
  if (!(await isAriveBudgetReady()).ready) return null;
  const api = await ariveReadOnlySession();
  const result = jsonRecord(await api(`/loans?searchField=DISPLAY_ID&searchValue=${number}&limit=100&offset=0`));
  if (!Array.isArray(result.rows) || result.rows.length >= 100 || result.count !== result.rows.length) return null;
  const rows = result.rows.map(jsonRecord);
  const exact = rows.filter(row => exactNumber(row.ariveLoanId, number));
  if (exact.length !== 1) return null;
  const [summary] = exact;
  const guid = summary.sysGUID;
  if (typeof guid !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(guid) || (saved.ariveGuid && saved.ariveGuid !== guid)) return null;
  if (rows.some(row => row !== summary && row.sysGUID === guid)) return null;
  if (summary.subjectTBDIndicator != null && summary.subjectTBDIndicator !== false) return null;
  if (await isArivePracticeFile(prisma, number, guid)) return null;

  const details = jsonRecord(await api(`/loans/${encodeURIComponent(guid)}`));
  if (!exactNumber(details.ariveLoanId, number)) return null;
  const pin = { ...saved, ariveGuid: guid };
  // Search summaries can omit the team, but only this same file can supply it.
  const listed = verifyAriveRolloutIdentity(withAriveDetailTeamEvidence(summary, details), loan, pin);
  verifyAriveRolloutIdentity(details, loan, { ...pin, verifiedOriginatorEmail: listed.originatorEmail });
  // Some summaries also carry subject fields. A partial listing is fine, but
  // contradictory property information needs a human review.
  const listedProperty = jsonRecord(summary.subjectProperty);
  const subject = jsonRecord(details.subjectProperty);
  for (const field of ['addressLineText', 'addressUnitIdentifier', 'city', 'state', 'postalCode']) {
    const value = normalizeAriveIdentity(String(listedProperty[field] ?? ''));
    if (!value) continue;
    const full = normalizeAriveIdentity(String(subject[field] ?? ''));
    if (field === 'postalCode' ? value.slice(0, 5) !== full.slice(0, 5) : value !== full) return null;
  }
  return subjectAddress(details, number, saved.propertyState);
}

/** The caller scopes and rechecks the current file. Never persist a projection or expose provider errors. */
export async function lookupCurrentLoanSubject(loan: AriveLoanIdentity, saved: Saved = {}): Promise<string | null> {
  if (!/^[1-9]\d{5,8}$/.test(loan.loanNumber) || !loan.borrowerFirstName?.trim() || !loan.borrowerLastName?.trim()) return null;
  // Coalesce only identical, concurrent reads. An assignment or identity change must start a fresh verification.
  const key = JSON.stringify([loan.id, loan.loanNumber, loan.borrowerFirstName, loan.borrowerLastName,
    loan.loanOfficer.email, loan.secondaryLoanOfficer?.email, saved.ariveGuid, saved.verifiedOriginatorEmail, saved.propertyState]);
  const active = inFlight.get(key);
  if (active) return active;
  // Limit local fanout as well as honoring the shared transport budget.
  if (inFlight.size >= 2) return null;
  const pending = readSubject(loan, saved).catch(() => null).finally(() => inFlight.delete(key));
  inFlight.set(key, pending);
  return pending;
}
