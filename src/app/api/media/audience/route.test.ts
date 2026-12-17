import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { GET, POST } from './route';
import { resolveMediaAudience, MediaAudienceError } from '../../../../lib/mediaAudience';
import { eligibleMediaMailbox } from '../../../../lib/mediaStaff';
import { validMediaAudience } from '../../../../lib/mediaAudienceRules';

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(), aliases: vi.fn(),
  db: {
    user: { findMany: vi.fn() },
    mediaBranchMember: { findMany: vi.fn(), createMany: vi.fn(), deleteMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));
vi.mock('@/lib/mediaAuth', () => ({ authorizeMedia: mocks.authorize }));
vi.mock('@/lib/prisma', () => ({ prisma: mocks.db }));
vi.mock('../../../../lib/prisma', () => ({ prisma: mocks.db }));
vi.mock('../../../../lib/teamProfiles', () => ({ verifiedTeamAliases: mocks.aliases }));

const origin = 'https://portal.test';
const endpoint = origin + '/api/media/audience';
const read = () => GET(new NextRequest(endpoint));
const save = (changes: unknown, from = origin, type = 'application/json') => POST(new NextRequest(endpoint, {
  method: 'POST', headers: { origin: from, 'Content-Type': type }, body: JSON.stringify({ changes }),
}));
const team = { team: { id: 'team-one', name: 'Team One' } };
const officer = {
  id: 'officer', name: 'Ava Rivera', email: 'arivera@bisuhomeloans.com', active: true,
  role: 'LOAN_OFFICER', roles: ['LOAN_OFFICER', 'ADMIN_III'], emailNotificationsEnabled: true,
  leadTeams: [team], managedLeadTeams: [],
};
const manager = {
  ...officer, id: 'manager', name: 'Cam Tran', email: 'ctran@federalfirstlending.com',
  role: 'MANAGER', roles: [], leadTeams: [], managedLeadTeams: [team],
};
const processor = {
  ...officer, id: 'processor', name: 'Jules Miller', email: 'jmiller@bisuhomeloans.com',
  role: 'PROCESSOR_JR', roles: [], leadTeams: [], emailNotificationsEnabled: false,
};
const empty = { roles: [], teams: [], branches: [], people: [] };
const change = { userId: 'officer', from: 'CA', to: 'NV' };
const { db } = mocks;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.authorize.mockResolvedValue({ editor: true, id: 'editor' });
  mocks.aliases.mockResolvedValue(new Map());
  db.$transaction.mockImplementation(fn => fn(db));
  db.user.findMany.mockResolvedValue([officer, manager, processor]);
  db.mediaBranchMember.findMany.mockResolvedValue([
    { userId: officer.id, branch: 'CA' }, { userId: processor.id, branch: 'NV' },
  ]);
  db.mediaBranchMember.createMany.mockResolvedValue({ count: 1 });
  db.mediaBranchMember.deleteMany.mockResolvedValue({ count: 1 });
});

describe('event audience', () => {
  it('unions additional roles, teams including managers, branches and people without repeated invites', async () => {
    expect(await resolveMediaAudience({ ...empty, roles: ['ADMIN_III'] })).toEqual(['officer']);
    expect(await resolveMediaAudience({ ...empty, teams: ['team-one'] })).toEqual(['manager', 'officer']);
    expect(await resolveMediaAudience({ ...empty, branches: ['NV'] })).toEqual(['processor']);
    expect(await resolveMediaAudience({ ...empty, people: ['manager'] })).toEqual(['manager']);
    expect(await resolveMediaAudience({
      roles: ['LOAN_OFFICER', 'ADMIN_III'], teams: ['team-one'], branches: ['CA', 'NV'], people: ['manager'],
    })).toEqual(['manager', 'officer', 'processor']);
    expect(mocks.aliases).not.toHaveBeenCalled();
    expect(db.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { active: true }, select: expect.objectContaining({
        leadTeams: expect.objectContaining({ where: { team: { active: true } } }),
        managedLeadTeams: expect.objectContaining({ where: { team: { active: true } } }),
      }),
    }));
  });

  it('does not resolve an empty audience to bulk mail and rejects malformed or stale selections', async () => {
    expect(await resolveMediaAudience(empty)).toEqual([]);
    expect(db.user.findMany).not.toHaveBeenCalled();
    for (const invalid of [
      null, {}, { ...empty, all: true }, { ...empty, roles: 'MEDIA' },
      { ...empty, people: ['a', 'a'] }, { ...empty, branches: [null] }, { ...empty, people: ['a@b.org'] },
    ]) expect(validMediaAudience(invalid)).toBe(false);
    for (const invalid of [
      { roles: ['ONBOARDING'] }, { people: ['missing'] }, { teams: ['inactive'] }, { branches: ['WA'] },
    ]) await expect(resolveMediaAudience({ ...empty, roles: ['MANAGER'], ...invalid })).rejects.toThrow(MediaAudienceError);
  });

  it('keeps the directory private and exposes only contact eligibility for the preview', async () => {
    const res = await read();
    expect(res.headers.get('cache-control')).toContain('no-store');
    const roster = await res.json();
    expect(JSON.stringify(roster)).not.toMatch(/@|emailNotificationsEnabled/);
    expect(roster.people).toEqual([
      { id: officer.id, name: officer.name, roles: officer.roles, branch: 'CA', teams: [team.team], canEmail: true },
      { id: manager.id, name: manager.name, roles: ['MANAGER'], branch: null, teams: [team.team], canEmail: false },
      { id: processor.id, name: processor.name, roles: ['PROCESSOR_JR'], branch: 'NV', teams: [], canEmail: false },
    ]);
    mocks.aliases.mockResolvedValueOnce(new Map([[manager.email, 'ctran@bisuhomeloans.com']]));
    expect((await (await read()).json()).people[1].canEmail).toBe(true);
  });

  it('only previews and resolves the staff ID when a matching legacy onboarding account exists', async () => {
    const editor = { ...officer, id: 'editor', roles: [...officer.roles, 'MEDIA'] };
    const legacy = {
      ...officer, id: 'legacy', email: 'arivera@federalfirstlending.com', role: 'ONBOARDING', roles: ['ONBOARDING'],
    };
    db.user.findMany.mockResolvedValue([legacy, editor]);
    const { people } = await (await read()).json();
    expect(people).toEqual([expect.objectContaining({ id: 'editor', name: editor.name, canEmail: true })]);
    expect(mocks.aliases).toHaveBeenCalledWith([editor]);
    expect(await resolveMediaAudience({ ...empty, roles: ['LOAN_OFFICER'] })).toEqual(['editor']);
    expect(await resolveMediaAudience({ ...empty, people: ['editor'] })).toEqual(['editor']);
    await expect(resolveMediaAudience({ ...empty, people: ['legacy'] })).rejects.toThrow(MediaAudienceError);
    expect((await save([{ userId: 'legacy', from: null, to: 'CA' }])).status).toBe(409);
  });

  it('excludes inactive, non-staff, shared and ambiguous addresses', async () => {
    db.user.findMany.mockResolvedValue([
      officer, { ...officer, id: 'duplicate', email: 'arivera@federalfirstlending.com' },
      { ...manager, active: false }, { ...processor, role: 'ONBOARDING' },
      { ...officer, email: 'noreply@bisuhomeloans.com' },
    ]);
    expect((await (await read()).json()).people).toEqual([]);
    for (const email of ['admin', 'service', 'shared.info', 'media', 'test123', 'no-reply', 'billing', 'arivera+demo']) {
      expect(eligibleMediaMailbox({ ...officer, email: email + '@bisuhomeloans.com' })).toBeNull();
    }
    expect(eligibleMediaMailbox({ ...officer, email: 'arivera@other.com' })).toBeNull();
    expect(eligibleMediaMailbox({ ...officer, name: 'Test User' })).toBeNull();
  });
});

describe('branch management', () => {
  it('enforces editor access on both routes, origin and JSON on writes', async () => {
    mocks.authorize.mockResolvedValueOnce(NextResponse.json({}, { status: 401 }));
    expect((await read()).status).toBe(401);
    mocks.authorize.mockResolvedValueOnce({ editor: false }).mockResolvedValueOnce({ editor: false });
    expect((await read()).status).toBe(403);
    expect((await save([change])).status).toBe(403);
    expect((await save([change], 'https://other.test')).status).toBe(403);
    expect((await save([change], origin, 'text/plain')).status).toBe(415);
    expect(db.user.findMany).not.toHaveBeenCalled();
  });

  it('accepts explicit moves and removals, and never changes portal roles', async () => {
    const response = await save([change, { userId: 'processor', from: 'NV', to: null },
      { userId: 'manager', from: null, to: 'CA' }]);
    // A conflict rolls back the whole batch even if just one count is short.
    expect(response.status).toBe(409);
    expect(db.mediaBranchMember.createMany).not.toHaveBeenCalled();
    db.mediaBranchMember.deleteMany.mockResolvedValue({ count: 2 });
    db.mediaBranchMember.createMany.mockResolvedValue({ count: 2 });
    expect((await save([change, { userId: 'processor', from: 'NV', to: null },
      { userId: 'manager', from: null, to: 'CA' }])).status).toBe(200);
    expect(db.mediaBranchMember.createMany).toHaveBeenCalledWith({
      data: [{ userId: 'officer', branch: 'NV' }, { userId: 'manager', branch: 'CA' }], skipDuplicates: true,
    });
  });

  it('rejects malformed changes, concurrent edits and unknown accounts', async () => {
    for (const invalid of [null, [], [change, change], [{ ...change, to: 'ZZ' }], [{ ...change, from: undefined }]]) {
      expect((await save(invalid)).status).toBe(400);
    }
    expect((await save([{ ...change, from: null }])).status).toBe(409);
    expect((await save([{ ...change, userId: 'inactive', from: null }])).status).toBe(409);
    expect(db.mediaBranchMember.deleteMany).not.toHaveBeenCalled();
    expect(db.mediaBranchMember.createMany).not.toHaveBeenCalled();
    db.mediaBranchMember.createMany.mockResolvedValue({ count: 0 });
    expect((await save([change])).status).toBe(409);
  });
});
