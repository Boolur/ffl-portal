import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import { getMemberDetails, getTeamMembers, reassignLoans } from '../actions/teamActions';
import { directoryRoles } from '../../lib/teamAccess';
import TeamPage from './page';
import { initializeTeamPortraits } from '../actions/teamPortraitActions';

const db = vi.hoisted(() => ({
  session: vi.fn(), account: vi.fn(), list: vi.fn(), loans: vi.fn(), tasks: vi.fn(), update: vi.fn(), profiles: vi.fn(),
}));
vi.mock('../../lib/teamProfiles', () => ({ loadTeamProfiles: db.profiles, importLimit: 950_000, importTeamContacts: vi.fn() }));
vi.mock('../actions/teamProfileActions', () => ({ getTeamProfileDetails: vi.fn() }));
vi.mock('../../lib/teamOfficePhones', () => ({ hasTeamOfficePhones: async () => true }));
vi.mock('../../components/admin/TeamOfficePhoneSetup', () => ({ TeamOfficePhoneSetup: () => null }));
vi.mock('next-auth', () => ({ getServerSession: db.session }));
vi.mock('next/navigation', () => ({ redirect: () => { throw Error('redirect'); } }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/prisma', () => ({ prisma: {
  user: { findUnique: db.account, findMany: db.list },
  loan: { findMany: db.loans, updateMany: db.update }, task: { findMany: db.tasks },
} }));
vi.mock('@/lib/adminTiers', async () => import('../../lib/adminTiers'));
vi.mock('@/lib/teamAccess', async () => import('../../lib/teamAccess'));
vi.mock('@/lib/directoryActor', async () => import('../../lib/directoryActor'));
vi.mock('@/lib/roleLabels', async () => import('../../lib/roleLabels'));
vi.mock('@/app/actions/teamActions', async () => import('../actions/teamActions'));
vi.mock('@/components/layout/DashboardShell', () => ({ DashboardShell: ({children}: {children: React.ReactNode}) => children }));
vi.mock('@/components/admin/TeamDirectory', async () => import('../../components/admin/TeamDirectory'));
vi.mock('@/components/admin/TeamManagement', () => ({ TeamManagement: () => <div>Account Controls</div> }));

function signIn(role: UserRole, roles = [role], active = true) {
  db.session.mockResolvedValue({user:{ id:'staff', role: roles[0], activeRole: role, roles }});
  db.account.mockResolvedValue({ active, role: roles[0], roles });
}

const contact = { name: 'Sample Member', email: 'sample@example.test', role: UserRole.LOAN_OFFICER };
const hiddenRoles = ['ADMIN', 'ADMIN_I', 'ADMIN_II', 'ADMIN_III', 'DISCLOSURE_SPECIALIST'];
const staffWhere = {
  active: true,
  role: { in: ['MANAGER', 'LOAN_OFFICER', 'LOA', 'PROCESSOR_JR', 'PROCESSOR_SR', 'PROCESSING_MANAGER', 'MEDIA'] },
};
describe('Team access', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    db.profiles.mockResolvedValue({});
    vi.stubEnv('BISU_MEDIA_ENABLED', undefined);
    db.list.mockResolvedValue([contact]);
  });
  it.each(['LOAN_OFFICER','LOA','MANAGER','PROCESSOR_JR','PROCESSOR_SR','PROCESSING_MANAGER',
    'DISCLOSURE_SPECIALIST','ADMIN_I','ADMIN_II','MEDIA'] as UserRole[])('limits active %s to contact fields', async role => {
    signIn(role, [UserRole.ADMIN_III,role]);
    const page = renderToStaticMarkup(await TeamPage());
    expect(page).toContain('Sample Member');
    expect(page).toContain('Loan Officer');
    expect(page).toContain('sample@example.test');
    expect(page).not.toMatch(/Account Controls|Filter by status|Loans|Tasks|Delete|Reassign/);
    expect(db.list.mock.calls[0][0].select).toEqual({ name:true, email:true, role:true });
    expect(db.list.mock.calls[0][0].where).toEqual(staffWhere);
    expect(await getTeamMembers()).toEqual([]);
    expect(await getMemberDetails('other')).toBeNull();
    expect((await reassignLoans('other','staff')).success).toBe(false);
    expect(db.account).toHaveBeenCalledTimes(4);
    expect(db.list).toHaveBeenCalledTimes(1);
    expect(db.loans).not.toHaveBeenCalled();
    expect(db.tasks).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
    expect(db.profiles).toHaveBeenCalledWith([contact], role === 'MEDIA');
  });
  it('filters the management roster and member lookup without removing dual-role officer cards', async () => {
    signIn('ADMIN_III');
    db.list.mockResolvedValue([{ ...contact, id:'member', roles:['LOAN_OFFICER','ADMIN_III'],
      active:true, _count:{loansAsLO:0,assignedTasks:0} }]);
    expect(await getTeamMembers()).toMatchObject([{ ...contact, canReceiveLoans:true }]);
    expect(db.list.mock.calls[0][0].where).toEqual({ role: { notIn: hiddenRoles } });
    db.account.mockResolvedValueOnce({ active:true, role:'ADMIN_III', roles:[] }).mockResolvedValueOnce(null);
    expect(await getMemberDetails('hidden')).toBeNull();
    expect(db.account.mock.calls.at(-1)?.[0].where).toEqual({ id:'hidden', role:{ notIn:hiddenRoles } });
    expect(db.loans).not.toHaveBeenCalled();
    expect(db.tasks).not.toHaveBeenCalled();
  });
  it('uses the same visible staff roles for portrait imports', async () => {
    vi.stubEnv('PILOT_VIEW_ENABLED','true');
    try {
      signIn('ADMIN_III');
      db.account.mockResolvedValue({ active:true, role:'ADMIN_III', roles:[], pilotViewEnabled:true });
      const form = new FormData();
      form.set('directory', new File(['[]'], 'directory.json'));
      await initializeTeamPortraits(form);
      expect(db.list.mock.calls[0][0].where).toEqual(staffWhere);
    } finally { vi.unstubAllEnvs(); }
  });
  it('keeps the initial portrait import restricted to opted-in Team administrators', async () => {
    vi.stubEnv('PILOT_VIEW_ENABLED','true');
    try {
      for (const role of [UserRole.ADMIN_II,UserRole.MEDIA,UserRole.MANAGER,UserRole.ADMIN_III]) {
        signIn(role);
        db.account.mockResolvedValue({ id:'staff', role, roles:[role], active:true, pilotViewEnabled:role !== UserRole.ADMIN_III });
        expect((await initializeTeamPortraits(new FormData())).error).toContain('access required');
      }
      expect(db.list).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });
  it('shares public details but only loads portraits for a selected role with its pilot switch on', async () => {
    vi.stubEnv('PILOT_VIEW_ENABLED','true');
    try {
      signIn('MANAGER',['MANAGER','LOAN_OFFICER']);
      db.account.mockResolvedValue({ id: 'staff', role: 'MANAGER', roles:['MANAGER','LOAN_OFFICER'], active:true, pilotViewEnabled:true, loanOfficerPilotEnabled:false });
      expect(renderToStaticMarkup(await TeamPage())).toContain('team-portraits');
      expect(db.profiles).toHaveBeenCalledWith([contact], true);
      db.session.mockResolvedValue({ user:{ id:'staff', role:'MANAGER', activeRole:'LOAN_OFFICER' } });
      expect(renderToStaticMarkup(await TeamPage())).not.toContain('team-portraits');
      expect(db.profiles).toHaveBeenLastCalledWith([contact], false);
    } finally { vi.unstubAllEnvs(); }
  });
  it('rejects signed out, inactive, revoked, and disabled accounts before reading any directory', async () => {
    db.session.mockResolvedValue(null);
    await expect(TeamPage()).rejects.toThrow('redirect');
    signIn('MEDIA',['MEDIA'],false);
    await expect(TeamPage()).rejects.toThrow('redirect');
    signIn('MEDIA');
    db.account.mockResolvedValue({ active:true,role:'MEDIA',roles:['LOAN_OFFICER'] });
    await expect(TeamPage()).rejects.toThrow('redirect');
    signIn('MEDIA');
    vi.stubEnv('BISU_MEDIA_ENABLED', 'false');
    try { await expect(TeamPage()).rejects.toThrow('redirect'); } finally { vi.unstubAllEnvs(); }
    expect(db.list).not.toHaveBeenCalled();
  });
  it.each(['ONBOARDING','VA','QC','VA_HOI','VA_TITLE','VA_PAYOFF','VA_APPRAISAL'] as UserRole[])('excludes %s', async role => {
    expect(directoryRoles).not.toContain(role);
    signIn(role);
    await expect(TeamPage()).rejects.toThrow('redirect');
    expect(db.list).not.toHaveBeenCalled();
  });
  it.each(['ADMIN_III','ADMIN'] as UserRole[])('retains management for %s', async role => {
    signIn(role);
    db.list.mockResolvedValue([{ ...contact, active:true, roles:[], id:'member', _count:{loansAsLO:2,assignedTasks:1} }]);
    expect(renderToStaticMarkup(await TeamPage())).toContain('Account Controls');
    expect(await getTeamMembers()).toMatchObject([{ loanCount:2, taskCount:1, canReceiveLoans:true }]);
    expect((await reassignLoans('a','a')).success).toBe(false);
    for (const dest of [{...contact,active:false,roles:[]},{active:true,role:'MEDIA',roles:['MEDIA']}]) {
      db.account.mockResolvedValueOnce({ active:true,role,roles:[] }).mockResolvedValueOnce(dest);
      expect((await reassignLoans('a','b')).success).toBe(false);
    }
    expect(db.update).not.toHaveBeenCalled();
    db.account.mockResolvedValueOnce({ active:true,role,roles:[] })
      .mockResolvedValueOnce({ active:true,role:'MANAGER',roles:['MANAGER','LOAN_OFFICER'] });
    expect((await reassignLoans('a','b')).success).toBe(true);
    expect(db.update).toHaveBeenCalledWith({ where:{loanOfficerId:'a'},data:{loanOfficerId:'b'} });
  });
});
