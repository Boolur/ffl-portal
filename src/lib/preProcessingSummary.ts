import type { PipelineMilestoneKey, PipelineMilestoneRow } from '../app/actions/pipelineReportingActions';

const stagesInOrder: PipelineMilestoneKey[] = ['plusOne', 'pendingStp', 'disclosures', 'processing', 'fundings'];
const stageNames = {
  plusOne: '+1s', pendingStp: 'Pending STP', disclosures: 'Disclosures',
  processing: 'Processing', fundings: 'Funded',
};
const pacific = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: 'numeric', day: 'numeric',
});

// Count calendar boundaries in portal time, including 23- and 25-hour days.
function calendarDay(date: Date) {
  if (!Number.isFinite(date.getTime())) return NaN;
  const parts = pacific.formatToParts(date);
  const part = (key: string) => Number(parts.find(p => p.type === key)?.value);
  return Date.UTC(part('year'), part('month') - 1, part('day')) / 86_400_000;
}

function loanNumber(row: PipelineMilestoneRow) {
  const number = row.loanNumber?.toUpperCase().replace(/\s+/g, '');
  return number && /[1-9]/.test(number) ? number : null;
}

function groupLoans(rows: readonly PipelineMilestoneRow[]) {
  // A payroll record may lack a loan ID. Only link its number if unambiguous.
  const identities = new Map<string, string | null>();
  for (const row of rows) {
    const id = row.loanId?.trim();
    const number = loanNumber(row);
    if (!id || !number) continue;
    identities.set(number, identities.has(number) && identities.get(number) !== id ? null : id);
  }
  const loans = new Map<string, PipelineMilestoneRow[]>();
  for (const [index, row] of rows.entries()) {
    const number = loanNumber(row);
    const id = row.loanId?.trim() || (number && identities.get(number));
    const key = id ? 'loan:' + id : number ? 'number:' + number
      : !row.id?.trim() ? 'row:' + index
      : (row.milestone === 'fundings' ? 'payroll:' : 'task:') + row.id;
    const group = loans.get(key);
    if (group) group.push(row);
    else loans.set(key, [row]);
  }
  return loans;
}

// As in Tasks, a loan's program can represent its purpose. Only classify type fields.
function typeLabel(raw: string | null | undefined) {
  switch (raw?.toLowerCase().replace(/[^a-z0-9]/g, '')) {
    case 'conventional': case 'conv': return 'Conventional';
    case 'fha': case 'fhastreamline': return 'FHA';
    case 'va': case 'vacashout': case 'vairrrl': case 'irrrl': return 'VA';
    case 'usda': case 'usdard': case 'ruraldevelopment': return 'USDA';
    case 'heloc': case 'homeequitylineofcredit': return 'HELOC';
    case 'heloan': case 'homeequityloan': return 'HELOAN';
    case 'nonqm': case 'cashoutnonqm': return 'Non-QM';
    case 'reverse': case 'reversemortgage': case 'hecm': return 'Reverse';
    case undefined: case '': case 'na': case 'unknown': case 'unspecified': return null;
    default: return 'Other';
  }
}

function ranked(counts: Map<string, number>) {
  return Array.from(counts, ([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'en'));
}

/** Supply all scoped milestone rows, before presentation limits on the five lists. */
export function summarizePreProcessing(rows: readonly PipelineMilestoneRow[], now: Date) {
  const loans = groupLoans(rows);
  const stages = new Map<string, number>();
  const types = new Map<string, number>();
  const ages = ['0–3 days', '4–7 days', '8–14 days', '15+ days'].map(label => ({ label, count: 0 }));
  const today = calendarDay(now);
  let pendingCount = 0;
  let unknownAge = 0;
  let totalCents = 0;
  let loansWithAmount = 0;
  let disclosures = 0;
  let processing = 0;
  let actionableLoans = 0;

  for (const group of loans.values()) {
    let stage: PipelineMilestoneKey = 'plusOne';
    let principal: number | null = null;
    let oldestPending: number | null = null;
    const submittedTypes = new Set<string>();
    const payrollTypes = new Set<string>();
    for (const row of group) {
      if (stagesInOrder.indexOf(row.milestone) > stagesInOrder.indexOf(stage)) stage = row.milestone;
      // A funding card's amount is expected revenue, never loan principal.
      const amount = row.milestone === 'fundings' ? row.principalAmount : row.amount;
      if (amount != null && amount > 0 && Number.isFinite(amount) && (principal === null || row.milestone === 'fundings')) {
        principal = amount;
      }
      const submitted = typeLabel(row.fileDetails.task?.submittedFields.find(f => f.label === 'Loan Type')?.value);
      const payroll = typeLabel(row.fileDetails.payroll?.loanType);
      if (submitted) submittedTypes.add(submitted);
      if (payroll) payrollTypes.add(payroll);
      if (row.milestone === 'pendingStp') {
        const opened = Date.parse(row.occurredAt);
        oldestPending = Math.min(oldestPending ?? Infinity, Number.isFinite(opened) ? opened : Infinity);
      }
    }

    const label = stageNames[stage];
    stages.set(label, (stages.get(label) ?? 0) + 1);
    const evidence = payrollTypes.size ? payrollTypes : submittedTypes;
    const type = evidence.size === 1 ? [...evidence][0] : 'Unknown';
    types.set(type, (types.get(type) ?? 0) + 1);
    if (principal !== null) {
      totalCents += Math.round(principal * 100);
      loansWithAmount++;
    }

    // A disclosed loan can still be awaiting submission to Processing.
    if (oldestPending !== null) {
      pendingCount++;
      const days = today - calendarDay(new Date(oldestPending));
      if (!Number.isFinite(days) || days < 0) unknownAge++;
      else ages[days <= 3 ? 0 : days <= 7 ? 1 : days <= 14 ? 2 : 3].count++;
    }
    if (stage === 'fundings' || stage === 'processing') continue;
    const canDisclose = group.some(row => row.availableSubmissions.disclosures);
    const canProcess = group.some(row => row.availableSubmissions.processing);
    if (canDisclose) disclosures++;
    if (canProcess) processing++;
    if (canDisclose || canProcess) actionableLoans++;
  }
  if (unknownAge) ages.push({ label: 'Unknown', count: unknownAge });
  return {
    count: loans.size,
    totalVolume: loansWithAmount ? totalCents / 100 : null,
    averageAmount: loansWithAmount ? Math.round(totalCents / loansWithAmount) / 100 : null,
    loansWithAmount,
    stages: ranked(stages),
    types: ranked(types),
    ages,
    pendingCount,
    submissions: [{ label: 'Disclosures', count: disclosures }, { label: 'Processing', count: processing }],
    actionableLoans,
  };
}

export type PreProcessingSummary = ReturnType<typeof summarizePreProcessing>;
