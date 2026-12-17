vi.mock('@/app/actions/processingPipelineActions', () => ({ queueLeadershipPilotRefresh: vi.fn() }));
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PILOT_FILE_ACCESS_ERROR, type AriveSyncView } from '../../lib/ariveSyncTypes';
vi.mock('@/lib/ariveSyncPresentation', async () => import('../../lib/ariveSyncPresentation'));
vi.mock('@/app/actions/arivePipelineSyncActions', () => ({
  setArivePipelineSyncEnabled: vi.fn(), syncArivePipelineNow: vi.fn(), acknowledgeArivePipelineConflicts: vi.fn(),
}));
vi.mock('@/app/actions/ariveRolloutActions', () => ({
  acknowledgeAriveRolloutConflicts: vi.fn(), queueAriveRolloutRefresh: vi.fn(), setAriveRolloutLoanEnabled: vi.fn(),
}));
import { acknowledgeArivePipelineConflicts, setArivePipelineSyncEnabled, syncArivePipelineNow } from '@/app/actions/arivePipelineSyncActions';
import { acknowledgeAriveRolloutConflicts, queueAriveRolloutRefresh, setAriveRolloutLoanEnabled } from '@/app/actions/ariveRolloutActions';
import { AriveFileNotice, AriveSyncStatus, ariveSyncActionFeedback, performAriveSyncAction } from './AriveSyncStatus';
import { ariveNoteHeaderGuide } from './AriveNoteHeaderGuide';
import { parseAriveStructuredNotes } from '../../lib/ariveStructuredNotes';

function view(patch: Partial<AriveSyncView> = {}): AriveSyncView {
  return { enabled: true, lastSuccessAt: new Date().toISOString(), lastAttemptAt: null, nextAttemptAt: null,
    error: null, stage: 'APPLICATION_INTAKE', stageLabel: 'Application intake', stageDate: '2026-11-05T00:00:00.000Z',
    conflicts: [], missingFields: [], issues: [], managedFields: [], canManage: false, ...patch };
}
const render = (value: AriveSyncView | null, editing = false) => renderToStaticMarkup(createElement(AriveSyncStatus, { view: value, pipelineLoanId: 'test-pipeline', editing, onChanged: async () => {} }));
const notice = (value: AriveSyncView | null) => renderToStaticMarkup(createElement(AriveFileNotice, {
  view: value, borrowerName: 'Example Borrower', onOpen: vi.fn(),
}));

describe('Arive sync visibility', () => {
  it('renders no controls or badge for an ordinary loan', () => {
    expect(render(null)).toBe('');
    expect(notice(null)).toBe('');
  });
  it('identifies a full cohort on a new file and suppresses a stale queued indicator', () => {
    const waiting = view({ enabled: false, workerOwner: 'GENERALIZED', pilotPreview: true,
      pilotRefreshHold: 'COHORT_FULL', enrollmentStatus: 'PENDING', manualRefreshRequestedAt: '2026-11-12T18:00:00Z',
      stage: null, stageLabel: null, lastSuccessAt: null });
    const html = render(waiting);
    expect(html).toContain('Waiting for a Pilot cohort opening');
    expect(html).toContain('Cohort full');
    expect(html).toContain('disabled=""');
    expect(html).not.toContain('Refresh queued');
    expect(html).not.toContain('Waiting for the shared queue');
    expect(ariveSyncActionFeedback('sync', { success: true, queued: false, reason: 'COHORT_FULL' }).message).toContain('when a place opens');
    expect(ariveSyncActionFeedback('sync', { success: true, queued: false, reason: 'IN_PROGRESS' }).message).toContain('already checking');
    const denied = render({ ...waiting, enrollmentStatus: 'REVIEW', error: 'Arive returned HTTP 403.' });
    expect(denied).toContain('Arive access denied');
    expect(denied).toContain('Cohort full');
  });
  it('distinguishes a stale Pilot snapshot with an access issue from a current sync', () => {
    const stale = view({ workerOwner: 'GENERALIZED', pilotPreview: true, enrollmentStatus: 'VERIFIED',
      lastSuccessAt: '2026-11-01T00:00:00Z', nextAttemptAt: '2026-11-03T00:00:00Z', error: PILOT_FILE_ACCESS_ERROR });
    const html = render(stale);
    expect(html).toContain('Stale · Check Arive access');
    expect(html).toContain('HTTP 401');
    expect(html).toContain('Previously synced information is still displayed.');
    expect(html).toContain('Last successful sync');
    expect(html).toContain('Sync now');
    expect(render({ ...stale, pilotPreview: false })).not.toContain('Stale · Check Arive access');
    expect(render({ ...stale, pilotRefreshHold: 'PAUSED' })).toContain('Pilot collection paused');
  });
  it('shows status but no sync management actions without management permission', () => {
    const html = render(view());
    expect(html).toContain('Application intake');
    expect(html).toContain('11/05/26');
    expect(html).not.toContain('Sync now');
    expect(html).not.toContain('Pause sync');
  });
  it('only offers enable for a paused test file and disables actions while editing', () => {
    const html = render(view({ enabled: false, canManage: true }), true);
    expect(html).toContain('Enable test-file sync');
    expect(html).toContain('disabled=""');
    expect(html).not.toContain('Sync now');
  });
  it('offers sync and pause only for a managed enabled test file', () => {
    const html = render(view({ canManage: true }));
    expect(html).toContain('Sync now');
    expect(html).toContain('Pause sync');
    expect(html).not.toContain('Enable test-file sync');
  });
  it('shows a queued refresh separately from the last complete generalized import', () => {
    const html = render(view({ canManage: true, workerOwner: 'GENERALIZED', manualRefreshRequestedAt: '2026-11-12T18:00:00Z' }));
    expect(html).toContain('Refresh queued');
    expect(html).toContain('Waiting for the shared queue');
    expect(html).toContain('Last successful sync:');
    expect(html).toContain('disabled=""');
    expect(html).not.toContain('Sync now');
  });
  it('offers generalized controls without suggesting that the file is the legacy test', () => {
    const enabled = render(view({ workerOwner: 'GENERALIZED', canManage: true }));
    expect(enabled).toContain('Sync from Arive');
    expect(enabled).toContain('requests a shared refresh');
    const leadership = render(view({workerOwner:'GENERALIZED',pilotPreview:true,canManage:false}));
    expect(leadership).toContain('Sync now');
    expect(leadership).toContain('leadership Pilot view');
    expect(leadership).not.toContain('Pause sync');
    const paused = render(view({ workerOwner: 'GENERALIZED', enabled: false, canManage: true }));
    expect(paused).toContain('Resume sync');
    expect(paused).not.toContain('test-file');
  });
  it('explains that existing data is retained after a sync error', () => {
    expect(render(view({ error: 'Arive permission denied' }))).toContain('Previously synced information is still displayed.');
  });
  it.each([false, true])('keeps missing data diagnostics off the grid and borrower workspace (management access %s)', canManage => {
    const data = view({ canManage, pilotPreview: true, missingFields: ['estimatedSigningAt'],
      issues: [{field: 'estimatedSigningAt', code: 'MISSING_DATE', message: 'Private detail for testing'}] });
    expect(notice(data)).toBe('');
    const compact = renderToStaticMarkup(createElement(AriveSyncStatus, { view: data, pipelineLoanId: 'fixture', compact: true, onChanged: async () => {} }));
    for (const html of [compact, render(data)]) {
      expect(html).toContain('Synced with Arive');
      expect(html).not.toMatch(/Arive details need review|Review needed|Missing or invalid source information|Review these Arive details|Private detail for testing/i);
    }
    expect(compact).toContain('Sync now');
    expect(compact).not.toContain('open=""');
  });
  it('only renders a clickable notice under the Arive number for a missing file', () => {
    const review = (error: string) => view({ pilotPreview: true, enabled: false, enrollmentStatus: 'REVIEW', lastSuccessAt: null, error });
    const missing = review('No exact loan number was found on the branch connection.');
    expect(notice(missing)).toContain('<button');
    expect(notice(missing)).toContain('No Arive file');
    expect(notice(missing)).toContain('Open borrower workspace for Example Borrower');
    expect(render(missing)).toContain('No Arive file');
    const denied = review('Arive returned HTTP 403. No matching file.');
    const ambiguous = review('Multiple matches');
    expect(render(denied)).toContain('Arive access denied');
    expect(render(ambiguous)).toContain('Arive match needs review');
    for (const data of [
      denied, ambiguous, view(), view({ pilotPreview: true, enrollmentStatus: 'VERIFIED' }),
      view({ error: 'Arive could not be reached.' }), view({ lastSuccessAt: null }),
      view({ pilotPreview: true, enabled: false, enrollmentStatus: 'PENDING' }),
      view({ pilotPreview: true, pilotRefreshHold: 'PAUSED' }),
      view({ pilotPreview: true, error: PILOT_FILE_ACCESS_ERROR }),
    ]) expect(notice(data)).toBe('');
  });
  it('escapes imported text and lets only managers acknowledge differences', () => {
    const conflicts = [{ field: 'missingItemsCurrentStatus', label: 'Pending items', portalValue: '<script>unsafe()</script>', ariveValue: 'Confirmed', detectedAt: '2026-11-05T00:00:00Z' }];
    const html = render(view({ conflicts }));
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('Arive values were retained.');
    expect(html).not.toContain('Acknowledge differences');
    expect(render(view({ conflicts, canManage: true }))).toContain('Acknowledge differences');
  });
  it('keeps additional processor notes in an expandable section', () => {
    const html = render(view({ structuredFields: [{ key: 'water', label: 'Water inspection', value: 'Requested', author: 'Processor', updatedAt: null }] }));
    expect(html).toContain('Processor updates from Arive notes');
    expect(html).toContain('Water inspection');
    expect(html).toContain('<details ');
    expect(html).not.toContain('open=""');
  });
  it('offers the collapsed note guide even before the first imported note', () => {
    const html = render(view({ structuredFields: [] }));
    expect(html).toContain('How to write Arive updates');
    expect(html).toContain('Updates pipeline fields');
    expect(html).toContain('Shown in workspace processor updates');
    for (const item of ariveNoteHeaderGuide) expect(html).toContain(item.header);
    expect(html).toContain('Estimated Signing');
    expect(html).toContain('Payoff Expiration');
    expect(html).toContain('MM/DD/YYYY');
    expect(html).toContain('YYYY-MM-DD');
    expect(html).toContain('<code>Clear</code>');
    expect(html).toContain('<code>None</code>');
    expect(html).toContain('Edit notes in Arive.');
    expect(html).toContain('Portal task conversations do not update these fields.');
    expect(html).not.toContain('open=""');
  });
  it('shows the exact synchronized appraisal status beside the other three service trackers', () => {
    const html = render(view({ serviceTrackers: [
      { name: 'TITLE', label: 'Title', status: 'RECEIVED', statusLabel: 'Received', date: '2026-11-10', availability: 'current' },
      { name: 'HOI', label: 'Homeowners insurance', status: 'ORDERED', statusLabel: 'Ordered', date: '2026-11-10', availability: 'current' },
      { name: 'APPRAISAL', label: 'Appraisal', status: 'INSPECTED', statusLabel: 'Inspected', date: '2026-11-09', availability: 'current' },
      { name: 'PAYOFFS', label: 'Payoffs', status: 'NOT_ORDERED', statusLabel: 'Not ordered', date: null, availability: 'current' },
    ] }));
    expect(html).toContain('Last synchronized service progress');
    expect(html).toContain('Inspected');
    expect(html).toContain('2026-11-10');
    expect(html).toContain('2026-11-09');
    expect(html).not.toContain('Date not supplied');
    expect(html.indexOf('Homeowners insurance')).toBeGreaterThan(html.indexOf('>Title<'));
    expect(html.indexOf('>Appraisal<')).toBeGreaterThan(html.indexOf('Homeowners insurance'));
    expect(html.indexOf('>Payoffs<')).toBeGreaterThan(html.indexOf('>Appraisal<'));
  });
  it('shows unavailable tracker readings neutrally without inventing a service state', () => {
    const html = render(view({ serviceTrackers: [
      { name: 'TITLE', label: 'Title', status: '', statusLabel: 'Status not supplied', date: null, availability: 'missing' },
      { name: 'APPRAISAL', label: 'Appraisal', status: '', statusLabel: 'Multiple current statuses — review in Arive', date: null, availability: 'ambiguous' },
    ] }));
    expect(html).not.toContain('Status not supplied');
    expect(html).not.toContain('Multiple current statuses');
    expect(html).not.toContain('border-amber-200 bg-amber-50');
    expect(html.match(/>—</g)).toHaveLength(2);
    expect(html).not.toContain('Not ordered');
    expect(html).not.toContain('Received');
  });
  it('keeps all eight displayed headers compatible with the actual note parser', () => {
    const notes = [{ id: 'guide-note', text: ariveNoteHeaderGuide.map(item => `${item.header} ${item.date ? '11/18/2026' : 'Updated information'}`).join('\n'), author: 'Processor', createdAt: '2026-11-10T12:00:00Z', updatedAt: '2026-11-10T12:00:00Z', replies: [] }];
    const parsed = parseAriveStructuredNotes(notes);
    expect(ariveNoteHeaderGuide).toHaveLength(8);
    expect(ariveNoteHeaderGuide.filter(item => item.group === 'pipeline')).toHaveLength(3);
    expect(ariveNoteHeaderGuide.filter(item => item.group === 'workspace')).toHaveLength(5);
    expect(parsed.issues).toEqual([]);
    for (const item of ariveNoteHeaderGuide) {
      expect(parsed.fields[item.key].action).toBe('SET');
      expect(parsed.fields[item.key].value).toBe(item.date ? '2026-11-18' : 'Updated information');
    }
  });
  it('keeps sync controls visible in the compact bar without duplicating service cards or the notes guide', () => {
    const html = renderToStaticMarkup(createElement(AriveSyncStatus, {
      view: view({ canManage: true, serviceTrackers: [{ name: 'APPRAISAL', label: 'Appraisal', status: 'INSPECTED', statusLabel: 'Inspected', date: null, availability: 'current' }] }),
      pipelineLoanId: 'test-pipeline', compact: true, onChanged: async () => {},
    }));
    expect(html).toContain('Sync now');
    expect(html).toContain('Last successful sync:');
    expect(html).toContain('Sync details');
    expect(html).not.toContain('How to write Arive updates');
    expect(html).not.toContain('Inspected');
    expect(html).not.toContain('open=""');
  });
  it('opens compact details for a conflict and keeps a sync error outside the collapsed content', () => {
    const html = renderToStaticMarkup(createElement(AriveSyncStatus, {
      view: view({ error: 'Arive could not be reached.', conflicts: [{ field: 'titleStatus', label: 'Title', portalValue: 'ORDERED', ariveValue: 'RECEIVED', detectedAt: '2026-11-10T12:00:00Z' }] }),
      pipelineLoanId: 'test-pipeline', compact: true, onChanged: async () => {},
    }));
    expect(html).toContain('Sync details · Review needed');
    expect(html).toContain('open=""');
    expect(html.indexOf('Arive could not be reached.')).toBeLessThan(html.indexOf('<details'));
    expect(html).toContain('Arive values were retained.');
  });
});

describe('Arive sync action feedback', () => {
  it('never reports applied values after merely queueing or enabling generalized collection', () => {
    const queued = ariveSyncActionFeedback('sync', { success: true, queued: true }, true);
    expect(queued.tone).toBe('pending');
    expect(queued.message).toContain('Refresh queued.');
    expect(queued.message).not.toContain('have been applied');
    const enabled = ariveSyncActionFeedback('enable', { success: true }, true);
    expect(enabled.tone).toBe('pending');
    expect(enabled.message).toContain('no new read has completed yet');
  });
  it('distinguishes an immediate shared refresh from collection-only review', () => {
    expect(ariveSyncActionFeedback('sync', { success: true, queued: false, applied: true, changed: false }, true).message).toBe('Arive checked. Pipeline values were already up to date.');
    const collected = ariveSyncActionFeedback('sync', { success: true, queued: false, collected: true }, true);
    expect(collected.tone).toBe('pending');
    expect(collected.message).toContain('portal values have not changed');
    expect(collected.message).not.toContain('have been applied');
  });
  it.each(['sync', 'enable'] as const)('does not claim a completed refresh when %s was skipped', action => {
    const feedback = ariveSyncActionFeedback(action, { success: true, skipped: true });
    expect(feedback.tone).toBe('pending');
    expect(feedback.message).toContain('No new sync completed.');
    expect(feedback.message).toContain('last successful sync time');
    expect(feedback.message).not.toContain('have been applied');
    expect(feedback.message).not.toContain('updates enabled');
  });
  it('reports a successful no-change read separately from applying changes', () => {
    expect(ariveSyncActionFeedback('sync', { success: true, skipped: false, changed: false, issues: 0 })).toEqual({ tone: 'success', message: 'Arive checked. Pipeline values were already up to date.' });
    expect(ariveSyncActionFeedback('sync', { success: true, skipped: false, changed: true, issues: 0 }).message).toContain('have been applied');
  });
  it('reports the completed check without asking users to review diagnostic details', () => {
    const feedback = ariveSyncActionFeedback('sync', { success: true, skipped: false, changed: false, issues: 2 });
    expect(feedback).toEqual({ tone: 'success', message: 'Arive sync complete.' });
  });
  it('does not describe pausing or acknowledging differences as a data refresh', () => {
    expect(ariveSyncActionFeedback('pause', { success: true }).message).toBe('Automatic Arive updates paused.');
    expect(ariveSyncActionFeedback('acknowledge', { success: true }).message).toContain('recorded history is retained');
  });
});

describe('Arive sync worker ownership', () => {
  beforeEach(() => vi.clearAllMocks());
  it('routes generalized refreshes only through the shared queue', async () => {
    vi.mocked(queueAriveRolloutRefresh).mockResolvedValue({ success: true, queued: true });
    expect(await performAriveSyncAction('sync', 'live-pipeline', true)).toEqual({ success: true, queued: true });
    expect(queueAriveRolloutRefresh).toHaveBeenCalledExactlyOnceWith({ pipelineId: 'live-pipeline' });
    expect(syncArivePipelineNow).not.toHaveBeenCalled();
  });
  it('keeps pause, resume and conflict acknowledgement with the generalized owner', async () => {
    await performAriveSyncAction('pause', 'live-pipeline', true);
    await performAriveSyncAction('enable', 'live-pipeline', true);
    await performAriveSyncAction('acknowledge', 'live-pipeline', true);
    expect(vi.mocked(setAriveRolloutLoanEnabled).mock.calls).toEqual([[{ pipelineId: 'live-pipeline', enabled: false }], [{ pipelineId: 'live-pipeline', enabled: true }]]);
    expect(acknowledgeAriveRolloutConflicts).toHaveBeenCalledExactlyOnceWith({ pipelineId: 'live-pipeline' });
    expect(setArivePipelineSyncEnabled).not.toHaveBeenCalled();
    expect(acknowledgeArivePipelineConflicts).not.toHaveBeenCalled();
  });
  it('preserves direct legacy test-file controls until the worker handoff', async () => {
    await performAriveSyncAction('sync', 'test-pipeline', false);
    await performAriveSyncAction('pause', 'test-pipeline', false);
    await performAriveSyncAction('acknowledge', 'test-pipeline', false);
    expect(syncArivePipelineNow).toHaveBeenCalledExactlyOnceWith({ id: 'test-pipeline' });
    expect(setArivePipelineSyncEnabled).toHaveBeenCalledExactlyOnceWith({ id: 'test-pipeline', enabled: false });
    expect(acknowledgeArivePipelineConflicts).toHaveBeenCalledExactlyOnceWith({ id: 'test-pipeline' });
    expect(queueAriveRolloutRefresh).not.toHaveBeenCalled();
    expect(setAriveRolloutLoanEnabled).not.toHaveBeenCalled();
  });
});
