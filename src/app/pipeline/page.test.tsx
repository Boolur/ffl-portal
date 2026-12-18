import { UserRole } from '@prisma/client';
import type { ComponentProps, PropsWithChildren } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PipelineWorkspace } from '../../components/pipeline/PipelineWorkspace';
import { pipelineScopeMatches } from '../../lib/pipelineWorkspaceCache';
import { SUBMISSION_PILOT_LO_ID } from '../../lib/submissionPilot';
import Pipeline from './page';

const page = vi.hoisted(() => ({
  session: vi.fn(), account: vi.fn(), officers: vi.fn(), report: vi.fn(), processing: vi.fn(),
  workspace: vi.fn<(props: ComponentProps<typeof PipelineWorkspace>) => null>(() => null),
}));

vi.mock('next-auth', () => ({ getServerSession: page.session }));
vi.mock('next/navigation', () => ({ redirect: (path: string) => { throw new Error('redirect ' + path); } }));
vi.mock('next/link', () => ({ default: 'a' }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: page.account, findMany: page.officers } } }));
vi.mock('@/lib/pipelinePilot', async () => import('../../lib/pipelinePilot'));
vi.mock('@/lib/adminTiers', async () => import('../../lib/adminTiers'));
vi.mock('@/lib/pilotLeadership', async () => import('../../lib/pilotLeadership'));
vi.mock('@/lib/ariveSyncState', async () => import('../../lib/ariveSyncState'));
vi.mock('@/app/actions/pipelineReportingActions', () => ({ getPipelineReport: page.report }));
vi.mock('@/app/actions/pipelineWorkspaceActions', () => ({ getProcessingPipelineWorkspace: page.processing }));
vi.mock('@/components/layout/DashboardShell', () => ({ DashboardShell: ({ children }: PropsWithChildren) => children }));
vi.mock('@/components/pipeline/PipelineWorkspace', () => ({ PipelineWorkspace: page.workspace }));

const report = { rows: [] };
const officers = [{ id: 'officer', name: 'Example officer' }];
const processing = { success: true, layouts: [], data: { rows: [] } };
const route: (props: { searchParams: Promise<Record<string, string>> }) => ReturnType<typeof Pipeline> = Pipeline;

async function renderPipeline(activeRole: UserRole, expectedPilot: boolean, {
  id = 'staff', roles = [activeRole], leadership = true, officer = true, active = true,
}: { id?: string; roles?: UserRole[]; leadership?: boolean; officer?: boolean; active?: boolean } = {}) {
  const user = { id, role: roles[0], activeRole, roles };
  // Neither a stale session flag nor a URL parameter can override the server preference.
  page.session.mockResolvedValue({ user: { ...user, pilotViewEnabled: !expectedPilot, loanOfficerPilotEnabled: !expectedPilot } });
  page.account.mockResolvedValue({
    id, role: roles[0], roles, active, pilotViewEnabled: leadership, loanOfficerPilotEnabled: officer,
    loDisclosureSubmissionEnabled: true, loQcSubmissionEnabled: false,
  });
  const query = String(!expectedPilot);
  const html = renderToStaticMarkup(await route({ searchParams: Promise.resolve({ pilot: query, pilotMode: query }) }));
  expect(page.workspace).toHaveBeenCalledOnce();
  const props = page.workspace.mock.calls[0][0];
  expect(props.role).toBe(activeRole);
  expect(props.pilotMode).toBe(expectedPilot);
  expect(pipelineScopeMatches(props.cacheScope, user, expectedPilot)).toBe(true);
  expect(pipelineScopeMatches(props.cacheScope, user, !expectedPilot)).toBe(false);
  expect(pipelineScopeMatches(props.cacheScope, { ...user, id: 'different' }, expectedPilot)).toBe(false);
  return { props, html };
}

describe('Pipeline Pilot boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('PILOT_VIEW_ENABLED', 'true');
    page.officers.mockResolvedValue(officers);
    page.report.mockResolvedValue(report);
    page.processing.mockResolvedValue(processing);
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each([UserRole.ADMIN_I, UserRole.ADMIN_II, UserRole.ADMIN_III, UserRole.MANAGER, UserRole.LOAN_OFFICER])(
    'loads both existing phases for an opted-in %s', async role => {
      const officer = role === UserRole.LOAN_OFFICER;
      const { props } = await renderPipeline(role, true, {
        id: officer ? SUBMISSION_PILOT_LO_ID : 'staff', officer, leadership: !officer,
      });
      expect(props.initialWorkspace).toBe(processing);
      expect(props.initialReport).toBe(report);
      expect(props.submissionConfig).toEqual({ disclosureEnabled: true, qcEnabled: !officer, loanOfficerOptions: officers });
    },
  );

  it('keeps the opted-in processing manager on the processing workspace only', async () => {
    const { props } = await renderPipeline(UserRole.PROCESSING_MANAGER, true);
    expect(props.initialWorkspace).toBe(processing);
    expect(props.initialReport).toBeNull();
    expect(props.submissionConfig).toBeNull();
    expect(page.report).not.toHaveBeenCalled();
    expect(page.officers).not.toHaveBeenCalled();
  });

  it.each([UserRole.LOAN_OFFICER, UserRole.LOA, UserRole.MANAGER, UserRole.ADMIN,
    UserRole.ADMIN_I, UserRole.ADMIN_II, UserRole.ADMIN_III])(
    'preserves the normal report and submission options for %s with Pilot off', async role => {
      const { props, html } = await renderPipeline(role, false, { leadership: false, officer: false });
      expect(props.initialReport).toBe(report);
      expect(props.initialWorkspace).toBeNull();
      expect(props.submissionConfig).toEqual({ disclosureEnabled: true, qcEnabled: role !== UserRole.LOAN_OFFICER, loanOfficerOptions: officers });
      expect(page.processing).not.toHaveBeenCalled();
      expect(html.includes('/admin/arive')).toBe(role === UserRole.ADMIN_III || role === UserRole.ADMIN);
    },
  );

  it.each([UserRole.PROCESSOR_JR, UserRole.PROCESSOR_SR, UserRole.PROCESSING_MANAGER])(
    'keeps %s on the normal grid even though processing data loads immediately', async role => {
      const { props } = await renderPipeline(role, false, { leadership: role !== UserRole.PROCESSING_MANAGER });
      expect(props.initialWorkspace).toBe(processing);
      expect(props.initialReport).toBeNull();
      expect(props.submissionConfig).toBeNull();
      expect(page.report).not.toHaveBeenCalled();
    },
  );

  it.each([
    [UserRole.LOAN_OFFICER, true, false, false],
    [UserRole.LOAN_OFFICER, false, true, true],
    [UserRole.ADMIN_III, true, false, true],
    [UserRole.ADMIN_III, false, true, false],
    [UserRole.LOA, true, true, false],
  ] as const)('uses only the active %s preference (leadership %s, officer %s)', async (role, leadership, officer, expected) => {
    await renderPipeline(role, expected, { leadership, officer, roles: [UserRole.LOAN_OFFICER, UserRole.LOA, UserRole.ADMIN_III] });
  });

  it.each([false, true])('respects the designated officer’s explicit opt-in (%s)', async officer => {
    await renderPipeline(UserRole.LOAN_OFFICER, officer, { id: SUBMISSION_PILOT_LO_ID, leadership: !officer, officer });
  });

  it('ignores saved Pilot preferences for an ineligible standalone officer', async () => {
    await renderPipeline(UserRole.LOAN_OFFICER, false);
  });

  it('ignores a stale leadership session when that role is no longer assigned', async () => {
    await renderPipeline(UserRole.ADMIN_III, false, { roles: [UserRole.LOAN_OFFICER] });
  });

  it('requires both the environment switch and an active account', async () => {
    await renderPipeline(UserRole.MANAGER, false, { active: false });
    vi.clearAllMocks();
    vi.stubEnv('PILOT_VIEW_ENABLED', 'false');
    await renderPipeline(UserRole.MANAGER, false);
  });

  it.each([null, { user: { id: 'staff', role: UserRole.MEDIA } },
    { user: { id: 'staff', role: UserRole.ADMIN_III, activeRole: UserRole.DISCLOSURE_SPECIALIST } }])(
    'redirects unauthorized requests before loading any pipeline data', async session => {
      page.session.mockResolvedValue(session);
      await expect(Pipeline()).rejects.toThrow(session ? /^redirect \/$/ : /^redirect \/login$/);
      expect(page.account).not.toHaveBeenCalled();
      expect(page.report).not.toHaveBeenCalled();
      expect(page.processing).not.toHaveBeenCalled();
      expect(page.workspace).not.toHaveBeenCalled();
    },
  );
});
