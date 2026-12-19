import type { ProcessingPipelineRow } from '@/app/actions/processingPipelineActions';
import { ariveFieldMissing, arivePipelineWarnings } from './ariveSyncPresentation';
import { PROCESSING_PIPELINE_STATUS_OPTIONS } from './processingPipeline';

const statusLabels = new Map(PROCESSING_PIPELINE_STATUS_OPTIONS.map(({ value, label }) => [value, label]));
const ageBands = ['0–3 days', '4–7 days', '8–14 days', '15+ days'];

function typeLabel(raw: string | null) {
  const label = raw?.trim().replace(/[_\s]+/g, ' ') || '';
  switch (label.toLowerCase().replace(/[\s/-]/g, '')) {
    case '': case 'unknown': case 'unspecified': case 'na': case 'notsupplied': return 'Unknown';
    case 'conv': case 'conventional': return 'Conventional';
    case 'nonqm': return 'Non-QM';
    case 'vacashout': return 'VA Cashout';
    case 'irr': case 'irrrl': return 'IRRRL';
    case 'fha': case 'va': case 'usda': case 'heloc': case 'heloan': case 'dscr': return label.toUpperCase();
    default: return label;
  }
}

function ranked(counts: Map<string, number>) {
  return Array.from(counts, ([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'en'));
}

/** The caller supplies the filtered grid rows, including those outside the viewport. */
export function summarizePilotPipeline(rows: readonly ProcessingPipelineRow[], now: Date, includeVolume = true) {
  const stages = new Map<string, number>();
  const types = new Map<string, number>();
  const ages = ageBands.map(label => ({ label, count: 0 }));
  const alerts = { Title: 0, Payoff: 0, Insurance: 0, Appraisal: 0, CD: 0, 'Rate lock': 0 };
  const alertLabels = Object.keys(alerts) as (keyof typeof alerts)[];
  let flaggedLoans = 0;
  let unknownAge = 0;
  let totalCents = 0;
  let loansWithAmount = 0;

  for (const row of rows) {
    const sync = row.ariveSync;
    const stage = ariveFieldMissing(sync, 'pipelineStatus') ? 'Unknown'
      : sync?.enabled ? sync.stageLabel?.trim() || 'Unknown'
      : statusLabels.get(row.pipelineStatus) || 'Unknown';
    const type = ariveFieldMissing(sync, 'loanType') ? 'Unknown' : typeLabel(row.loanType);
    stages.set(stage, (stages.get(stage) ?? 0) + 1);
    types.set(type, (types.get(type) ?? 0) + 1);

    const amount = includeVolume ? row.loan.amount : 0;
    if (!ariveFieldMissing(sync, 'loanAmount') && Number.isFinite(amount) && amount > 0) {
      totalCents += Math.round(amount * 100);
      loansWithAmount++;
    }

    const days = row.daysInStatus;
    if ((sync?.enabled && !sync.stageDate) || ariveFieldMissing(sync, 'daysInStatus') ||
        ariveFieldMissing(sync, 'stageDate') || ariveFieldMissing(sync, 'statusChangedAt') ||
        !Number.isFinite(days) || days < 0) {
      unknownAge++;
    } else {
      ages[days <= 3 ? 0 : days <= 7 ? 1 : days <= 14 ? 2 : 3].count++;
    }

    // Use the same clock, lender exceptions and field visibility as the grid.
    const warning = arivePipelineWarnings(row, now);
    const flags = {
      Title: warning.title && !ariveFieldMissing(sync, 'titleStatus'),
      Payoff: (warning.payoff && !ariveFieldMissing(sync, 'payoffStatus')) ||
        (warning.payoffExpiration !== 'none' && !ariveFieldMissing(sync, 'payoffExpiresAt')),
      Insurance: warning.hoi && !ariveFieldMissing(sync, 'hoiStatus'),
      Appraisal: warning.appraisalBack && !ariveFieldMissing(sync, 'appraisalBackAt'),
      CD: warning.cdSent && !ariveFieldMissing(sync, 'cdSent'),
      'Rate lock': (warning.rateLockExpiring || warning.rateLockAfterAppraisal) && !ariveFieldMissing(sync, 'rateLock'),
    };
    let flagged = false;
    for (const label of alertLabels) {
      if (flags[label]) {
        alerts[label]++;
        flagged = true;
      }
    }
    if (flagged) flaggedLoans++;
  }
  if (unknownAge) ages.push({ label: 'Unknown', count: unknownAge });
  return {
    count: rows.length,
    totalVolume: loansWithAmount ? totalCents / 100 : null,
    averageAmount: loansWithAmount ? Math.round(totalCents / loansWithAmount) / 100 : null,
    loansWithAmount,
    stages: ranked(stages),
    types: ranked(types),
    ages,
    alerts: alertLabels.map(label => ({ label, count: alerts[label] })),
    flaggedLoans,
  };
}

export type PipelinePilotSummary = ReturnType<typeof summarizePilotPipeline>;
