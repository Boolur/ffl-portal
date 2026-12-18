import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SUBMISSION_PILOT_LO_ID } from './submissionPilot';
import { tasksPilotEnabled } from './tasksPilot';

const findUnique = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('./prisma', () => ({ prisma: { user: { findUnique } } }));

const user = { id: 'multi', role: 'ADMIN_III', roles: ['ADMIN_III', 'LOAN_OFFICER'] };
const account = { ...user, active: true, pilotViewEnabled: true, loanOfficerPilotEnabled: false };

describe('Tasks Pilot switch', () => {
  beforeEach(() => {
    vi.stubEnv('PILOT_VIEW_ENABLED', 'true');
    findUnique.mockReset().mockResolvedValue(account);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('skips preference reads without an eligible active session role', async () => {
    for (const invalid of [null, undefined, {}, { id: 'none' }, { role: 'ADMIN_III' },
      { id: 'staff', role: 'LOAN_OFFICER' }, { ...user, roles: [] },
      { ...user, activeRole: 'MANAGER' }, { ...user, activeRole: 'LOA', roles: [...user.roles, 'LOA'] },
      { id: 'editor', role: 'MEDIA' }, { id: 'jr', role: 'PROCESSOR_JR' }]) {
      expect(await tasksPilotEnabled(invalid)).toBe(false);
    }
    vi.stubEnv('PILOT_VIEW_ENABLED', 'false');
    expect(await tasksPilotEnabled(user)).toBe(false);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('isolates leadership and officer switches and rechecks after a toggle', async () => {
    const asOfficer = { ...user, activeRole: 'LOAN_OFFICER' };
    expect(await tasksPilotEnabled(user)).toBe(true);
    expect(await tasksPilotEnabled(asOfficer)).toBe(false);
    findUnique.mockResolvedValue({ ...account, pilotViewEnabled: false, loanOfficerPilotEnabled: true });
    expect(await tasksPilotEnabled(user)).toBe(false);
    expect(await tasksPilotEnabled(asOfficer)).toBe(true);
    expect(findUnique).toHaveBeenCalledTimes(4);
    expect(findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: user.id } }));
  });

  it('honors the designated loan officer only with an explicit officer opt-in', async () => {
    const officer = { id: SUBMISSION_PILOT_LO_ID, role: 'LOAN_OFFICER' };
    const row = { ...account, ...officer, roles: [] };
    findUnique.mockResolvedValue(row);
    expect(await tasksPilotEnabled(officer)).toBe(false);
    findUnique.mockResolvedValue({ ...row, loanOfficerPilotEnabled: true });
    expect(await tasksPilotEnabled(officer)).toBe(true);
  });

  it('denies inactive, missing, mismatched, revoked, or unreadable accounts even with stale session flags', async () => {
    const stale = { ...user, pilotViewEnabled: true };
    for (const row of [null, { ...account, active: false }, { ...account, id: 'other' },
      { ...account, roles: ['LOAN_OFFICER'] }, { ...account, pilotViewEnabled: false }]) {
      findUnique.mockResolvedValueOnce(row);
      expect(await tasksPilotEnabled(stale)).toBe(false);
    }
    findUnique.mockResolvedValueOnce({ ...account, roles: ['LOAN_OFFICER'], loanOfficerPilotEnabled: true });
    expect(await tasksPilotEnabled({ ...user, activeRole: 'LOAN_OFFICER' })).toBe(false);
    findUnique.mockRejectedValueOnce(new Error('Preference store unavailable'));
    expect(await tasksPilotEnabled(stale)).toBe(false);
  });
});
