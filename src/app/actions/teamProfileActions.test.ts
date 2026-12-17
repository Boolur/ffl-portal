import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getTeamProfileDetails } from './teamProfileActions';
import { staffDirectoryWhere } from '../../lib/teamAccess';

const f = vi.hoisted(() => ({
  actor: vi.fn(), roster: vi.fn(), profiles: vi.fn(), details: vi.fn(), published: vi.fn(), office: vi.fn(),
}));
vi.mock('../../lib/directoryActor', () => ({ getDirectoryActor: f.actor }));
vi.mock('../../lib/prisma', () => ({ prisma: {
  user: { findMany:f.roster }, websiteLoanOfficerProfile: { findFirst:f.published },
} }));
vi.mock('../../lib/teamProfiles', () => ({ loadTeamProfiles: f.profiles }));
vi.mock('../../lib/bisuProfileDetails', () => ({ fetchBisuProfileDetails: f.details }));
vi.mock('../../lib/teamOfficePhones', () => ({ getTeamOfficePhone: f.office }));

const email = 'officer@bisuhomeloans.com';
const member = { name:'Test Officer', email, role:'LOAN_OFFICER' };
const profileUrl = 'https://www.bisuhomeloans.com/officer/test-officer';

describe('Team profile popup', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    f.actor.mockResolvedValue({ role:'LOAN_OFFICER' });
    f.roster.mockResolvedValue([member]);
    f.profiles.mockResolvedValue({ [email]:{ name:member.name, email, profileUrl } });
    f.published.mockResolvedValue(null);
    f.details.mockResolvedValue({});
    f.office.mockResolvedValue('2025550147');
  });
  it('requires an eligible viewer and an exact visible contact before any enrichment', async () => {
    f.actor.mockResolvedValueOnce(null);
    expect(await getTeamProfileDetails(email)).toEqual({});
    expect(f.roster).not.toHaveBeenCalled();
    expect(await getTeamProfileDetails('hidden@bisuhomeloans.com')).toEqual({});
    expect(f.roster.mock.calls[0][0].where).toEqual(staffDirectoryWhere);
    expect(f.profiles).not.toHaveBeenCalled();
    expect(f.office).not.toHaveBeenCalled();
  });
  it('uses the published direct line and supplements it only from the same active published record', async () => {
    f.details.mockResolvedValue({ phone:'2025550151', nmls:'12345' });
    f.published.mockResolvedValue({ phone:'2025550152', nmls:'45678', languages:['English'],
      licensedStates:['CA'], specialties:[], city:null });
    expect(await getTeamProfileDetails(email)).toEqual({
      phone:'2025550151', nmls:'12345', languages:['English'], licensedStates:['CA'],
    });
    expect(f.published.mock.calls[0][0].where).toMatchObject({ slug:'test-officer', publishedAt:{not:null}, user:{email,active:true} });
    expect(f.office).not.toHaveBeenCalled();
  });
  it('prefers a verified office number to the shared company number or no profile', async () => {
    f.details.mockResolvedValue({ phone:'8555173388' });
    expect((await getTeamProfileDetails(email)).phone).toBe('2025550147');
    f.profiles.mockResolvedValue({});
    expect(await getTeamProfileDetails(email)).toEqual({ phone:'2025550147' });
    expect(f.office).toHaveBeenCalledWith(email);
    expect(f.details).toHaveBeenCalledTimes(1);
  });
});
