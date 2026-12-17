'use client';

import { PortalLoadingState } from '@/components/layout/PortalLoadingState';

import React, { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { leaderboardRangeHref } from '@/lib/leaderboardQuery';
import {
  ChevronDown,
  CircleDollarSign,
  ClipboardCheck,
  Download,
  Edit3,
  FileText,
  Home,
  Loader2,
  Medal,
  FileSpreadsheet,
  RefreshCw,
  RotateCcw,
  Trophy,
  UserCircle,
  Users2,
  X,
} from 'lucide-react';
import {
  actionPendingStpLoan,
  getLeaderboardClientMilestoneReport,
  getLeaderboardDeadDealReport,
  getLeaderboardFallOutReport,
  getLeaderboardReport,
  getLeaderboardWaterfallReport,
  type LeaderboardClientMilestoneReport,
  updateLeaderboardLoanDetails,
  type LeaderboardDeadDealReport,
  type LeaderboardDetailRow,
  type LeaderboardEditInput,
  type LeaderboardFallOutReport,
  type LeaderboardLeadSourceRow,
  type LeaderboardLeadVendorOption,
  type LeaderboardLenderRow,
  type LeaderboardMetric,
  type LeaderboardLoanOfficerOption,
  type LeaderboardMilestoneKey,
  type LeaderboardOfficerRow,
  type LeaderboardRangePreset,
  type LeaderboardReport,
  type LeaderboardReportFilters,
  type LeaderboardWaterfallReport,
  type PendingStpActionInput,
} from '@/app/actions/leaderboardActions';
import {
  ResizeHandle,
  useColumnWidths,
} from '@/components/admin/leads/shared/columnCustomization';
import {
  teamColorClasses,
} from '@/components/admin/leads/LeadUserTeamManager';

type Props = {
  initialReport: LeaderboardReport;
};

type SortDirection = 'asc' | 'desc';
type SortKey =
  | 'loanOfficerName'
  | 'plusOne.volume'
  | 'plusOne.units'
  | 'plusOne.revenue'
  | 'disclosures.volume'
  | 'disclosures.units'
  | 'processing.volume'
  | 'processing.units'
  | 'processing.revenue'
  | 'fundings.volume'
  | 'fundings.units'
  | 'fundings.revenue';
type LeaderboardColumnId = SortKey;
type DetailSortKey = 'loan' | 'milestone' | 'amount' | 'revenue' | 'details' | 'occurredAt';
type LeaderboardView = 'loanOfficers' | 'lenders' | 'leadSources';
type DisplayLeaderboardRow = {
  id: string;
  label: string;
  subLabel: string;
  source: LeaderboardView;
  plusOne: LeaderboardOfficerRow['plusOne'];
  disclosures: LeaderboardOfficerRow['disclosures'];
  processing: LeaderboardOfficerRow['processing'];
  fundings: LeaderboardOfficerRow['fundings'];
  depth?: number;
  isLeadSourceGroup?: boolean;
  expandable?: boolean;
  childCount?: number;
  childIds?: string[];
};

const PRESETS: Array<{ value: LeaderboardRangePreset; label: string }> = [
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'previousMonth', label: 'Previous Month' },
  { value: 'ytd', label: 'YTD' },
  { value: 'allTime', label: 'All Time' },
  { value: 'custom', label: 'Date Range' },
];

const LEADERBOARD_COLUMNS: Array<{
  id: LeaderboardColumnId;
  label: string;
  defaultWidth: number;
  minWidth: number;
  align: 'left' | 'center' | 'right';
}> = [
  { id: 'loanOfficerName', label: 'Loan Officer', defaultWidth: 290, minWidth: 220, align: 'left' },
  { id: 'plusOne.volume', label: 'Volume', defaultWidth: 140, minWidth: 118, align: 'center' },
  { id: 'plusOne.units', label: 'Units', defaultWidth: 86, minWidth: 74, align: 'center' },
  { id: 'plusOne.revenue', label: 'Revenue', defaultWidth: 128, minWidth: 112, align: 'center' },
  { id: 'disclosures.volume', label: 'Volume', defaultWidth: 140, minWidth: 118, align: 'center' },
  { id: 'disclosures.units', label: 'Units', defaultWidth: 86, minWidth: 74, align: 'center' },
  { id: 'processing.volume', label: 'Volume', defaultWidth: 150, minWidth: 122, align: 'center' },
  { id: 'processing.units', label: 'Units', defaultWidth: 86, minWidth: 74, align: 'center' },
  { id: 'processing.revenue', label: 'Revenue', defaultWidth: 128, minWidth: 112, align: 'center' },
  { id: 'fundings.volume', label: 'Volume', defaultWidth: 140, minWidth: 118, align: 'center' },
  { id: 'fundings.units', label: 'Units', defaultWidth: 86, minWidth: 74, align: 'center' },
  { id: 'fundings.revenue', label: 'Revenue', defaultWidth: 128, minWidth: 112, align: 'center' },
];

const SUMMARY_COLUMNS = LEADERBOARD_COLUMNS.filter(column => !column.id.endsWith('.revenue'));
const LEADERBOARD_COLUMN_WIDTHS_KEY = 'ffl:leaderboard-column-widths:v1';
const PORTAL_TIME_ZONE = 'America/Los_Angeles';
const LEAD_SOURCE_EDIT_OPTIONS = [
  'Lead Buy',
  'Mailer',
  'Warm Transfer',
  'Referral',
  'Return Client',
  'Self Generated',
  'Other',
];
const LEAD_SOURCE_GROUP_LABELS = ['Lead Buy'];

const MILESTONE_TONES = {
  plusOne: 'border-emerald-300 bg-emerald-100 text-emerald-800',
  disclosures: 'border-[#2DE2E6]/60 bg-[#2DE2E6]/15 text-slate-900',
  processing: 'border-purple-300 bg-purple-100 text-purple-800',
  fundings: 'border-amber-300 bg-amber-100 text-amber-800',
} satisfies Record<LeaderboardDetailRow['milestone'], string>;

const DETAIL_MILESTONE_LABELS = {
  plusOne: '+1s',
  disclosures: 'Pending STP',
  processing: 'Processing/QC',
  fundings: 'Fundings',
} satisfies Record<LeaderboardMilestoneKey, string>;

const MODAL_METRIC_TONES = {
  plusOne: {
    card: 'border-emerald-100 bg-gradient-to-br from-emerald-50/90 via-white to-white',
    activeCard: 'border-emerald-300 bg-emerald-600 text-white shadow-lg shadow-emerald-200/70 ring-2 ring-emerald-200',
    label: 'text-emerald-700',
    value: 'text-emerald-950',
    activeLabel: 'text-emerald-50',
    activeValue: 'text-white',
    activeDetail: 'text-emerald-50/85',
  },
  disclosures: {
    card: 'border-[#2DE2E6]/30 bg-gradient-to-br from-[#2DE2E6]/15 via-white to-white',
    activeCard: 'border-[#2DE2E6] bg-[#2DE2E6] text-slate-950 shadow-lg shadow-cyan-200/70 ring-2 ring-[#2DE2E6]/40',
    label: 'text-cyan-700',
    value: 'text-slate-950',
    activeLabel: 'text-slate-800',
    activeValue: 'text-slate-950',
    activeDetail: 'text-slate-700',
  },
  processing: {
    card: 'border-purple-100 bg-gradient-to-br from-purple-50/90 via-white to-white',
    activeCard: 'border-purple-300 bg-purple-600 text-white shadow-lg shadow-purple-200/70 ring-2 ring-purple-200',
    label: 'text-purple-700',
    value: 'text-purple-950',
    activeLabel: 'text-purple-50',
    activeValue: 'text-white',
    activeDetail: 'text-purple-50/85',
  },
  fundings: {
    card: 'border-amber-100 bg-gradient-to-br from-amber-50/90 via-white to-white',
    activeCard: 'border-amber-300 bg-amber-500 text-white shadow-lg shadow-amber-200/70 ring-2 ring-amber-200',
    label: 'text-amber-700',
    value: 'text-amber-950',
    activeLabel: 'text-amber-50',
    activeValue: 'text-white',
    activeDetail: 'text-amber-50/85',
  },
} satisfies Record<'plusOne' | 'disclosures' | 'processing' | 'fundings', {
  card: string;
  activeCard: string;
  label: string;
  value: string;
  activeLabel: string;
  activeValue: string;
  activeDetail: string;
}>;

function cx(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(' ');
}

function dateInputValue(value: string) {
  return value.slice(0, 10);
}

function formatNumber(value: number) {
  return new Intl.NumberFormat('en-US').format(value);
}

function formatCurrency(value: number | null) {
  if (value === null) return 'N/A';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(value);
}

function moneyInputValue(value: number | null) {
  if (value === null) return '';
  return String(Math.round(value * 100) / 100);
}

function excelEscape(value: unknown) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function excelMoneyCell(value: number) {
  return `<td class="money">${Math.round(value * 100) / 100}</td>`;
}

function excelNumberCell(value: number) {
  return `<td class="number">${value}</td>`;
}

function excelDecimalCell(value: number | null) {
  return `<td class="decimal">${value === null ? 'N/A' : Math.round(value * 10) / 10}</td>`;
}

function excelPercentCell(value: number | null) {
  return `<td class="percent">${value === null ? 'N/A' : value}</td>`;
}

function excelXmlCell(value: unknown, styleId = 'Default', type: 'String' | 'Number' = 'String') {
  return `<Cell ss:StyleID="${styleId}"><Data ss:Type="${type}">${excelEscape(value)}</Data></Cell>`;
}

function excelXmlNumberCell(value: number, styleId = 'Number') {
  return excelXmlCell(Math.round(value * 100) / 100, styleId, 'Number');
}

function excelWorksheetName(value: string, fallback: string, existingNames: Set<string>) {
  const base = (value || fallback)
    .replace(/[\\/?*\[\]:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 31) || fallback;
  let name = base;
  let suffix = 2;
  while (existingNames.has(name.toLowerCase())) {
    const marker = ` ${suffix}`;
    name = `${base.slice(0, 31 - marker.length)}${marker}`;
    suffix += 1;
  }
  existingNames.add(name.toLowerCase());
  return name;
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function normalizeReportLoanNumber(value: string | null | undefined) {
  return String(value || '').trim().toUpperCase().replace(/\s+/g, '');
}

function reportLoanKeys(row: LeaderboardDetailRow) {
  return [
    row.loanId ? `loan:${row.loanId}` : '',
    row.loanNumber ? `number:${normalizeReportLoanNumber(row.loanNumber)}` : '',
  ].filter(Boolean);
}

function calculateAverageDaysToStp(report: LeaderboardReport) {
  const processingByKey = new Map<string, Date>();
  for (const row of report.detailRows) {
    if (row.milestone !== 'processing') continue;
    const occurredAt = new Date(row.occurredAt);
    for (const key of reportLoanKeys(row)) {
      const existing = processingByKey.get(key);
      if (!existing || occurredAt < existing) {
        processingByKey.set(key, occurredAt);
      }
    }
  }

  const totalsByOfficer = new Map<string, { totalDays: number; count: number }>();
  let totalDays = 0;
  let count = 0;
  for (const row of report.detailRows) {
    if (row.milestone !== 'plusOne') continue;
    const plusOneAt = new Date(row.occurredAt);
    const processingAt = reportLoanKeys(row)
      .map((key) => processingByKey.get(key))
      .find((date): date is Date => Boolean(date && date >= plusOneAt));
    if (!processingAt) continue;

    const days = Math.max(
      0,
      (processingAt.getTime() - plusOneAt.getTime()) / (24 * 60 * 60 * 1000)
    );
    const officerTotal = totalsByOfficer.get(row.creditedLoanOfficerId) || { totalDays: 0, count: 0 };
    officerTotal.totalDays += days;
    officerTotal.count += 1;
    totalsByOfficer.set(row.creditedLoanOfficerId, officerTotal);
    totalDays += days;
    count += 1;
  }

  return {
    byOfficer: totalsByOfficer,
    overallAverage: count > 0 ? totalDays / count : null,
  };
}

function exportLoanOfficerLeaderboard(report: LeaderboardReport) {
  const start = dateInputValue(report.filters.startDate);
  const end = dateInputValue(report.filters.endDate);
  const generatedAt = formatDateTime(report.generatedAt);
  const rows = [...report.rows].sort(
    (a, b) =>
      b.plusOne.volume - a.plusOne.volume ||
      b.plusOne.units - a.plusOne.units ||
      a.loanOfficerName.localeCompare(b.loanOfficerName)
  );
  const averageDaysToStp = calculateAverageDaysToStp(report);
  const totals = rows.reduce(
    (sum, row) => {
      sum.plusOne.volume += row.plusOne.volume;
      sum.plusOne.units += row.plusOne.units;
      sum.plusOne.revenue += row.plusOne.revenue;
      sum.disclosures.volume += row.disclosures.volume;
      sum.disclosures.units += row.disclosures.units;
      sum.processing.volume += row.processing.volume;
      sum.processing.units += row.processing.units;
      sum.processing.revenue += row.processing.revenue;
      sum.fundings.volume += row.fundings.volume;
      sum.fundings.units += row.fundings.units;
      sum.fundings.revenue += row.fundings.revenue;
      return sum;
    },
    {
      plusOne: { volume: 0, units: 0, revenue: 0 },
      disclosures: { volume: 0, units: 0 },
      processing: { volume: 0, units: 0, revenue: 0 },
      fundings: { volume: 0, units: 0, revenue: 0 },
    }
  );

  const bodyRows = rows.map((row, index) => `
    <tr class="${index % 2 === 0 ? 'row-white' : 'row-muted'}">
      <td class="rank">${index + 1}</td>
      <td class="name">${excelEscape(row.loanOfficerName)}</td>
      <td class="email">${excelEscape(row.loanOfficerEmail)}</td>
      ${excelDecimalCell((() => {
        const officerAverage = averageDaysToStp.byOfficer.get(row.loanOfficerId);
        return officerAverage ? officerAverage.totalDays / officerAverage.count : null;
      })())}
      ${excelMoneyCell(row.plusOne.volume)}
      ${excelNumberCell(row.plusOne.units)}
      ${excelMoneyCell(row.plusOne.revenue)}
      ${excelMoneyCell(row.disclosures.volume)}
      ${excelNumberCell(row.disclosures.units)}
      ${excelMoneyCell(row.processing.volume)}
      ${excelNumberCell(row.processing.units)}
      ${excelMoneyCell(row.processing.revenue)}
      ${excelMoneyCell(row.fundings.volume)}
      ${excelNumberCell(row.fundings.units)}
      ${excelMoneyCell(row.fundings.revenue)}
    </tr>
  `).join('');

  const workbookHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    table { border-collapse: collapse; font-family: Calibri, Arial, sans-serif; font-size: 11pt; }
    th, td { border: 1px solid #cbd5e1; padding: 8px 10px; }
    .title { background: #0f172a; color: #ffffff; font-size: 18pt; font-weight: 800; text-align: left; }
    .subtitle { background: #e2e8f0; color: #334155; font-weight: 700; text-align: left; }
    .group { color: #ffffff; font-weight: 800; text-align: center; }
    .plus-one { background: #047857; }
    .disclosures { background: #2DE2E6; color: #0f172a; }
    .processing { background: #7e22ce; }
    .fundings { background: #b45309; }
    .column { background: #f8fafc; color: #475569; font-weight: 800; text-align: center; }
    .rank { background: #f1f5f9; color: #0f172a; font-weight: 800; text-align: center; }
    .name { color: #0f172a; font-weight: 800; min-width: 190px; }
    .email { color: #64748b; min-width: 220px; }
    .money { mso-number-format:"$#,##0"; text-align: right; font-weight: 700; }
    .number { mso-number-format:"0"; text-align: center; font-weight: 700; }
    .decimal { mso-number-format:"0.0"; text-align: center; font-weight: 700; }
    .total { background: #dbeafe; color: #0f172a; font-weight: 900; }
    .row-white { background: #ffffff; }
    .row-muted { background: #f8fafc; }
  </style>
</head>
<body>
  <table>
    <tr><th class="title" colspan="15">Federal First Lending - Loan Officer Production Leaderboard</th></tr>
    <tr><td class="subtitle" colspan="15">Range: ${excelEscape(formatDate(report.filters.startDate))} - ${excelEscape(formatDate(report.filters.endDate))} &nbsp; | &nbsp; Generated: ${excelEscape(generatedAt)}</td></tr>
    <tr>
      <th class="column" rowspan="2">Rank</th>
      <th class="column" rowspan="2">Loan Officer</th>
      <th class="column" rowspan="2">Email</th>
      <th class="column" rowspan="2">Avg Days +1 to STP</th>
      <th class="group plus-one" colspan="3">+1s</th>
      <th class="group disclosures" colspan="2">Pending STP</th>
      <th class="group processing" colspan="3">Submitted to Processing/QC</th>
      <th class="group fundings" colspan="3">Fundings</th>
    </tr>
    <tr>
      <th class="column">Volume</th>
      <th class="column">Units</th>
      <th class="column">Revenue</th>
      <th class="column">Volume</th>
      <th class="column">Units</th>
      <th class="column">Volume</th>
      <th class="column">Units</th>
      <th class="column">Revenue</th>
      <th class="column">Volume</th>
      <th class="column">Units</th>
      <th class="column">Revenue</th>
    </tr>
    <tr class="total">
      <td class="rank">Total</td>
      <td class="name">All Loan Officers</td>
      <td class="email">${rows.length} loan officers</td>
      ${excelDecimalCell(averageDaysToStp.overallAverage)}
      ${excelMoneyCell(totals.plusOne.volume)}
      ${excelNumberCell(totals.plusOne.units)}
      ${excelMoneyCell(totals.plusOne.revenue)}
      ${excelMoneyCell(totals.disclosures.volume)}
      ${excelNumberCell(totals.disclosures.units)}
      ${excelMoneyCell(totals.processing.volume)}
      ${excelNumberCell(totals.processing.units)}
      ${excelMoneyCell(totals.processing.revenue)}
      ${excelMoneyCell(totals.fundings.volume)}
      ${excelNumberCell(totals.fundings.units)}
      ${excelMoneyCell(totals.fundings.revenue)}
    </tr>
    ${bodyRows}
  </table>
</body>
</html>`;

  downloadBlob(
    new Blob([workbookHtml], { type: 'application/vnd.ms-excel;charset=utf-8;' }),
    `loan-officer-leaderboard-${start}-to-${end}.xls`
  );
}

function exportClientMilestoneReport(report: LeaderboardClientMilestoneReport) {
  const start = dateInputValue(report.filters.startDate);
  const end = dateInputValue(report.filters.endDate);
  const generatedAt = formatDateTime(report.generatedAt);
  const isProcessing = report.milestone === 'processing';
  const tone = isProcessing
    ? {
        title: '#581c87',
        subtitleBg: '#f3e8ff',
        subtitleText: '#6b21a8',
        columnBg: '#faf5ff',
        columnText: '#7e22ce',
        summaryBg: '#f3e8ff',
      }
    : {
        title: '#047857',
        subtitleBg: '#d1fae5',
        subtitleText: '#065f46',
        columnBg: '#ecfdf5',
        columnText: '#047857',
        summaryBg: '#d1fae5',
      };
  const rows = report.rows.map((row, index) => `
    <tr class="${index % 2 === 0 ? 'row-white' : 'row-muted'}">
      ${excelNumberCell(index + 1)}
      <td class="date">${excelEscape(formatDateTime(row.submittedAt))}</td>
      <td class="name">${excelEscape(row.loanOfficerName)}</td>
      <td>${excelEscape(row.primaryLoanOfficerName)}</td>
      <td>${excelEscape(row.secondaryLoanOfficerName || '')}</td>
      <td class="name">${excelEscape(row.borrowerName)}</td>
      <td class="mono">${excelEscape(row.ariveNumber)}</td>
      ${excelMoneyCell(row.loanAmount)}
      ${excelMoneyCell(row.projectedRevenue)}
      <td>${excelEscape(row.lender)}</td>
      <td>${excelEscape(row.leadSource)}</td>
      <td>${excelEscape(row.leadVendor || '')}</td>
      <td>${excelEscape(formatStatus(row.status))}</td>
      <td>${excelEscape(row.program || '')}</td>
      <td>${excelEscape(row.propertyAddress || '')}</td>
      <td>${excelEscape(row.milestoneLabel)}</td>
    </tr>
  `).join('');
  const totals = report.rows.reduce(
    (sum, row) => {
      sum.volume += row.loanAmount;
      sum.revenue += row.projectedRevenue;
      return sum;
    },
    { volume: 0, revenue: 0 }
  );

  const workbookHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    table { border-collapse: collapse; font-family: Calibri, Arial, sans-serif; font-size: 11pt; }
    th, td { border: 1px solid #cbd5e1; padding: 8px 10px; }
    .title { background: ${tone.title}; color: #ffffff; font-size: 18pt; font-weight: 800; text-align: left; }
    .subtitle { background: ${tone.subtitleBg}; color: ${tone.subtitleText}; font-weight: 700; text-align: left; }
    .summary { background: ${tone.summaryBg}; color: #0f172a; font-weight: 900; }
    .column { background: ${tone.columnBg}; color: ${tone.columnText}; font-weight: 800; text-align: center; }
    .name { color: #0f172a; font-weight: 800; min-width: 170px; }
    .date { color: #334155; font-weight: 700; min-width: 140px; }
    .mono { font-family: Consolas, monospace; font-weight: 800; }
    .money { mso-number-format:"$#,##0"; text-align: right; font-weight: 700; }
    .number { mso-number-format:"0"; text-align: center; font-weight: 800; }
    .row-white { background: #ffffff; }
    .row-muted { background: #f8fafc; }
  </style>
</head>
<body>
  <table>
    <tr><th class="title" colspan="16">Federal First Lending - ${excelEscape(report.milestoneLabel)} Client Report</th></tr>
    <tr><td class="subtitle" colspan="16">Exports every client submitted to ${excelEscape(report.milestoneLabel)} during the selected leaderboard date range.</td></tr>
    <tr><td class="summary" colspan="16">Range: ${excelEscape(formatDate(report.filters.startDate))} - ${excelEscape(formatDate(report.filters.endDate))} &nbsp; | &nbsp; Generated: ${excelEscape(generatedAt)} &nbsp; | &nbsp; Clients: ${report.rows.length} &nbsp; | &nbsp; Volume: ${excelEscape(formatCurrency(totals.volume))} &nbsp; | &nbsp; Revenue: ${excelEscape(formatCurrency(totals.revenue))}</td></tr>
    <tr>
      <th class="column">#</th>
      <th class="column">Submitted At</th>
      <th class="column">Loan Officer</th>
      <th class="column">Primary LO</th>
      <th class="column">Secondary LO</th>
      <th class="column">Borrower</th>
      <th class="column">Arive Number</th>
      <th class="column">Loan Amount</th>
      <th class="column">Projected Revenue</th>
      <th class="column">Lender</th>
      <th class="column">Lead Source</th>
      <th class="column">Lead Vendor</th>
      <th class="column">Status</th>
      <th class="column">Program</th>
      <th class="column">Property Address</th>
      <th class="column">Report Row Type</th>
    </tr>
    ${rows || `<tr><td colspan="16" class="summary">No ${excelEscape(report.milestoneLabel)} clients found for this date range.</td></tr>`}
  </table>
</body>
</html>`;

  downloadBlob(
    new Blob([workbookHtml], { type: 'application/vnd.ms-excel;charset=utf-8;' }),
    `${report.milestone === 'plusOne' ? 'plus-one' : 'submitted-to-processing'}-client-report-${start}-to-${end}.xls`
  );
}

function exportPreStpReport(report: LeaderboardFallOutReport) {
  const start = dateInputValue(report.filters.startDate);
  const end = dateInputValue(report.filters.endDate);
  const generatedAt = formatDateTime(report.generatedAt);
  const rows = [...report.rows].sort(
    (a, b) =>
      b.daysSincePlusOne - a.daysSincePlusOne ||
      new Date(a.plusOneSubmittedAt).getTime() - new Date(b.plusOneSubmittedAt).getTime()
  );
  const rowsByOfficer = new Map<string, LeaderboardFallOutReport['rows']>();
  for (const row of rows) {
    const officerRows = rowsByOfficer.get(row.loanOfficerName) || [];
    officerRows.push(row);
    rowsByOfficer.set(row.loanOfficerName, officerRows);
  }
  const sheetNames = new Set<string>();
  const worksheets = (rowsByOfficer.size > 0 ? [...rowsByOfficer.entries()] : [['No Fall Out Loans', []] as const])
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([loanOfficerName, officerRows]) => {
      const worksheetName = excelWorksheetName(loanOfficerName, 'Loan Officer', sheetNames);
      const bodyRows = officerRows.map((row, index) => `
        <Row ss:StyleID="${index % 2 === 0 ? 'RowWhite' : 'RowMuted'}">
          ${excelXmlNumberCell(index + 1, 'Rank')}
          ${excelXmlCell(row.ariveNumber, 'Name')}
          ${excelXmlCell(row.borrowerName, 'Name')}
          ${excelXmlCell(formatDateTime(row.plusOneSubmittedAt), 'Date')}
          ${excelXmlNumberCell(row.daysSincePlusOne, 'DangerNumber')}
          ${excelXmlNumberCell(row.loanAmount, 'Money')}
          ${excelXmlNumberCell(row.projectedRevenue, 'Money')}
          ${excelXmlCell(row.lender)}
          ${excelXmlCell(row.leadSource)}
          ${excelXmlCell(formatStatus(row.status))}
        </Row>
      `).join('');
      return `
        <Worksheet ss:Name="${excelEscape(worksheetName)}">
          <Table>
            <Column ss:Width="48" />
            <Column ss:Width="110" />
            <Column ss:Width="170" />
            <Column ss:Width="150" />
            <Column ss:Width="105" />
            <Column ss:Width="120" />
            <Column ss:Width="130" />
            <Column ss:Width="140" />
            <Column ss:Width="150" />
            <Column ss:Width="110" />
            <Row>${excelXmlCell('Federal First Lending - Pre-STP Report', 'Title')}</Row>
            <Row>${excelXmlCell(`${loanOfficerName} | Range: ${formatDate(report.filters.startDate)} - ${formatDate(report.filters.endDate)} | Generated: ${generatedAt} | Pre-STP Count: ${officerRows.length}`, 'Subtitle')}</Row>
            <Row>
              ${excelXmlCell('#', 'Column')}
              ${excelXmlCell('Arive Number', 'Column')}
              ${excelXmlCell('Borrower', 'Column')}
              ${excelXmlCell('+1 Submitted', 'Column')}
              ${excelXmlCell('Days Since +1', 'Column')}
              ${excelXmlCell('Loan Amount', 'Column')}
              ${excelXmlCell('Projected Revenue', 'Column')}
              ${excelXmlCell('Lender', 'Column')}
              ${excelXmlCell('Lead Source', 'Column')}
              ${excelXmlCell('+1 Status', 'Column')}
            </Row>
            ${bodyRows || `<Row>${excelXmlCell('No fall out loans found for this loan officer and date range.', 'Summary')}</Row>`}
          </Table>
        </Worksheet>
      `;
    })
    .join('');

  const workbookHtml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:x="urn:schemas-microsoft-com:office:excel"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:html="http://www.w3.org/TR/REC-html40">
  <Styles>
    <Style ss:ID="Default"><Font ss:FontName="Calibri" ss:Size="11" /><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#cbd5e1" /><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#cbd5e1" /><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#cbd5e1" /><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#cbd5e1" /></Borders></Style>
    <Style ss:ID="Title"><Font ss:FontName="Calibri" ss:Size="18" ss:Bold="1" ss:Color="#ffffff" /><Interior ss:Color="#7f1d1d" ss:Pattern="Solid" /></Style>
    <Style ss:ID="Subtitle"><Font ss:Bold="1" ss:Color="#7f1d1d" /><Interior ss:Color="#fee2e2" ss:Pattern="Solid" /></Style>
    <Style ss:ID="Summary"><Font ss:Bold="1" ss:Color="#9a3412" /><Interior ss:Color="#fff7ed" ss:Pattern="Solid" /></Style>
    <Style ss:ID="Column"><Font ss:Bold="1" ss:Color="#991b1b" /><Alignment ss:Horizontal="Center" /><Interior ss:Color="#fef2f2" ss:Pattern="Solid" /></Style>
    <Style ss:ID="Rank"><Font ss:Bold="1" /><Alignment ss:Horizontal="Center" /><Interior ss:Color="#f1f5f9" ss:Pattern="Solid" /><NumberFormat ss:Format="0" /></Style>
    <Style ss:ID="Name"><Font ss:Bold="1" ss:Color="#0f172a" /></Style>
    <Style ss:ID="Date"><Font ss:Bold="1" ss:Color="#334155" /></Style>
    <Style ss:ID="Money"><Font ss:Bold="1" /><Alignment ss:Horizontal="Right" /><NumberFormat ss:Format="$#,##0" /></Style>
    <Style ss:ID="Number"><Font ss:Bold="1" /><Alignment ss:Horizontal="Center" /><NumberFormat ss:Format="0" /></Style>
    <Style ss:ID="DangerNumber"><Font ss:Bold="1" ss:Color="#991b1b" /><Alignment ss:Horizontal="Center" /><Interior ss:Color="#fee2e2" ss:Pattern="Solid" /><NumberFormat ss:Format="0" /></Style>
    <Style ss:ID="RowWhite"><Interior ss:Color="#ffffff" ss:Pattern="Solid" /></Style>
    <Style ss:ID="RowMuted"><Interior ss:Color="#f8fafc" ss:Pattern="Solid" /></Style>
  </Styles>
  ${worksheets}
</Workbook>`;

  downloadBlob(
    new Blob([workbookHtml], { type: 'application/vnd.ms-excel;charset=utf-8;' }),
    `pre-stp-report-${start}-to-${end}.xls`
  );
}

function exportWaterfallReport(report: LeaderboardWaterfallReport, leaderboardReport: LeaderboardReport) {
  const start = dateInputValue(report.filters.startDate);
  const end = dateInputValue(report.filters.endDate);
  const generatedAt = formatDateTime(report.generatedAt);
  const summaries = new Map<string, {
    loanOfficerName: string;
    plusOneUnits: number;
    plusOneVolume: number;
    plusOneRevenue: number;
    stpUnits: number;
    stpVolume: number;
    stpRevenue: number;
    totalTurnDays: number;
  }>();

  for (const officer of leaderboardReport.rows) {
    if (officer.plusOne.units <= 0) continue;
    summaries.set(officer.loanOfficerName, {
      loanOfficerName: officer.loanOfficerName,
      plusOneUnits: officer.plusOne.units,
      plusOneVolume: officer.plusOne.volume,
      plusOneRevenue: officer.plusOne.revenue,
      stpUnits: 0,
      stpVolume: 0,
      stpRevenue: 0,
      totalTurnDays: 0,
    });
  }

  for (const row of report.rows) {
    const summary = summaries.get(row.loanOfficerName) || {
      loanOfficerName: row.loanOfficerName,
      plusOneUnits: 0,
      plusOneVolume: 0,
      plusOneRevenue: 0,
      stpUnits: 0,
      stpVolume: 0,
      stpRevenue: 0,
      totalTurnDays: 0,
    };
    summary.stpUnits += 1;
    summary.stpVolume += row.loanAmount;
    summary.stpRevenue += row.projectedRevenue;
    summary.totalTurnDays += row.daysToProcessing;
    summaries.set(row.loanOfficerName, summary);
  }

  const rows = [...summaries.values()].sort(
    (a, b) =>
      b.stpUnits - a.stpUnits ||
      b.stpVolume - a.stpVolume ||
      a.loanOfficerName.localeCompare(b.loanOfficerName)
  );
  const totals = rows.reduce(
    (sum, row) => {
      sum.plusOneUnits += row.plusOneUnits;
      sum.plusOneVolume += row.plusOneVolume;
      sum.plusOneRevenue += row.plusOneRevenue;
      sum.stpUnits += row.stpUnits;
      sum.stpVolume += row.stpVolume;
      sum.stpRevenue += row.stpRevenue;
      sum.totalTurnDays += row.totalTurnDays;
      return sum;
    },
    {
      plusOneUnits: 0,
      plusOneVolume: 0,
      plusOneRevenue: 0,
      stpUnits: 0,
      stpVolume: 0,
      stpRevenue: 0,
      totalTurnDays: 0,
    }
  );
  const bodyRows = rows.map((row, index) => {
    const origToStpPercentage = row.plusOneUnits > 0 ? row.stpUnits / row.plusOneUnits : null;
    const turnTime = row.stpUnits > 0 ? row.totalTurnDays / row.stpUnits : null;
    return `
    <tr class="${index % 2 === 0 ? 'row-white' : 'row-muted'}">
      <td class="name">${excelEscape(row.loanOfficerName)}</td>
      ${excelNumberCell(row.plusOneUnits)}
      ${excelMoneyCell(row.plusOneVolume)}
      ${excelMoneyCell(row.plusOneRevenue)}
      ${excelNumberCell(row.stpUnits)}
      ${excelMoneyCell(row.stpVolume)}
      ${excelMoneyCell(row.stpRevenue)}
      ${excelPercentCell(origToStpPercentage)}
      ${excelDecimalCell(turnTime)}
    </tr>
  `;
  }).join('');
  const totalOrigToStpPercentage = totals.plusOneUnits > 0 ? totals.stpUnits / totals.plusOneUnits : null;
  const totalTurnTime = totals.stpUnits > 0 ? totals.totalTurnDays / totals.stpUnits : null;

  const workbookHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    table { border-collapse: collapse; font-family: Calibri, Arial, sans-serif; font-size: 11pt; }
    th, td { border: 1px solid #cbd5e1; padding: 8px 10px; }
    .title { background: #065f46; color: #ffffff; font-size: 18pt; font-weight: 800; text-align: left; }
    .subtitle { background: #d1fae5; color: #065f46; font-weight: 700; text-align: left; }
    .column { background: #ecfdf5; color: #047857; font-weight: 800; text-align: center; }
    .rank { background: #f1f5f9; color: #0f172a; font-weight: 800; text-align: center; }
    .name { color: #0f172a; font-weight: 800; min-width: 160px; }
    .date { color: #334155; font-weight: 700; min-width: 140px; }
    .money { mso-number-format:"$#,##0"; text-align: right; font-weight: 700; }
    .number { mso-number-format:"0"; text-align: center; font-weight: 800; }
    .decimal { mso-number-format:"0.0"; text-align: center; font-weight: 800; }
    .percent { mso-number-format:"0.0%"; text-align: center; font-weight: 900; }
    .success { background: #d1fae5; color: #065f46; }
    .summary { background: #ecfdf5; color: #065f46; font-weight: 900; }
    .total { background: #dbeafe; color: #0f172a; font-weight: 900; }
    .row-white { background: #ffffff; }
    .row-muted { background: #f8fafc; }
  </style>
</head>
<body>
  <table>
    <tr><th class="title" colspan="9">Federal First Lending - Waterfall Report</th></tr>
    <tr><td class="subtitle" colspan="9">Loan officer summary of +1s that reached Submitted to Processing/QC, matched by Arive Number.</td></tr>
    <tr><td class="summary" colspan="9">Range: ${excelEscape(formatDate(report.filters.startDate))} - ${excelEscape(formatDate(report.filters.endDate))} &nbsp; | &nbsp; Generated: ${excelEscape(generatedAt)} &nbsp; | &nbsp; Waterfall Count: ${report.rows.length}</td></tr>
    <tr>
      <th class="column">Loan Officer</th>
      <th class="column">+1s Units</th>
      <th class="column">+1s Volume</th>
      <th class="column">+1s Revenue</th>
      <th class="column">STPs Units</th>
      <th class="column">STPs Volume</th>
      <th class="column">STPs Revenue</th>
      <th class="column">Orig to STP %</th>
      <th class="column">Orig to STP Turn Time</th>
    </tr>
    <tr class="total">
      <td class="name">Total</td>
      ${excelNumberCell(totals.plusOneUnits)}
      ${excelMoneyCell(totals.plusOneVolume)}
      ${excelMoneyCell(totals.plusOneRevenue)}
      ${excelNumberCell(totals.stpUnits)}
      ${excelMoneyCell(totals.stpVolume)}
      ${excelMoneyCell(totals.stpRevenue)}
      ${excelPercentCell(totalOrigToStpPercentage)}
      ${excelDecimalCell(totalTurnTime)}
    </tr>
    ${bodyRows || '<tr><td colspan="9" class="summary">No waterfall loans found for this date range.</td></tr>'}
  </table>
</body>
</html>`;

  downloadBlob(
    new Blob([workbookHtml], { type: 'application/vnd.ms-excel;charset=utf-8;' }),
    `waterfall-report-${start}-to-${end}.xls`
  );
}

function exportDeadDealReport(report: LeaderboardDeadDealReport) {
  const start = dateInputValue(report.filters.startDate);
  const end = dateInputValue(report.filters.endDate);
  const generatedAt = formatDateTime(report.generatedAt);
  const rows = report.rows.map((row, index) => `
    <tr class="${index % 2 === 0 ? 'row-white' : 'row-muted'}">
      <td class="date">${excelEscape(formatDate(row.actionDate))}</td>
      <td class="name">${excelEscape(row.loanOfficerName)}</td>
      <td>${excelEscape(row.borrowerName)}</td>
      <td class="mono">${excelEscape(row.ariveNumber)}</td>
      ${excelMoneyCell(row.loanAmount)}
      ${excelMoneyCell(row.projectedRevenue)}
      <td>${excelEscape(row.lender)}</td>
      <td>${excelEscape(row.leadSource)}</td>
      <td class="date">${excelEscape(formatDate(row.plusOneSubmittedAt))}</td>
      ${excelNumberCell(row.daysPendingBeforeAction)}
      <td>${excelEscape(formatStatus(row.disposition))}</td>
      <td>${excelEscape(row.note || '')}</td>
      <td>${excelEscape(row.actionedByName)}</td>
      <td>${excelEscape(row.currentStatus)}</td>
    </tr>
  `).join('');

  const workbookHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    table { border-collapse: collapse; font-family: Calibri, Arial, sans-serif; font-size: 11pt; }
    th, td { border: 1px solid #cbd5e1; padding: 8px 10px; }
    .title { background: #111827; color: #ffffff; font-size: 18pt; font-weight: 800; text-align: left; }
    .subtitle { background: #e5e7eb; color: #111827; font-weight: 700; text-align: left; }
    .column { background: #f3f4f6; color: #1f2937; font-weight: 800; text-align: center; }
    .summary { background: #e5e7eb; color: #111827; font-weight: 900; }
    .name { color: #0f172a; font-weight: 800; min-width: 160px; }
    .date { color: #334155; font-weight: 700; min-width: 130px; }
    .mono { font-family: Consolas, monospace; font-weight: 800; }
    .money { mso-number-format:"$#,##0"; text-align: right; font-weight: 700; }
    .number { mso-number-format:"0"; text-align: center; font-weight: 800; }
    .row-white { background: #ffffff; }
    .row-muted { background: #f8fafc; }
  </style>
</head>
<body>
  <table>
    <tr><th class="title" colspan="14">Federal First Lending - Dead Deal Report</th></tr>
    <tr><td class="subtitle" colspan="14">Dispositioned Pending STP loans by action date.</td></tr>
    <tr><td class="summary" colspan="14">Range: ${excelEscape(formatDate(report.filters.startDate))} - ${excelEscape(formatDate(report.filters.endDate))} &nbsp; | &nbsp; Generated: ${excelEscape(generatedAt)} &nbsp; | &nbsp; Dead Deals: ${report.rows.length}</td></tr>
    <tr>
      <th class="column">Action Date</th>
      <th class="column">Loan Officer</th>
      <th class="column">Borrower</th>
      <th class="column">Arive Loan Number</th>
      <th class="column">Loan Amount</th>
      <th class="column">Projected Revenue</th>
      <th class="column">Lender</th>
      <th class="column">Lead Source</th>
      <th class="column">Original +1 Date</th>
      <th class="column">Days Pending Before Action</th>
      <th class="column">Disposition</th>
      <th class="column">Note</th>
      <th class="column">Actioned By</th>
      <th class="column">Current Status</th>
    </tr>
    ${rows || '<tr><td colspan="14" class="summary">No dead deals found for this date range.</td></tr>'}
  </table>
</body>
</html>`;

  downloadBlob(
    new Blob([workbookHtml], { type: 'application/vnd.ms-excel;charset=utf-8;' }),
    `dead-deal-report-${start}-to-${end}.xls`
  );
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: PORTAL_TIME_ZONE,
  }).format(new Date(value));
}

function formatDateTime(value: string) {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: PORTAL_TIME_ZONE,
  }).format(new Date(value));
}

function formatStatus(value: string | null) {
  if (!value) return 'N/A';
  return value.replace(/_/g, ' ');
}

function initials(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join('') || 'LO'
  );
}

function compareText(a: string, b: string) {
  return a.localeCompare(b, undefined, { sensitivity: 'base' });
}

function sortMultiplier(direction: SortDirection) {
  return direction === 'asc' ? 1 : -1;
}

function sortValue(row: DisplayLeaderboardRow, key: SortKey) {
  if (key === 'loanOfficerName') return row.label;
  const [milestone, field] = key.split('.') as [
    'plusOne' | 'disclosures' | 'processing' | 'fundings',
    'volume' | 'units' | 'revenue',
  ];
  return row[milestone][field];
}

function detailSortValue(row: LeaderboardDetailRow, key: DetailSortKey) {
  if (key === 'loan') return `${row.borrowerName} ${row.loanNumber}`;
  if (key === 'milestone') return `${row.milestoneLabel} ${formatStatus(row.status)}`;
  if (key === 'amount') return row.amount ?? Number.NEGATIVE_INFINITY;
  if (key === 'revenue') return row.revenue ?? Number.NEGATIVE_INFINITY;
  if (key === 'details') return row.lender || row.leadSource || row.program || '';
  return new Date(row.occurredAt).getTime();
}

function emptyMetric() {
  return { volume: 0, units: 0, revenue: 0 };
}

function normalizeGroupKey(value: string) {
  return value.trim().toLowerCase();
}

function parseLeadSourceGroup(label: string) {
  const trimmed = label.trim() || 'Unspecified lead source';
  const lower = trimmed.toLowerCase();
  for (const group of LEAD_SOURCE_GROUP_LABELS) {
    const groupLower = group.toLowerCase();
    if (lower === groupLower) return { group, child: null };
    const separators = [' - ', ' – ', ' — ', ': ', ' / ', ' | '];
    for (const separator of separators) {
      const prefix = `${groupLower}${separator}`;
      if (lower.startsWith(prefix)) {
        const child = trimmed.slice(group.length + separator.length).trim();
        return { group, child: child || trimmed };
      }
    }
  }
  return { group: trimmed, child: null };
}

function isKnownLeadSourceGroup(label: string) {
  return LEAD_SOURCE_GROUP_LABELS.some(
    (group) => normalizeGroupKey(group) === normalizeGroupKey(label)
  );
}

function totalMetric(rows: Array<Pick<DisplayLeaderboardRow, 'plusOne' | 'disclosures' | 'processing' | 'fundings'>>, metric: 'plusOne' | 'disclosures' | 'processing' | 'fundings') {
  return rows.reduce(
    (total, row) => {
      total.volume += row[metric].volume;
      total.units += row[metric].units;
      total.revenue += row[metric].revenue;
      return total;
    },
    emptyMetric()
  );
}

function addDisplayMetric(target: LeaderboardMetric, source: LeaderboardMetric) {
  target.volume += source.volume;
  target.units += source.units;
  target.revenue += source.revenue;
}

function emptyDisplayLeadSourceGroup(id: string, label: string): DisplayLeaderboardRow {
  return {
    id,
    label,
    subLabel: 'Lead Source Group',
    source: 'leadSources',
    plusOne: emptyMetric(),
    disclosures: emptyMetric(),
    processing: emptyMetric(),
    fundings: emptyMetric(),
    depth: 0,
    isLeadSourceGroup: true,
    expandable: false,
    childCount: 0,
    childIds: [],
  };
}

function addLeadSourceDisplayMetrics(target: DisplayLeaderboardRow, source: DisplayLeaderboardRow) {
  addDisplayMetric(target.plusOne, source.plusOne);
  addDisplayMetric(target.disclosures, source.disclosures);
  addDisplayMetric(target.processing, source.processing);
  addDisplayMetric(target.fundings, source.fundings);
}

function buildLeadSourceDisplayRows(
  rows: DisplayLeaderboardRow[],
  expandedGroups: Set<string>,
  compareRows: (a: DisplayLeaderboardRow, b: DisplayLeaderboardRow) => number
): DisplayLeaderboardRow[] {
  const grouped = new Map<string, {
    parent: DisplayLeaderboardRow;
    children: DisplayLeaderboardRow[];
    directRow: DisplayLeaderboardRow | null;
  }>();

  for (const row of rows) {
    const parsed = parseLeadSourceGroup(row.label);
    const groupKey = normalizeGroupKey(parsed.group);
    const groupId = `lead-source-group:${groupKey}`;
    const existing =
      grouped.get(groupKey) ??
      {
        parent: emptyDisplayLeadSourceGroup(groupId, parsed.group),
        children: [],
        directRow: null,
      };
    addLeadSourceDisplayMetrics(existing.parent, row);

    if (parsed.child) {
      existing.children.push({
        ...row,
        label: parsed.child,
        subLabel: parsed.group,
        depth: 1,
        isLeadSourceGroup: false,
        expandable: false,
      });
    } else {
      const directRow = {
        ...row,
        depth: 0,
        isLeadSourceGroup: false,
        expandable: false,
      };
      if (isKnownLeadSourceGroup(parsed.group)) {
        existing.children.push({
          ...directRow,
          id: `${row.id}:category`,
          label: `${parsed.group} - Uncategorized`,
          subLabel: parsed.group,
          depth: 1,
        });
      } else {
        existing.directRow = directRow;
      }
    }
    grouped.set(groupKey, existing);
  }

  return Array.from(grouped.values()).flatMap((group) => {
    const hasChildren = group.children.length > 0;
    if (!hasChildren && group.directRow) return [group.directRow];
    group.parent.expandable = hasChildren;
    group.parent.childCount = group.children.length;
    group.parent.childIds = group.children.map((child) => child.id);
    const rowsForGroup: DisplayLeaderboardRow[] = [group.parent];
    if (expandedGroups.has(group.parent.id)) {
      rowsForGroup.push(...group.children.sort(compareRows));
    }
    return rowsForGroup;
  });
}

function renderTeamDots(colors: string[] | undefined) {
  const safe = (colors && colors.length > 0 ? colors : ['blue']).slice(0, 3);
  return (
    <span className="inline-flex shrink-0 items-center -space-x-0.5">
      {safe.map((color, index) => (
        <span
          key={`${color}-${index}`}
          className={cx(
            'inline-block h-2 w-2 rounded-full ring-1 ring-white',
            teamColorClasses(color).dot
          )}
        />
      ))}
    </span>
  );
}

function rankBadgeClassName(index: number) {
  const base = 'flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-xs font-extrabold ring-1 transition';
  if (index === 0) {
    return cx(
      base,
      'bg-gradient-to-br from-amber-200 via-yellow-100 to-amber-300 text-amber-950 shadow-sm shadow-amber-200/70 ring-amber-300 motion-safe:animate-pulse'
    );
  }
  if (index === 1) {
    return cx(
      base,
      'bg-gradient-to-br from-slate-200 via-white to-slate-300 text-slate-800 shadow-sm shadow-slate-200/70 ring-slate-300 motion-safe:animate-pulse'
    );
  }
  if (index === 2) {
    return cx(
      base,
      'bg-gradient-to-br from-orange-200 via-amber-50 to-orange-300 text-orange-950 shadow-sm shadow-orange-200/70 ring-orange-300 motion-safe:animate-pulse'
    );
  }
  return cx(base, 'bg-slate-100 text-slate-600 ring-slate-200');
}

function toOfficerDisplayRow(row: LeaderboardOfficerRow): DisplayLeaderboardRow {
  return {
    id: row.loanOfficerId,
    label: row.loanOfficerName,
    subLabel: row.loanOfficerEmail,
    source: 'loanOfficers',
    plusOne: row.plusOne,
    disclosures: row.disclosures,
    processing: row.processing,
    fundings: row.fundings,
  };
}

function toLenderDisplayRow(row: LeaderboardLenderRow): DisplayLeaderboardRow {
  return {
    id: row.lenderKey,
    label: row.lenderName,
    subLabel: 'Lender / Investor',
    source: 'lenders',
    plusOne: row.plusOne,
    disclosures: row.disclosures,
    processing: row.processing,
    fundings: row.fundings,
  };
}

function toLeadSourceDisplayRow(row: LeaderboardLeadSourceRow): DisplayLeaderboardRow {
  return {
    id: row.leadSourceKey,
    label: row.leadSourceName,
    subLabel: 'Lead Source',
    source: 'leadSources',
    plusOne: row.plusOne,
    disclosures: row.disclosures,
    processing: row.processing,
    fundings: row.fundings,
  };
}

function SortHeader({
  label,
  sortKey,
  activeKey,
  direction,
  align = 'center',
  onSort,
}: {
  label: string;
  sortKey: SortKey;
  activeKey: SortKey;
  direction: SortDirection;
  align?: 'left' | 'center' | 'right';
  onSort: (key: SortKey) => void;
}) {
  const active = sortKey === activeKey;

  return (
    <button
      type="button"
      onClick={() => onSort(sortKey)}
      className={cx(
        'inline-flex items-center gap-1 rounded-md px-1 py-0.5 font-bold transition hover:bg-slate-100 hover:text-slate-700',
        align === 'center' && 'mx-auto',
        align === 'right' && 'ml-auto',
        active ? 'text-slate-900' : 'text-slate-500'
      )}
      aria-label={`Sort by ${label}`}
    >
      {label}
      <ChevronDown
        className={cx(
          'h-3 w-3 transition',
          active ? 'opacity-100' : 'opacity-0',
          active && direction === 'asc' && 'rotate-180'
        )}
      />
    </button>
  );
}

function DetailSortHeader({
  label,
  sortKey,
  activeKey,
  direction,
  align = 'center',
  onSort,
}: {
  label: string;
  sortKey: DetailSortKey;
  activeKey: DetailSortKey;
  direction: SortDirection;
  align?: 'left' | 'center' | 'right';
  onSort: (key: DetailSortKey) => void;
}) {
  const active = sortKey === activeKey;

  return (
    <button
      type="button"
      onClick={() => onSort(sortKey)}
      className={cx(
        'inline-flex items-center gap-1 rounded-md px-1 py-0.5 font-bold transition hover:bg-slate-200/70 hover:text-slate-800',
        align === 'center' && 'mx-auto',
        align === 'right' && 'ml-auto',
        active ? 'text-slate-900' : 'text-slate-500'
      )}
      aria-label={`Sort details by ${label}`}
    >
      {label}
      <ChevronDown
        className={cx(
          'h-3 w-3 transition',
          active ? 'opacity-100' : 'opacity-0',
          active && direction === 'asc' && 'rotate-180'
        )}
      />
    </button>
  );
}

function ResizableHeaderCell({
  column,
  activeKey,
  direction,
  onSort,
  onStartResize,
  isResizing,
  rowSpan,
  groupStart = false,
}: {
  column: (typeof LEADERBOARD_COLUMNS)[number];
  activeKey: SortKey;
  direction: SortDirection;
  onSort: (key: SortKey) => void;
  onStartResize: (event: React.MouseEvent) => void;
  isResizing: boolean;
  rowSpan?: number;
  groupStart?: boolean;
}) {
  return (
    <th
      rowSpan={rowSpan}
      className={cx(
        'relative overflow-hidden px-4 py-3 align-bottom',
        column.align === 'center' ? 'text-center' : column.align === 'right' ? 'text-right' : 'text-left',
        groupStart && 'border-l border-slate-200'
      )}
    >
      <SortHeader
        label={column.label}
        sortKey={column.id}
        activeKey={activeKey}
        direction={direction}
        align={column.align}
        onSort={onSort}
      />
      <ResizeHandle
        label={column.label}
        onStartResize={onStartResize}
        isResizing={isResizing}
      />
    </th>
  );
}

function MilestoneGroupHeader({
  label,
  colSpan,
  tone,
}: {
  label: string;
  colSpan: number;
  tone: 'emerald' | 'blue' | 'purple' | 'amber';
}) {
  const tones = {
    emerald: {
      cell: 'border-emerald-100 bg-emerald-50/60',
      label: 'text-emerald-700',
      dot: 'bg-emerald-500',
    },
    blue: {
      cell: 'border-[#2DE2E6]/30 bg-[#2DE2E6]/15',
      label: 'text-cyan-700',
      dot: 'bg-[#2DE2E6]',
    },
    purple: {
      cell: 'border-purple-100 bg-purple-50/60',
      label: 'text-purple-700',
      dot: 'bg-purple-500',
    },
    amber: {
      cell: 'border-amber-100 bg-amber-50/60',
      label: 'text-amber-700',
      dot: 'bg-amber-500',
    },
  } satisfies Record<typeof tone, { cell: string; label: string; dot: string }>;
  const classes = tones[tone];

  return (
    <th colSpan={colSpan} className={cx('border-l px-3 py-2 text-center', classes.cell)}>
      <span className={cx('inline-flex items-center justify-center gap-2 text-[11px] font-extrabold uppercase tracking-[0.16em]', classes.label)}>
        <span className={cx('h-2 w-2 rounded-full shadow-sm ring-2 ring-white', classes.dot)} />
        {label}
      </span>
    </th>
  );
}

function LeaderboardViewSwitch({
  view,
  onChange,
}: {
  view: LeaderboardView;
  onChange: (view: LeaderboardView) => void;
}) {
  return (
    <div className="inline-flex rounded-full border border-slate-200 bg-white p-1 shadow-sm shadow-slate-200/60">
      <button
        type="button"
        onClick={() => onChange('loanOfficers')}
        className={cx(
          'rounded-full px-3 py-1.5 text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200',
          view === 'loanOfficers'
            ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-100'
            : 'text-slate-500 hover:bg-slate-50 hover:text-slate-800'
        )}
      >
        Loan Officers
      </button>
      <button
        type="button"
        onClick={() => onChange('lenders')}
        className={cx(
          'rounded-full px-3 py-1.5 text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200',
          view === 'lenders'
            ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-100'
            : 'text-slate-500 hover:bg-slate-50 hover:text-slate-800'
        )}
      >
        Lenders
      </button>
      <button
        type="button"
        onClick={() => onChange('leadSources')}
        className={cx(
          'rounded-full px-3 py-1.5 text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200',
          view === 'leadSources'
            ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-100'
            : 'text-slate-500 hover:bg-slate-50 hover:text-slate-800'
        )}
      >
        Lead Source
      </button>
    </div>
  );
}

function KpiCard({
  title,
  value,
  subtitle,
  tone,
  Icon,
}: {
  title: string;
  value: string;
  subtitle: string;
  tone: 'emerald' | 'blue' | 'purple' | 'amber';
  Icon: React.ComponentType<{ className?: string }>;
}) {
  const tones = {
    emerald: 'border-emerald-100 from-emerald-50/90 text-emerald-950',
    blue: 'border-[#2DE2E6]/30 from-[#2DE2E6]/15 text-slate-950',
    purple: 'border-purple-100 from-purple-50/90 text-purple-950',
    amber: 'border-amber-100 from-amber-50/90 text-amber-950',
  };
  const iconTones = {
    emerald: 'bg-emerald-100 text-emerald-700 ring-emerald-200',
    blue: 'bg-[#2DE2E6]/20 text-cyan-700 ring-[#2DE2E6]/40',
    purple: 'bg-purple-100 text-purple-700 ring-purple-200',
    amber: 'bg-amber-100 text-amber-700 ring-amber-200',
  };

  return (
    <div className={cx('rounded-2xl border bg-gradient-to-br via-white to-white p-4 shadow-sm shadow-slate-200/50', tones[tone])}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.14em] opacity-75">{title}</p>
          <p className="mt-2 text-2xl font-bold tracking-tight">{value}</p>
          <p className="mt-1 text-xs font-medium opacity-70">{subtitle}</p>
        </div>
        <div className={cx('flex h-9 w-9 items-center justify-center rounded-xl ring-1', iconTones[tone])}>
          <Icon className="h-4 w-4" />
        </div>
      </div>
    </div>
  );
}

function MetricCells({ row, metric, summaryOnly }: {
  row: DisplayLeaderboardRow;
  metric: LeaderboardMilestoneKey;
  summaryOnly?: boolean;
}) {
  const groupStartClass = 'border-l border-slate-200';
  const numberClass = 'overflow-hidden whitespace-nowrap px-4 py-4 text-center tabular-nums';
  return (
    <>
      <td className={cx(numberClass, groupStartClass, 'font-bold text-slate-900')}>
        {formatCurrency(row[metric].volume)}
      </td>
      <td className={cx(numberClass, 'text-slate-600')}>
        {formatNumber(row[metric].units)}
      </td>
      {!summaryOnly && metric !== 'disclosures' && (
        <td className={cx(numberClass, 'text-slate-600')}>
          {formatCurrency(row[metric].revenue)}
        </td>
      )}
    </>
  );
}

function TeamFilterChips({
  teams,
  selectedTeamIds,
  onSelectTeam,
}: {
  teams: LeaderboardReport['teams'];
  selectedTeamIds: Set<string>;
  onSelectTeam: (teamId: string | null) => void;
}) {
  if (teams.length === 0) return null;
  const hasSelectedTeams = selectedTeamIds.size > 0;

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto whitespace-nowrap pr-2 [scrollbar-width:thin]">
      <div className="mr-1 flex shrink-0 items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">
        <Users2 className="h-3.5 w-3.5" />
        Teams
      </div>
      <button
        type="button"
        onClick={() => onSelectTeam(null)}
        className={cx(
          'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors',
          !hasSelectedTeams
            ? 'border-slate-300 bg-slate-100 text-slate-800 ring-1 ring-slate-300'
            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
        )}
      >
        All
      </button>
      {teams.map((team) => {
        const accent = team.colors?.[0] ?? team.color;
        const classes = teamColorClasses(accent);
        const isActive = selectedTeamIds.has(team.id);
        return (
          <button
            key={team.id}
            type="button"
            onClick={() => onSelectTeam(team.id)}
            className={cx(
              'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors',
              isActive ? classes.chipActive : classes.chipInactive,
              isActive && `ring-1 ${classes.ring}`
            )}
            title={
              isActive
                ? `Showing ${team.name} members - click to remove team`
                : `Add ${team.name} members`
            }
          >
            {renderTeamDots(team.colors ?? [accent])}
            <span className="max-w-[150px] truncate">{team.name}</span>
            <span className="text-[10px] font-semibold tabular-nums opacity-70">
              {team.memberCount}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function LeaderboardPage({ initialReport }: Props) {
  const router = useRouter();
  const summaryOnly = Boolean(initialReport.summaryOnly);
  const columns = summaryOnly ? SUMMARY_COLUMNS : LEADERBOARD_COLUMNS;
  const initialDate = (value: string) => summaryOnly
    ? new Date(value).toLocaleDateString('sv-SE', { timeZone: PORTAL_TIME_ZONE })
    : dateInputValue(value);
  const [report, setReport] = useState(initialReport);
  const [preset, setPreset] = useState<LeaderboardRangePreset>(initialReport.filters.preset);
  const [startDate, setStartDate] = useState(() => initialDate(initialReport.filters.startDate));
  const [endDate, setEndDate] = useState(() => initialDate(initialReport.filters.endDate));
  const [view, setView] = useState<LeaderboardView>('loanOfficers');
  const [expandedLeadSourceGroups, setExpandedLeadSourceGroups] = useState<Set<string>>(() => new Set());
  const [selectedTeamIds, setSelectedTeamIds] = useState<string[]>([]);
  const [selectedRowId, setSelectedRowId] = useState<string | null>(null);
  const [editingRow, setEditingRow] = useState<LeaderboardDetailRow | null>(null);
  const [actioningRow, setActioningRow] = useState<LeaderboardDetailRow | null>(null);
  const [isReportsOpen, setIsReportsOpen] = useState(false);
  const [sort, setSort] = useState<{ key: SortKey; direction: SortDirection }>({
    key: 'processing.volume',
    direction: 'desc',
  });
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const {
    widths: columnWidths,
    resizingCol,
    startResize,
    reset: resetColumnWidths,
  } = useColumnWidths<LeaderboardColumnId>(
    columns,
    summaryOnly ? LEADERBOARD_COLUMN_WIDTHS_KEY + ':summary' : LEADERBOARD_COLUMN_WIDTHS_KEY
  );

  const selectedTeamIdSet = useMemo(() => new Set(selectedTeamIds), [selectedTeamIds]);

  const selectedTeams = useMemo(
    () => report.teams.filter((team) => selectedTeamIdSet.has(team.id)),
    [report.teams, selectedTeamIdSet]
  );

  const selectedTeamMemberIds = useMemo(() => {
    if (selectedTeams.length === 0) return null;
    const memberIds = new Set<string>();
    for (const team of selectedTeams) {
      for (const memberId of team.memberIds) {
        memberIds.add(memberId);
      }
    }
    return memberIds;
  }, [selectedTeams]);

  const filteredRows = useMemo(() => {
    if (!selectedTeamMemberIds) return report.rows;
    return report.rows.filter((row) => selectedTeamMemberIds.has(row.loanOfficerId));
  }, [report.rows, selectedTeamMemberIds]);

  const activeRows = useMemo<DisplayLeaderboardRow[]>(() => {
    if (view === 'lenders') return report.lenderRows.map(toLenderDisplayRow);
    if (view === 'leadSources') return report.leadSourceRows.map(toLeadSourceDisplayRow);
    return filteredRows.map(toOfficerDisplayRow);
  }, [filteredRows, report.leadSourceRows, report.lenderRows, view]);

  const activeDetailRows = useMemo(() => {
    if (view === 'lenders' || view === 'leadSources') return report.detailRows;
    if (!selectedTeamMemberIds) return report.detailRows;
    return report.detailRows.filter((row) => selectedTeamMemberIds.has(row.creditedLoanOfficerId));
  }, [report.detailRows, selectedTeamMemberIds, view]);

  const visibleTotals = useMemo(() => ({
    plusOne: totalMetric(activeRows, 'plusOne'),
    disclosures: totalMetric(activeRows, 'disclosures'),
    processing: totalMetric(activeRows, 'processing'),
    fundings: totalMetric(activeRows, 'fundings'),
  }), [activeRows]);

  const sortedRows = useMemo(() => {
    const multiplier = sortMultiplier(sort.direction);
    const compareRows = (a: DisplayLeaderboardRow, b: DisplayLeaderboardRow) => {
      const aValue = sortValue(a, sort.key);
      const bValue = sortValue(b, sort.key);
      const primary =
        typeof aValue === 'string' && typeof bValue === 'string'
          ? compareText(aValue, bValue)
          : Number(aValue) - Number(bValue);
      if (primary !== 0) return primary * multiplier;
      return compareText(a.label, b.label);
    };
    const sortedBaseRows = [...activeRows].sort(compareRows);
    if (view === 'leadSources') {
      return buildLeadSourceDisplayRows(sortedBaseRows, expandedLeadSourceGroups, compareRows);
    }
    return sortedBaseRows;
  }, [activeRows, expandedLeadSourceGroups, sort.direction, sort.key, view]);

  const selectedRow = selectedRowId
    ? sortedRows.find((row) => row.id === selectedRowId) || null
    : null;

  const selectedDetails = useMemo(() => {
    if (!selectedRowId) return [];
    if (view === 'lenders') {
      return activeDetailRows.filter((row) => row.lenderKey === selectedRowId);
    }
    if (view === 'leadSources') {
      if (selectedRow?.isLeadSourceGroup && selectedRow.childIds?.length) {
        const childIds = new Set(selectedRow.childIds);
        return activeDetailRows.filter((row) => childIds.has(row.leadSourceKey));
      }
      return activeDetailRows.filter((row) => row.leadSourceKey === selectedRowId);
    }
    return activeDetailRows.filter((row) => row.creditedLoanOfficerId === selectedRowId);
  }, [activeDetailRows, selectedRow, selectedRowId, view]);

  function canOpenDetails(row: DisplayLeaderboardRow) {
    if (summaryOnly || row.isLeadSourceGroup) return false;
    return report.canViewAllDetails || (row.source === 'loanOfficers' && row.id === report.currentUserId);
  }

  const tableWidth = useMemo(
    () => columns.reduce((sum, column) => sum + columnWidths[column.id], 0),
    [columns, columnWidths]
  );

  function updateSort(key: SortKey) {
    setSort((current) => ({
      key,
      direction: current.key === key && current.direction === 'desc' ? 'asc' : 'desc',
    }));
  }

  function loadReport(
    nextFilters?: Partial<LeaderboardReportFilters>,
    options?: { preserveSelection?: boolean }
  ) {
    const filters: LeaderboardReportFilters = {
      preset,
      startDate,
      endDate,
      ...nextFilters,
    };

    startTransition(async () => {
      setError(null);
      try {
        // Media can change the range with a page GET, never a server action POST.
        if (summaryOnly) {
          const href = leaderboardRangeHref(filters);
          if (!href) setError('Choose a valid date range with the start on or before the end.');
          else if (href === window.location.pathname + window.location.search) router.refresh();
          else router.replace(href, { scroll: false });
          return;
        }
        const nextReport = await getLeaderboardReport(filters);
        setReport(nextReport);
        setPreset(nextReport.filters.preset);
        setStartDate(dateInputValue(nextReport.filters.startDate));
        setEndDate(dateInputValue(nextReport.filters.endDate));
        if (!options?.preserveSelection) {
          setSelectedRowId(null);
        }
      } catch (err) {
        console.error(err);
        setError('Unable to load Leaderboard metrics. Please try again.');
      }
    });
  }

  function handlePresetChange(nextPreset: LeaderboardRangePreset) {
    setPreset(nextPreset);
    if (nextPreset !== 'custom') {
      loadReport({ preset: nextPreset });
    }
  }

  function handleTeamSelect(teamId: string | null) {
    setSelectedTeamIds((current) => {
      if (!teamId) return [];
      return current.includes(teamId)
        ? current.filter((id) => id !== teamId)
        : [...current, teamId];
    });
    setSelectedRowId(null);
  }

  function handleViewChange(nextView: LeaderboardView) {
    setView(nextView);
    setSelectedRowId(null);
    setEditingRow(null);
    setActioningRow(null);
  }

  async function handleApplyEdit(input: LeaderboardEditInput) {
    const result = await updateLeaderboardLoanDetails(input);
    if (result.success) {
      setEditingRow(null);
      loadReport(undefined, { preserveSelection: true });
    }
    return result;
  }

  async function handlePendingStpAction(input: PendingStpActionInput) {
    const result = await actionPendingStpLoan(input);
    if (result.success) {
      setActioningRow(null);
      loadReport(undefined, { preserveSelection: true });
    }
    return result;
  }

  const teamFilterLabel =
    selectedTeams.length === 0
      ? report.canViewAllDetails
        ? 'Click a loan officer to view credited loans.'
        : 'Click your highlighted row to view your credited loans.'
      : selectedTeams.length === 1
        ? `${selectedTeams[0].name} members only.`
        : `${selectedTeams.length} teams selected.`;

  return (
    <div className="w-full space-y-6">
      <div className="app-page-header flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
        <div>
          <div className="inline-flex items-center gap-2 rounded-full border border-amber-100 bg-amber-50 px-3 py-1 text-xs font-bold uppercase tracking-[0.14em] text-amber-700">
            <Trophy className="h-3.5 w-3.5" />
            Leaderboard
          </div>
          <h1 className="app-page-title mt-3">Leaderboard</h1>
          <p className="app-page-subtitle max-w-3xl">
            Rank loan officer production by +1s, pending STP pipeline, processing submissions, and fundings. Secondary LOs receive credit when assigned.
          </p>
        </div>
        <div className="rounded-2xl border border-border bg-card p-3 shadow-sm">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
            <div className="flex flex-wrap gap-2">
              {PRESETS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => handlePresetChange(option.value)}
                  className={cx(
                    'rounded-full px-3 py-1.5 text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30',
                    preset === option.value
                      ? 'bg-blue-100 text-blue-700 ring-1 ring-blue-200'
                      : 'text-muted-foreground hover:bg-secondary'
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
            {preset === 'custom' && (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="date"
                  value={startDate}
                  onChange={(event) => setStartDate(event.target.value)}
                  className="h-9 rounded-lg border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
                <span className="text-xs font-semibold text-muted-foreground">to</span>
                <input
                  type="date"
                  value={endDate}
                  onChange={(event) => setEndDate(event.target.value)}
                  className="h-9 rounded-lg border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
              </div>
            )}
            <button
              type="button"
              onClick={() => loadReport()}
              disabled={isPending}
              className="app-btn-primary"
            >
              {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              Apply
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
          {error}
        </div>
      )}

      <div className="relative space-y-4">
        {isPending && (
          <div
            className="absolute inset-0 z-40 flex items-start justify-center rounded-[28px] bg-white/70 pt-8 backdrop-blur-[2px]"
          >
            <PortalLoadingState variant="navigation" label="Updating leaderboard" />
          </div>
        )}

        <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            title="+1 Volume"
            value={formatCurrency(visibleTotals.plusOne.volume)}
            subtitle={summaryOnly ? `${formatNumber(visibleTotals.plusOne.units)} units` : `${formatNumber(visibleTotals.plusOne.units)} units / ${formatCurrency(visibleTotals.plusOne.revenue)} revenue`}
            Icon={Home}
            tone="emerald"
          />
          <KpiCard
            title="Pending STP Volume"
            value={formatCurrency(visibleTotals.disclosures.volume)}
            subtitle={`${formatNumber(visibleTotals.disclosures.units)} not yet submitted to STP`}
            Icon={ClipboardCheck}
            tone="blue"
          />
          <KpiCard
            title="Processing/QC Volume"
            value={formatCurrency(visibleTotals.processing.volume)}
            subtitle={summaryOnly ? `${formatNumber(visibleTotals.processing.units)} units` : `${formatNumber(visibleTotals.processing.units)} units / ${formatCurrency(visibleTotals.processing.revenue)} revenue`}
            Icon={FileText}
            tone="purple"
          />
          <KpiCard
            title="Funding Volume"
            value={formatCurrency(visibleTotals.fundings.volume)}
            subtitle={summaryOnly ? `${formatNumber(visibleTotals.fundings.units)} units` : `${formatNumber(visibleTotals.fundings.units)} units / ${formatCurrency(visibleTotals.fundings.revenue)} revenue`}
            Icon={CircleDollarSign}
            tone="amber"
          />
        </section>

        <div className="flex flex-wrap items-center justify-start gap-2">
          <LeaderboardViewSwitch view={view} onChange={handleViewChange} />
          {report.canExportReports && (
            <button
              type="button"
              onClick={() => setIsReportsOpen(true)}
              className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3.5 py-2 text-xs font-extrabold text-slate-700 shadow-sm shadow-slate-200/60 transition hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200"
            >
              <FileSpreadsheet className="h-4 w-4 text-blue-600" />
              Reports
            </button>
          )}
        </div>

        <section className="overflow-hidden rounded-[28px] border border-slate-200 bg-white shadow-sm shadow-slate-200/70">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div>
            <h2 className="flex items-center gap-2 text-xl font-bold tracking-tight text-slate-950">
              <Medal className="h-5 w-5 text-amber-600" />
              Production leaderboard
            </h2>
            <p className="mt-1 text-sm font-medium text-slate-500">
              {formatDate(report.filters.startDate)} - {formatDate(report.filters.endDate)}. {
                summaryOnly
                  ? 'Select a column to sort by volume or units.'
                  : view === 'lenders'
                  ? report.canViewAllDetails
                    ? 'Click a lender to view submitted loans.'
                    : 'Loan details are only available from your highlighted loan officer row.'
                  : view === 'leadSources'
                    ? report.canViewAllDetails
                      ? 'Click a lead source to view submitted loans.'
                      : 'Loan details are only available from your highlighted loan officer row.'
                  : teamFilterLabel
              }
            </p>
          </div>
          {view === 'loanOfficers' && (
            <TeamFilterChips
              teams={report.teams}
              selectedTeamIds={selectedTeamIdSet}
              onSelectTeam={handleTeamSelect}
            />
          )}
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={resetColumnWidths}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500 transition-colors hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700"
              title="Reset leaderboard column widths"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset columns
            </button>
          </div>
        </div>

        <div className={summaryOnly ? 'overflow-x-auto' : 'overflow-x-hidden'}>
          <table className={cx('w-full text-sm', summaryOnly && 'min-w-[1120px]')} style={{ tableLayout: 'fixed' }}>
            <colgroup>
              {columns.map((column) => (
                <col
                  key={column.id}
                  style={{ width: `${(columnWidths[column.id] / tableWidth) * 100}%` }}
                />
              ))}
            </colgroup>
            <thead className="sticky top-0 z-[1] bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500">
              <tr className="border-b border-slate-100">
                <ResizableHeaderCell
                  column={{
                    ...LEADERBOARD_COLUMNS[0],
                    label: view === 'lenders'
                      ? 'Lender'
                      : view === 'leadSources'
                        ? 'Lead Source'
                        : 'Loan Officer',
                  }}
                  activeKey={sort.key}
                  direction={sort.direction}
                  onSort={updateSort}
                  onStartResize={startResize('loanOfficerName', LEADERBOARD_COLUMNS[0].minWidth)}
                  isResizing={resizingCol === 'loanOfficerName'}
                  rowSpan={2}
                />
                <MilestoneGroupHeader label="+1s" colSpan={summaryOnly ? 2 : 3} tone="emerald" />
                <MilestoneGroupHeader label="Pending STP" colSpan={2} tone="blue" />
                <MilestoneGroupHeader label={summaryOnly ? 'Processing/QC' : 'Submitted to Processing/QC'} colSpan={summaryOnly ? 2 : 3} tone="purple" />
                <MilestoneGroupHeader label="Fundings" colSpan={summaryOnly ? 2 : 3} tone="amber" />
              </tr>
              <tr className="border-b border-slate-200">
                {columns.slice(1).map((column) => (
                  <ResizableHeaderCell
                    key={column.id}
                    column={column}
                    activeKey={sort.key}
                    direction={sort.direction}
                    onSort={updateSort}
                    onStartResize={startResize(column.id, column.minWidth)}
                    isResizing={resizingCol === column.id}
                    groupStart={
                      column.id === 'plusOne.volume' ||
                      column.id === 'disclosures.volume' ||
                      column.id === 'processing.volume' ||
                      column.id === 'fundings.volume'
                    }
                  />
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sortedRows.map((row, index) => {
                const isStriped = index % 2 === 1;
                const rowSurface = isStriped ? 'bg-slate-50/55' : 'bg-white';
                const stickySurface = isStriped ? 'bg-slate-50' : 'bg-white';
                const isCurrentUserRow = row.source === 'loanOfficers' && row.id === report.currentUserId;
                const rowCanOpen = canOpenDetails(row);
                const rowCanExpand = view === 'leadSources' && Boolean(row.expandable);
                const displayRank = row.depth
                  ? null
                  : sortedRows.slice(0, index + 1).filter((candidate) => !candidate.depth).length;
                const rowIdentity = (
                  <>
                    <span className="relative inline-flex shrink-0 items-center">
                      {displayRank ? (
                        <span className={rankBadgeClassName(displayRank - 1)}>
                          {displayRank}
                        </span>
                      ) : (
                        <span className="h-9 w-9 shrink-0" aria-hidden="true" />
                      )}
                      {isCurrentUserRow && (
                        <span
                          className="absolute -right-1.5 -top-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full border-2 border-white bg-blue-600 text-white shadow-sm"
                          title="Your leaderboard row"
                          aria-label="Your leaderboard row"
                        >
                          <UserCircle className="h-3.5 w-3.5" />
                        </span>
                      )}
                    </span>
                    <span className={cx('min-w-0', row.depth ? 'pl-4' : '')}>
                      <span className="flex min-w-0 items-center gap-2">
                        <span className={cx('truncate font-bold text-slate-950', row.depth ? 'font-semibold text-slate-700' : '')}>{row.label}</span>
                        {rowCanExpand && (
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              setExpandedLeadSourceGroups((current) => {
                                const next = new Set(current);
                                if (next.has(row.id)) next.delete(row.id);
                                else next.add(row.id);
                                return next;
                              });
                            }}
                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-blue-200 bg-blue-50 text-blue-700 transition hover:bg-blue-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200"
                            aria-label={`${expandedLeadSourceGroups.has(row.id) ? 'Collapse' : 'Expand'} ${row.label}`}
                            title={`${expandedLeadSourceGroups.has(row.id) ? 'Collapse' : 'Expand'} ${row.label}`}
                          >
                            <ChevronDown className={cx('h-3.5 w-3.5 transition-transform', expandedLeadSourceGroups.has(row.id) && 'rotate-180')} />
                          </button>
                        )}
                        {isCurrentUserRow && (
                          <span className="shrink-0 rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide text-blue-700 ring-1 ring-blue-100">
                            You
                          </span>
                        )}
                      </span>
                      <span className="block truncate text-xs font-medium text-slate-500">
                        {row.subLabel}
                        {row.isLeadSourceGroup && row.childCount
                          ? ` • ${row.childCount} lead source${row.childCount === 1 ? '' : 's'}`
                          : ''}
                      </span>
                    </span>
                  </>
                );
                return (
                <tr
                  key={`${row.source}:${row.id}`}
                  className={cx(rowSurface, 'transition-colors', rowCanOpen && 'hover:bg-blue-50/40')}
                >
                  <td className={cx('sticky left-0 z-[1] overflow-hidden px-4 py-4 shadow-[1px_0_0_#e2e8f0]', stickySurface)}>
                    {rowCanOpen ? (
                      <button
                        type="button"
                        onClick={() => setSelectedRowId(row.id)}
                        className="flex w-full min-w-0 items-center gap-3 rounded-xl text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200"
                      >
                        {rowIdentity}
                      </button>
                    ) : (
                      <div
                        className={cx(
                          'flex w-full min-w-0 items-center gap-3 rounded-xl text-left',
                          summaryOnly || rowCanExpand ? 'cursor-default' : 'cursor-not-allowed opacity-80'
                        )}
                        title={summaryOnly || rowCanExpand ? undefined : 'Loan officers can only open their own leaderboard details.'}
                      >
                        {rowIdentity}
                      </div>
                    )}
                  </td>
                  <MetricCells row={row} metric="plusOne" summaryOnly={summaryOnly} />
                  <MetricCells row={row} metric="disclosures" />
                  <MetricCells row={row} metric="processing" summaryOnly={summaryOnly} />
                  <MetricCells row={row} metric="fundings" summaryOnly={summaryOnly} />
                </tr>
                );
              })}
              {sortedRows.length === 0 && (
                <tr>
                  <td colSpan={columns.length} className="px-5 py-12 text-center text-sm text-slate-500">
                    {view === 'lenders'
                      ? 'No lenders are available for this leaderboard.'
                      : view === 'leadSources'
                        ? 'No lead sources are available for this leaderboard.'
                      : selectedTeams.length > 0
                        ? 'No loan officers are assigned to the selected teams.'
                        : 'No loan officers are available for this leaderboard.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        </section>
      </div>

      {isReportsOpen && (
        <LeaderboardReportsModal
          report={report}
          loanOfficerIds={selectedTeamMemberIds ? Array.from(selectedTeamMemberIds) : null}
          onClose={() => setIsReportsOpen(false)}
        />
      )}
      {selectedRow && (
        <OfficerDetailsModal
          entity={selectedRow}
          rows={selectedDetails}
          rangeLabel={`${formatDate(report.filters.startDate)} - ${formatDate(report.filters.endDate)}`}
          canEdit={report.canEdit}
          onEditRow={setEditingRow}
          onActionRow={setActioningRow}
          onClose={() => setSelectedRowId(null)}
        />
      )}
      {editingRow && (
        <LeaderboardEditModal
          row={editingRow}
          loanOfficerOptions={report.loanOfficerOptions}
          leadVendorOptions={report.leadVendorOptions}
          onApply={handleApplyEdit}
          onClose={() => setEditingRow(null)}
        />
      )}
      {actioningRow && (
        <PendingStpActionModal
          row={actioningRow}
          onSubmit={handlePendingStpAction}
          onClose={() => setActioningRow(null)}
        />
      )}
    </div>
  );
}

function LeaderboardReportsModal({
  report,
  loanOfficerIds,
  onClose,
}: {
  report: LeaderboardReport;
  loanOfficerIds: string[] | null;
  onClose: () => void;
}) {
  const [isExportingPlusOneClients, startPlusOneClientExport] = useTransition();
  const [isExportingProcessingClients, startProcessingClientExport] = useTransition();
  const [isExportingFallOut, startFallOutExport] = useTransition();
  const [isExportingWaterfall, startWaterfallExport] = useTransition();
  const [isExportingDeadDeals, startDeadDealExport] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function handleLoanOfficerExport() {
    const filteredReport = loanOfficerIds
      ? {
          ...report,
          rows: report.rows.filter((row) => loanOfficerIds.includes(row.loanOfficerId)),
        }
      : report;
    exportLoanOfficerLeaderboard(filteredReport);
    onClose();
  }

  function handleClientMilestoneExport(milestone: 'plusOne' | 'processing') {
    setError(null);
    const startExport = milestone === 'plusOne' ? startPlusOneClientExport : startProcessingClientExport;
    startExport(async () => {
      try {
        const clientReport = await getLeaderboardClientMilestoneReport(milestone, {
          preset: report.filters.preset,
          startDate: dateInputValue(report.filters.startDate),
          endDate: dateInputValue(report.filters.endDate),
          loanOfficerIds: loanOfficerIds || undefined,
        });
        exportClientMilestoneReport(clientReport);
        onClose();
      } catch (err) {
        console.error(err);
        setError(
          milestone === 'plusOne'
            ? 'Unable to export the +1 Client Report. Please try again.'
            : 'Unable to export the Submitted to Processing Client Report. Please try again.'
        );
      }
    });
  }

  function handlePreStpExport() {
    setError(null);
    startFallOutExport(async () => {
      try {
        const fallOutReport = await getLeaderboardFallOutReport({
          preset: report.filters.preset,
          startDate: dateInputValue(report.filters.startDate),
          endDate: dateInputValue(report.filters.endDate),
          loanOfficerIds: loanOfficerIds || undefined,
        });
        exportPreStpReport(fallOutReport);
        onClose();
      } catch (err) {
        console.error(err);
        setError('Unable to export the Pre-STP Report. Please try again.');
      }
    });
  }

  function handleWaterfallExport() {
    setError(null);
    startWaterfallExport(async () => {
      try {
        const waterfallReport = await getLeaderboardWaterfallReport({
          preset: report.filters.preset,
          startDate: dateInputValue(report.filters.startDate),
          endDate: dateInputValue(report.filters.endDate),
          loanOfficerIds: loanOfficerIds || undefined,
        });
        const filteredReport = loanOfficerIds
          ? {
              ...report,
              rows: report.rows.filter((row) => loanOfficerIds.includes(row.loanOfficerId)),
            }
          : report;
        exportWaterfallReport(waterfallReport, filteredReport);
        onClose();
      } catch (err) {
        console.error(err);
        setError('Unable to export the Waterfall Report. Please try again.');
      }
    });
  }

  function handleDeadDealExport() {
    setError(null);
    startDeadDealExport(async () => {
      try {
        const deadDealReport = await getLeaderboardDeadDealReport({
          preset: report.filters.preset,
          startDate: dateInputValue(report.filters.startDate),
          endDate: dateInputValue(report.filters.endDate),
          loanOfficerIds: loanOfficerIds || undefined,
        });
        exportDeadDealReport(deadDealReport);
        onClose();
      } catch (err) {
        console.error(err);
        setError('Unable to export the Dead Deal Report. Please try again.');
      }
    });
  }

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/45 p-4"
      onClick={onClose}
      data-live-refresh-pause="true"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Leaderboard reports"
        className="w-full max-w-xl overflow-hidden rounded-[28px] border border-slate-200/70 bg-white shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-5 border-b border-slate-200/70 px-6 py-5">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.18em] text-blue-600">Leaderboard reports</p>
            <h2 className="mt-1 text-2xl font-extrabold tracking-tight text-slate-950">
              Export Reports
            </h2>
            <p className="mt-1 text-sm font-medium text-slate-500">
              Choose which leaderboard report to pull for the selected date range.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-400 transition hover:bg-slate-50 hover:text-slate-600 hover:shadow-sm"
            aria-label="Close reports"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-3 bg-slate-50 px-6 py-5">
          {error && (
            <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">
              {error}
            </div>
          )}
          <button
            type="button"
            onClick={handleLoanOfficerExport}
            className="group flex w-full items-start gap-4 rounded-2xl border border-blue-100 bg-white p-4 text-left shadow-sm shadow-slate-200/60 transition hover:border-blue-200 hover:bg-blue-50/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200"
          >
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-blue-100 text-blue-700 ring-1 ring-blue-200 transition group-hover:bg-blue-600 group-hover:text-white">
              <FileSpreadsheet className="h-5 w-5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-extrabold text-slate-950">
                Loan Officer Leaderboard Export
              </span>
              <span className="mt-1 block text-sm font-medium text-slate-500">
                Downloads the full Production Leaderboard for loan officers with colored grouped headers, totals, and Excel formatting.
              </span>
              <span className="mt-2 inline-flex items-center gap-1.5 text-xs font-bold text-blue-700">
                <Download className="h-3.5 w-3.5" />
                Export Excel sheet
              </span>
            </span>
          </button>
          <button
            type="button"
            onClick={() => handleClientMilestoneExport('plusOne')}
            disabled={isExportingPlusOneClients}
            className="group flex w-full items-start gap-4 rounded-2xl border border-emerald-100 bg-white p-4 text-left shadow-sm shadow-slate-200/60 transition hover:border-emerald-200 hover:bg-emerald-50/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-200 disabled:cursor-not-allowed disabled:opacity-70"
          >
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700 ring-1 ring-emerald-200 transition group-hover:bg-emerald-600 group-hover:text-white">
              {isExportingPlusOneClients ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <FileSpreadsheet className="h-5 w-5" />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-extrabold text-slate-950">
                +1 Client Report
              </span>
              <span className="mt-1 block text-sm font-medium text-slate-500">
                Exports every client credited to +1s during the selected leaderboard date range, including STP-first files that auto-count as +1s.
              </span>
              <span className="mt-2 inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700">
                <Download className="h-3.5 w-3.5" />
                {isExportingPlusOneClients ? 'Building report...' : 'Export Excel sheet'}
              </span>
            </span>
          </button>
          <button
            type="button"
            onClick={() => handleClientMilestoneExport('processing')}
            disabled={isExportingProcessingClients}
            className="group flex w-full items-start gap-4 rounded-2xl border border-purple-100 bg-white p-4 text-left shadow-sm shadow-slate-200/60 transition hover:border-purple-200 hover:bg-purple-50/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-200 disabled:cursor-not-allowed disabled:opacity-70"
          >
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-purple-100 text-purple-700 ring-1 ring-purple-200 transition group-hover:bg-purple-600 group-hover:text-white">
              {isExportingProcessingClients ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <FileSpreadsheet className="h-5 w-5" />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-extrabold text-slate-950">
                Submitted to Processing Client Report
              </span>
              <span className="mt-1 block text-sm font-medium text-slate-500">
                Exports every client submitted to Processing/QC during the selected leaderboard date range.
              </span>
              <span className="mt-2 inline-flex items-center gap-1.5 text-xs font-bold text-purple-700">
                <Download className="h-3.5 w-3.5" />
                {isExportingProcessingClients ? 'Building report...' : 'Export Excel sheet'}
              </span>
            </span>
          </button>
          <button
            type="button"
            onClick={handlePreStpExport}
            disabled={isExportingFallOut}
            className="group flex w-full items-start gap-4 rounded-2xl border border-red-100 bg-white p-4 text-left shadow-sm shadow-slate-200/60 transition hover:border-red-200 hover:bg-red-50/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200 disabled:cursor-not-allowed disabled:opacity-70"
          >
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-red-100 text-red-700 ring-1 ring-red-200 transition group-hover:bg-red-600 group-hover:text-white">
              {isExportingFallOut ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <FileSpreadsheet className="h-5 w-5" />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-extrabold text-slate-950">
                Pre-STP Report
              </span>
              <span className="mt-1 block text-sm font-medium text-slate-500">
                Exports active pre-STP loans submitted to +1s that have not reached Submitted to Processing/QC and have not been dispositioned.
              </span>
              <span className="mt-2 inline-flex items-center gap-1.5 text-xs font-bold text-red-700">
                <Download className="h-3.5 w-3.5" />
                {isExportingFallOut ? 'Building report...' : 'Export Excel sheet'}
              </span>
            </span>
          </button>
          <button
            type="button"
            onClick={handleWaterfallExport}
            disabled={isExportingWaterfall}
            className="group flex w-full items-start gap-4 rounded-2xl border border-emerald-100 bg-white p-4 text-left shadow-sm shadow-slate-200/60 transition hover:border-emerald-200 hover:bg-emerald-50/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-200 disabled:cursor-not-allowed disabled:opacity-70"
          >
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700 ring-1 ring-emerald-200 transition group-hover:bg-emerald-600 group-hover:text-white">
              {isExportingWaterfall ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <FileSpreadsheet className="h-5 w-5" />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-extrabold text-slate-950">
                Waterfall Report
              </span>
              <span className="mt-1 block text-sm font-medium text-slate-500">
                Exports loans submitted to +1s that did reach Submitted to Processing/QC, matched by Arive Number.
              </span>
              <span className="mt-2 inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700">
                <Download className="h-3.5 w-3.5" />
                {isExportingWaterfall ? 'Building report...' : 'Export Excel sheet'}
              </span>
            </span>
          </button>
          <button
            type="button"
            onClick={handleDeadDealExport}
            disabled={isExportingDeadDeals}
            className="group flex w-full items-start gap-4 rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-sm shadow-slate-200/60 transition hover:border-slate-300 hover:bg-slate-100/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-300 disabled:cursor-not-allowed disabled:opacity-70"
          >
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-slate-200 text-slate-800 ring-1 ring-slate-300 transition group-hover:bg-slate-900 group-hover:text-white">
              {isExportingDeadDeals ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <FileSpreadsheet className="h-5 w-5" />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-extrabold text-slate-950">
                Dead Deal Report
              </span>
              <span className="mt-1 block text-sm font-medium text-slate-500">
                Exports Pending STP loans that were actioned as Cancelled, DNQ, Ghosted, Waiting for Market Improvements, or Other.
              </span>
              <span className="mt-2 inline-flex items-center gap-1.5 text-xs font-bold text-slate-800">
                <Download className="h-3.5 w-3.5" />
                {isExportingDeadDeals ? 'Building report...' : 'Export Excel sheet'}
              </span>
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}

function OfficerDetailsModal({
  entity,
  rows,
  rangeLabel,
  canEdit,
  onEditRow,
  onActionRow,
  onClose,
}: {
  entity: DisplayLeaderboardRow;
  rows: LeaderboardDetailRow[];
  rangeLabel: string;
  canEdit: boolean;
  onEditRow: (row: LeaderboardDetailRow) => void;
  onActionRow: (row: LeaderboardDetailRow) => void;
  onClose: () => void;
}) {
  const [selectedMilestone, setSelectedMilestone] = useState<LeaderboardMilestoneKey | null>(null);
  const [detailSort, setDetailSort] = useState<{ key: DetailSortKey; direction: SortDirection }>({
    key: 'occurredAt',
    direction: 'desc',
  });
  const visibleRows = useMemo(
    () => {
      const filteredRows = selectedMilestone
        ? rows.filter((row) => row.milestone === selectedMilestone)
        : rows;
      const multiplier = sortMultiplier(detailSort.direction);
      return [...filteredRows].sort((a, b) => {
        const aValue = detailSortValue(a, detailSort.key);
        const bValue = detailSortValue(b, detailSort.key);
        const primary =
          typeof aValue === 'string' && typeof bValue === 'string'
            ? compareText(aValue, bValue)
            : Number(aValue) - Number(bValue);
        if (primary !== 0) return primary * multiplier;
        return new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime();
      });
    },
    [detailSort.direction, detailSort.key, rows, selectedMilestone]
  );
  const selectedMilestoneLabel = selectedMilestone ? DETAIL_MILESTONE_LABELS[selectedMilestone] : null;

  function toggleMilestone(milestone: LeaderboardMilestoneKey) {
    setSelectedMilestone((current) => current === milestone ? null : milestone);
  }

  function updateDetailSort(key: DetailSortKey) {
    setDetailSort((current) => ({
      key,
      direction: current.key === key && current.direction === 'desc' ? 'asc' : 'desc',
    }));
  }

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/45 p-4"
      onClick={onClose}
      data-live-refresh-pause="true"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${entity.label} leaderboard details`}
        className="max-h-[90vh] w-full max-w-6xl overflow-hidden rounded-[28px] border border-slate-200/70 bg-slate-50 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-6 border-b border-slate-200/70 bg-white px-6 py-5">
          <div className="flex min-w-0 items-center gap-4">
            <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-blue-600 to-indigo-600 text-lg font-extrabold text-white shadow-lg shadow-blue-600/20 ring-4 ring-white">
              {initials(entity.label)}
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-2xl font-extrabold tracking-tight text-slate-950">
                {entity.label}
              </h2>
              <p className="mt-1 text-sm font-medium text-slate-500">
                {entity.subLabel} / {rangeLabel}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-400 transition hover:bg-slate-50 hover:text-slate-600 hover:shadow-sm"
            aria-label="Close loan officer details"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="grid gap-4 border-b border-slate-200/70 bg-slate-50 px-6 py-5 md:grid-cols-4">
          <MiniMetric
            tone="plusOne"
            title="+1s"
            value={formatCurrency(entity.plusOne.volume)}
            detail={`${formatNumber(entity.plusOne.units)} units`}
            selected={selectedMilestone === 'plusOne'}
            onClick={() => toggleMilestone('plusOne')}
          />
          <MiniMetric
            tone="disclosures"
            title="Pending STP"
            value={formatCurrency(entity.disclosures.volume)}
            detail={`${formatNumber(entity.disclosures.units)} units`}
            selected={selectedMilestone === 'disclosures'}
            onClick={() => toggleMilestone('disclosures')}
          />
          <MiniMetric
            tone="processing"
            title="Processing/QC"
            value={formatCurrency(entity.processing.volume)}
            detail={`${formatNumber(entity.processing.units)} units`}
            selected={selectedMilestone === 'processing'}
            onClick={() => toggleMilestone('processing')}
          />
          <MiniMetric
            tone="fundings"
            title="Fundings"
            value={formatCurrency(entity.fundings.volume)}
            detail={`${formatNumber(entity.fundings.units)} units`}
            selected={selectedMilestone === 'fundings'}
            onClick={() => toggleMilestone('fundings')}
          />
        </div>

        <div className="max-h-[56vh] overflow-auto">
          <table className="w-full min-w-[1120px] text-sm">
            <thead className="sticky top-0 z-[1] bg-slate-100 text-[11px] font-bold uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-5 py-3 text-left">
                  <DetailSortHeader label="Loan" sortKey="loan" activeKey={detailSort.key} direction={detailSort.direction} align="left" onSort={updateDetailSort} />
                </th>
                <th className="px-5 py-3 text-center">
                  <DetailSortHeader label="Milestone" sortKey="milestone" activeKey={detailSort.key} direction={detailSort.direction} onSort={updateDetailSort} />
                </th>
                <th className="px-5 py-3 text-right">
                  <DetailSortHeader label="Volume" sortKey="amount" activeKey={detailSort.key} direction={detailSort.direction} align="right" onSort={updateDetailSort} />
                </th>
                <th className="px-5 py-3 text-right">
                  <DetailSortHeader label="Revenue" sortKey="revenue" activeKey={detailSort.key} direction={detailSort.direction} align="right" onSort={updateDetailSort} />
                </th>
                <th className="px-5 py-3 text-left">
                  <DetailSortHeader label="Details" sortKey="details" activeKey={detailSort.key} direction={detailSort.direction} align="left" onSort={updateDetailSort} />
                </th>
                <th className="px-5 py-3 text-center">
                  Actions
                </th>
                <th className="px-5 py-3 text-right">
                  <DetailSortHeader label="Date" sortKey="occurredAt" activeKey={detailSort.key} direction={detailSort.direction} align="right" onSort={updateDetailSort} />
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleRows.map((row, index) => {
                const isStriped = index % 2 === 1;
                return (
                <tr
                  key={`${row.milestone}:${row.id}`}
                  className={cx(
                    isStriped ? 'bg-slate-50/55' : 'bg-white',
                    'transition-colors hover:bg-blue-50/40'
                  )}
                >
                  <td className="px-5 py-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate font-bold text-slate-950">{row.borrowerName}</p>
                        <p className="mt-1 font-mono text-xs font-semibold text-slate-500">{row.loanNumber}</p>
                      </div>
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => onEditRow(row)}
                          className="inline-flex shrink-0 items-center gap-1 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs font-bold text-slate-600 shadow-sm transition hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          Edit
                        </button>
                      )}
                    </div>
                  </td>
                  <td className="px-5 py-4 text-center">
                    <span className={cx('inline-flex max-w-[150px] items-center justify-center rounded-full border px-3 py-1 text-center text-xs font-bold leading-tight', MILESTONE_TONES[row.milestone])}>
                      {row.milestoneLabel}
                    </span>
                    <p className="mt-1.5 text-xs font-bold uppercase tracking-wide text-slate-500">{formatStatus(row.status)}</p>
                  </td>
                  <td className="whitespace-nowrap px-5 py-4 text-right font-bold tabular-nums text-slate-900">
                    {formatCurrency(row.amount)}
                  </td>
                  <td className="whitespace-nowrap px-5 py-4 text-right tabular-nums text-slate-600">
                    {formatCurrency(row.revenue)}
                  </td>
                  <td className="px-5 py-4 text-slate-600">
                    <p className="font-semibold text-slate-800">
                      {row.lender || row.leadSource || row.program || 'N/A'}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      Primary: {row.primaryLoanOfficerName || 'N/A'} / Secondary: {row.secondaryLoanOfficerName || 'N/A'}
                    </p>
                    {row.propertyAddress && (
                      <p className="mt-1 max-w-[260px] truncate text-xs text-slate-500">{row.propertyAddress}</p>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-5 py-4 text-center">
                    {row.milestone === 'disclosures' ? (
                      <button
                        type="button"
                        onClick={() => onActionRow(row)}
                        className="inline-flex items-center justify-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-extrabold text-slate-900 shadow-sm transition hover:border-slate-300 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-300"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        Action
                      </button>
                    ) : (
                      <span className="text-xs font-semibold text-slate-300">-</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-5 py-4 text-right text-xs font-semibold text-slate-500">
                    {formatDateTime(row.occurredAt)}
                  </td>
                </tr>
                );
              })}
              {visibleRows.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-5 py-12 text-center text-sm text-slate-500">
                    {selectedMilestoneLabel
                      ? `No ${selectedMilestoneLabel} loans matched this selection.`
                      : 'No credited loans matched this selection for the selected range.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

const PENDING_STP_DISPOSITION_OPTIONS = [
  { value: 'CANCELLED', label: 'Cancelled' },
  { value: 'DNQ', label: 'DNQ' },
  { value: 'GHOSTED', label: 'Ghosted' },
  { value: 'WAITING_FOR_MARKET_IMPROVEMENTS', label: 'Waiting for Market Improvements' },
  { value: 'OTHER', label: 'Other' },
] as const;

function PendingStpActionModal({
  row,
  onSubmit,
  onClose,
}: {
  row: LeaderboardDetailRow;
  onSubmit: (input: PendingStpActionInput) => Promise<{ success: boolean; error?: string }>;
  onClose: () => void;
}) {
  const [disposition, setDisposition] = useState<(typeof PENDING_STP_DISPOSITION_OPTIONS)[number]['value']>('CANCELLED');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSaving, startSaving] = useTransition();
  const requiresNote = disposition === 'OTHER';

  function handleSubmit() {
    if (requiresNote && !note.trim()) {
      setError('Please enter a note when using Other.');
      return;
    }
    setError(null);
    startSaving(async () => {
      const result = await onSubmit({
        plusOneTaskId: row.id,
        disposition,
        note: note.trim() || null,
      });
      if (!result.success) {
        setError(result.error || 'Unable to action this Pending STP loan.');
      }
    });
  }

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/50 p-4"
      onClick={onClose}
      data-live-refresh-pause="true"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Action Pending STP loan for ${row.borrowerName}`}
        className="w-full max-w-xl overflow-hidden rounded-[28px] border border-slate-200 bg-white shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-6 border-b border-slate-200 px-6 py-5">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.18em] text-cyan-700">Pending STP action</p>
            <h3 className="mt-1 text-2xl font-extrabold tracking-tight text-slate-950">
              Disposition Loan
            </h3>
            <p className="mt-1 text-sm font-medium text-slate-500">
              {row.borrowerName} / {row.loanNumber}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-400 transition hover:bg-slate-50 hover:text-slate-600 hover:shadow-sm"
            aria-label="Close Pending STP action"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-4 px-6 py-5">
          <div className="grid gap-2">
            {PENDING_STP_DISPOSITION_OPTIONS.map((option) => (
              <label
                key={option.value}
                className={cx(
                  'flex cursor-pointer items-center gap-3 rounded-2xl border px-4 py-3 text-sm font-bold transition',
                  disposition === option.value
                    ? 'border-cyan-300 bg-cyan-50 text-cyan-900 ring-2 ring-cyan-100'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                )}
              >
                <input
                  type="radio"
                  name="pending-stp-disposition"
                  value={option.value}
                  checked={disposition === option.value}
                  onChange={() => setDisposition(option.value)}
                  className="h-4 w-4 border-slate-300 text-cyan-600 focus:ring-cyan-200"
                />
                {option.label}
              </label>
            ))}
          </div>
          <label className="block">
            <span className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-slate-500">
              Note {requiresNote ? '(required)' : '(optional)'}
            </span>
            <textarea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              rows={4}
              placeholder="Add any context for this disposition"
              className="w-full rounded-2xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-semibold text-slate-800 shadow-sm outline-none transition placeholder:text-slate-300 focus:border-cyan-300 focus:ring-4 focus:ring-cyan-100"
            />
          </label>
          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
            This will remove the loan from Pending STP and write the action to the Dead Deal Report.
          </div>
          {error && (
            <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-3 border-t border-slate-200 bg-slate-50 px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            disabled={isSaving}
            className="rounded-full border border-slate-200 bg-white px-4 py-2 text-sm font-bold text-slate-600 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={isSaving}
            className="inline-flex items-center gap-2 rounded-full bg-cyan-600 px-5 py-2 text-sm font-extrabold text-white shadow-lg shadow-cyan-600/20 transition hover:bg-cyan-700 disabled:cursor-not-allowed disabled:opacity-70"
          >
            {isSaving && <Loader2 className="h-4 w-4 animate-spin" />}
            Apply Action
          </button>
        </div>
      </div>
    </div>
  );
}

function LeaderboardEditModal({
  row,
  loanOfficerOptions,
  leadVendorOptions,
  onApply,
  onClose,
}: {
  row: LeaderboardDetailRow;
  loanOfficerOptions: LeaderboardLoanOfficerOption[];
  leadVendorOptions: LeaderboardLeadVendorOption[];
  onApply: (input: LeaderboardEditInput) => Promise<{ success: boolean; error?: string }>;
  onClose: () => void;
}) {
  const initialLeadSource = parseLeadSourceGroup(row.leadSource || '');
  const initialLeadSourceIsLeadBuy = normalizeGroupKey(initialLeadSource.group) === normalizeGroupKey('Lead Buy');
  const [form, setForm] = useState({
    borrowerName: row.borrowerName || '',
    loanNumber: row.loanNumber || '',
    primaryLoanOfficerId: row.primaryLoanOfficerId || '',
    secondaryLoanOfficerId: row.secondaryLoanOfficerId || '',
    loanAmount: moneyInputValue(row.amount),
    revenue: moneyInputValue(row.revenue),
    lender: row.lender || '',
    leadSource: initialLeadSource.group || '',
    leadVendor: row.leadVendor || (initialLeadSourceIsLeadBuy ? initialLeadSource.child || '' : ''),
    reason: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [isSaving, startSaving] = useTransition();
  const tracksRevenue =
    row.milestone === 'plusOne' || row.milestone === 'processing' || row.milestone === 'fundings';
  const isLeadBuySelected = normalizeGroupKey(form.leadSource) === normalizeGroupKey('Lead Buy');

  function updateField(key: keyof typeof form, value: string) {
    setForm((current) => {
      const next = { ...current, [key]: value };
      if (key === 'leadSource' && normalizeGroupKey(value) !== normalizeGroupKey('Lead Buy')) {
        next.leadVendor = '';
      }
      return next;
    });
  }

  function handleApply() {
    if (!window.confirm('Are you sure you want to apply these changes?')) return;
    setError(null);
    startSaving(async () => {
      const result = await onApply({
        id: row.id,
        milestone: row.milestone,
        loanId: row.loanId,
        borrowerName: form.borrowerName,
        loanNumber: form.loanNumber,
        primaryLoanOfficerId: form.primaryLoanOfficerId,
        secondaryLoanOfficerId: form.secondaryLoanOfficerId || null,
        loanAmount: form.loanAmount,
        revenue: form.revenue,
        lender: form.lender,
        leadSource: form.leadSource,
        leadVendor: form.leadVendor || null,
        reason: form.reason,
      });
      if (!result.success) {
        setError(result.error || 'Unable to apply changes.');
      }
    });
  }

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/50 p-4"
      onClick={onClose}
      data-live-refresh-pause="true"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Edit ${row.borrowerName} leaderboard details`}
        className="max-h-[92vh] w-full max-w-3xl overflow-hidden rounded-[28px] border border-slate-200 bg-white shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-6 border-b border-slate-200 px-6 py-5">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.18em] text-blue-600">Admin edit</p>
            <h3 className="mt-1 text-2xl font-extrabold tracking-tight text-slate-950">
              Edit Loan Details
            </h3>
            <p className="mt-1 text-sm font-medium text-slate-500">
              {row.milestoneLabel} / {row.borrowerName} / {row.loanNumber}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-400 transition hover:bg-slate-50 hover:text-slate-600 hover:shadow-sm"
            aria-label="Close edit loan details"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="max-h-[62vh] overflow-auto px-6 py-5">
          <div className="grid gap-4 md:grid-cols-2">
            <EditField
              label="Borrower name"
              value={form.borrowerName}
              onChange={(value) => updateField('borrowerName', value)}
            />
            <EditField
              label="Loan number"
              value={form.loanNumber}
              onChange={(value) => updateField('loanNumber', value)}
            />
            <EditSelect
              label="Primary LO"
              value={form.primaryLoanOfficerId}
              onChange={(value) => updateField('primaryLoanOfficerId', value)}
            >
              <option value="">Select Primary LO</option>
              {loanOfficerOptions.map((officer) => (
                <option key={officer.id} value={officer.id}>
                  {officer.name} ({officer.email})
                </option>
              ))}
            </EditSelect>
            <EditSelect
              label="Secondary LO"
              value={form.secondaryLoanOfficerId}
              onChange={(value) => updateField('secondaryLoanOfficerId', value)}
            >
              <option value="">N/A</option>
              {loanOfficerOptions.map((officer) => (
                <option key={officer.id} value={officer.id}>
                  {officer.name} ({officer.email})
                </option>
              ))}
            </EditSelect>
            <EditField
              label="Loan amount"
              value={form.loanAmount}
              onChange={(value) => updateField('loanAmount', value)}
              inputMode="decimal"
              placeholder="450000"
            />
            <EditField
              label={tracksRevenue ? 'Revenue' : 'Revenue (not tracked)'}
              value={form.revenue}
              onChange={(value) => updateField('revenue', value)}
              inputMode="decimal"
              placeholder="12000"
              disabled={!tracksRevenue}
            />
            <EditField
              label="Lender"
              value={form.lender}
              onChange={(value) => updateField('lender', value)}
            />
            <EditSelect
              label="Lead source"
              value={form.leadSource}
              onChange={(value) => updateField('leadSource', value)}
            >
              <option value="">Select lead source</option>
              {LEAD_SOURCE_EDIT_OPTIONS.map((source) => (
                <option key={source} value={source}>
                  {source}
                </option>
              ))}
              {form.leadSource && !LEAD_SOURCE_EDIT_OPTIONS.includes(form.leadSource) && (
                <option value={form.leadSource}>{form.leadSource}</option>
              )}
            </EditSelect>
            {isLeadBuySelected && (
              <EditSelect
                label="Lead vendor"
                value={form.leadVendor}
                onChange={(value) => updateField('leadVendor', value)}
              >
                <option value="">Select lead vendor</option>
                {leadVendorOptions.map((vendor) => (
                  <option key={vendor.id} value={vendor.name}>
                    {vendor.name}
                  </option>
                ))}
                {form.leadVendor && !leadVendorOptions.some((vendor) => vendor.name === form.leadVendor) && (
                  <option value={form.leadVendor}>{form.leadVendor}</option>
                )}
              </EditSelect>
            )}
            <div className="md:col-span-2">
              <EditField
                label="Reason / note for audit log"
                value={form.reason}
                onChange={(value) => updateField('reason', value)}
                placeholder="Optional context for this correction"
              />
            </div>
          </div>
          <div className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
            Applying this will update the source loan details and the selected leaderboard source row, then write an audit log.
          </div>
          {error && (
            <div className="mt-4 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-3 border-t border-slate-200 bg-slate-50 px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            disabled={isSaving}
            className="rounded-full border border-slate-200 bg-white px-4 py-2 text-sm font-bold text-slate-600 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleApply}
            disabled={isSaving}
            className="inline-flex items-center gap-2 rounded-full bg-blue-600 px-5 py-2 text-sm font-extrabold text-white shadow-lg shadow-blue-600/20 transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-70"
          >
            {isSaving && <Loader2 className="h-4 w-4 animate-spin" />}
            Apply
          </button>
        </div>
      </div>
    </div>
  );
}

function EditField({
  label,
  value,
  onChange,
  inputMode,
  placeholder,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  inputMode?: React.HTMLAttributes<HTMLInputElement>['inputMode'];
  placeholder?: string;
  disabled?: boolean;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-slate-500">{label}</span>
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        inputMode={inputMode}
        placeholder={placeholder}
        disabled={disabled}
        className="w-full rounded-2xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-semibold text-slate-800 shadow-sm outline-none transition placeholder:text-slate-300 focus:border-blue-300 focus:ring-4 focus:ring-blue-100 disabled:bg-slate-100 disabled:text-slate-400"
      />
    </label>
  );
}

function EditSelect({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-slate-500">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="w-full rounded-2xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-semibold text-slate-800 shadow-sm outline-none transition focus:border-blue-300 focus:ring-4 focus:ring-blue-100"
      >
        {children}
      </select>
    </label>
  );
}

function MiniMetric({
  title,
  value,
  detail,
  tone,
  selected,
  onClick,
}: {
  title: string;
  value: string;
  detail: string;
  tone: 'plusOne' | 'disclosures' | 'processing' | 'fundings';
  selected: boolean;
  onClick: () => void;
}) {
  const classes = MODAL_METRIC_TONES[tone];
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={cx(
        'rounded-2xl border px-4 py-3 text-center shadow-sm transition hover:-translate-y-0.5 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200',
        selected ? classes.activeCard : classes.card
      )}
      title={selected ? `Showing ${title} loans - click to clear filter` : `Show only ${title} loans`}
    >
      <p className={cx('text-[11px] font-bold uppercase tracking-[0.14em]', selected ? classes.activeLabel : classes.label)}>{title}</p>
      <p className={cx('mt-1 text-lg font-bold', selected ? classes.activeValue : classes.value)}>{value}</p>
      <p className={cx('mt-0.5 text-xs font-medium', selected ? classes.activeDetail : 'text-slate-500')}>{detail}</p>
    </button>
  );
}
