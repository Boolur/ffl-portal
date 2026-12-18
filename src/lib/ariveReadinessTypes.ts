export type StaffFolder = 'PIPELINE' | 'RESTRUCTURE' | 'FUNDING';
export type PreviewFolder = StaffFolder | 'ARCHIVED';
export type LaunchGroup = 'CHANGED' | 'UNCHANGED' | 'REVIEW' | 'STALE' | 'EXCLUDED';
export type ChangeArea = 'STAGE' | 'SERVICES' | 'LOAN' | 'NOTES' | 'LOCK' | 'PAYMENTS';
export type PreviewChange = {
  field: string;
  label: string;
  before: string;
  after: string;
};
export type LaunchRow = {
  id: string;
  borrower: string;
  loanNumber: string;
  from: StaffFolder;
  // Null when no safe projection exists. A destination on a held row is illustrative only.
  to: PreviewFolder | null;
  group: LaunchGroup;
  verified: boolean;
  reasons: string[];
  lastCheck: string | null;
  stage: string | null;
  changes: PreviewChange[];
};
export type ReadinessMetrics = {
  pilotEnabled: boolean;
  staffCollection: boolean;
  staffApplication: boolean;
  staffEnrollment: boolean;
  staffWritesAllowed: boolean;
  staffLimitPerMinute: number | null;
  providerLimit: number | null;
  providerWindowSeconds: number | null;
  cooldownUntil: string | null;
  requestsMinute: number;
  requests24h: number;
  throttles24h: number;
  errors5xx24h: number;
  // Latest check intervals, not end-to-end latency. Active Pilot source records only.
  p50Seconds: number | null;
  p95Seconds: number | null;
  worstSeconds: number | null;
  measuredNotes24h: number;
  lateNotes24h: number;
  worstNoteSeconds: number | null;
  untimedRenders24h: number;
};
export type ReadinessQuery = {
  area?: ChangeArea;
  field?: string;
  from?: StaffFolder;
  to?: PreviewFolder | 'UNMATCHED';
  group?: LaunchGroup;
  search?: string;
  page?: number; // one-based
};
export type ReadinessData = {
  asOf: string;
  metrics: ReadinessMetrics;
  // Global totals, excluding practice files except 'excluded'.
  scope: number;
  verified: number;
  active: number;
  activeVerified: number;
  activeFresh: number;
  moves: number; // all observed verified folder differences, including held files
  groups: Record<LaunchGroup, number>;
  areas: Record<ChangeArea, { total: number; held: number }>;
  fields: { field: string; label: string; area: ChangeArea; total: number; held: number }[];
  matrix: { from: StaffFolder; total: number; unmatched: number; targets: Record<PreviewFolder, number> }[];
  rows: LaunchRow[];
  total: number; // filtered
  page: number;
  pageSize: number;
};
export type ReadinessResult = { success: true; data: ReadinessData } |
  { success: false; denied: boolean; error: string };
