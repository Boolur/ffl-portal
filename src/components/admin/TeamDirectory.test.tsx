import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TeamDirectory, TeamProfileDetails } from './TeamDirectory';

const profiles = vi.hoisted(() => vi.fn());
vi.mock('./TeamProfilesProvider', () => ({ useTeamProfiles: profiles }));
vi.mock('@/lib/roleLabels', async () => import('../../lib/roleLabels'));

const member = { name: 'Account Name', email: 'Officer@EXAMPLE.test', role: 'LOAN_OFFICER' as const };
const published = {
  name: 'Display Name', email: 'work@example.test', title: 'Mortgage Loan Originator',
  photoUrl: 'https://images.example.test/portrait.webp', nmls: 'NMLS #01234',
  profileUrl: 'https://www.bisuhomeloans.com/people/example',
};
const matches = { 'officer@example.test': published };
const render = () => renderToStaticMarkup(<TeamDirectory members={[member]}/>);

describe('Team portrait preview', () => {
  beforeEach(() => { profiles.mockReturnValue(matches); });

  it('keeps the initials-only directory when the Pilot is off', () => {
    profiles.mockReturnValue(null);
    const page = render();
    expect(page).toContain('Account Name');
    expect(page).toContain('Officer@EXAMPLE.test');
    expect(page).not.toMatch(/team-portrait|Display Name|<img|NMLS|View BISU Profile/);
  });

  it('shows a stable initials fallback until an exact email match is available', () => {
    profiles.mockReturnValue({ 'someone-else@example.test': published });
    const page = render();
    expect(page).toContain('team-portrait');
    expect(page).toContain('team-avatar');
    expect(page).toContain('Loan Officer');
    expect(page).not.toMatch(/Display Name|<img|work@example|View BISU Profile/);
  });

  it('renders published details for staff without any admin data or controls', () => {
    const page = render();
    expect(page).toContain('Display Name');
    expect(page).toContain('mailto:work@example.test');
    expect(page).toContain('Mortgage Loan Originator');
    expect(page).toContain('NMLS #01234');
    expect(page).toContain(published.photoUrl);
    expect(page).toContain('aria-haspopup="dialog"');
    expect(page).not.toMatch(/Account Name|Officer@EXAMPLE|Filter by status|team-work|Reassign|Delete/);
  });

  it('retains the portal account identity, counts and status filter for admins', () => {
    const entry = { ...member, id: 'example', active: true, canReceiveLoans: true, loanCount: 2, taskCount: 1 };
    const page = renderToStaticMarkup(<TeamDirectory members={[entry]} onManage={vi.fn()}/>);
    expect(page).toContain('Account Name');
    expect(page).toContain('Officer@EXAMPLE.test');
    expect(page).toContain('Filter by status');
    expect(page).toContain('2 Loans');
    expect(page).toContain('1 Task');
    expect(page).toContain(published.photoUrl);
    expect(page).not.toMatch(/Display Name|work@example/);
  });

  it('links only to a supplied BISU profile and accepts protected WebP data', () => {
    const info = { ...published, nmls: '01234', photoUrl: 'data:image/webp;base64,UkxGRg==' };
    const panel = renderToStaticMarkup(<TeamProfileDetails member={member} profiles={{ 'officer@example.test': info }}/>);
    expect(panel).toContain(info.photoUrl);
    expect(panel).toContain('NMLS #01234');
    expect(panel).toContain('View BISU Profile');
    expect(panel).toContain('href="' + info.profileUrl + '" target="_blank" rel="noopener noreferrer"');
    const invalid = { photoUrl: 'javascript:void(0)', profileUrl: 'https://bisuhomeloans.com.example.test/staff' };
    const fallback = renderToStaticMarkup(<TeamProfileDetails member={member} profiles={{ 'officer@example.test': invalid }}/>);
    expect(fallback).toContain('team-avatar');
    expect(fallback).not.toMatch(/<img|View BISU Profile|target="_blank"/);
  });
});
