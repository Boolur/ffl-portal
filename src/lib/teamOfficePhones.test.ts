import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeTeamOfficePhones } from '../app/actions/teamOfficePhoneActions';
import { getTeamOfficePhone, hasTeamOfficePhones } from './teamOfficePhones';
import { staffDirectoryWhere } from './teamAccess';

const db = vi.hoisted(() => ({
  actor: vi.fn(), list: vi.fn(), getBucket: vi.fn(), upload: vi.fn(), exists: vi.fn(), download: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('./directoryActor', () => ({ getDirectoryActor: db.actor }));
vi.mock('./prisma', () => ({ prisma: { user: { findMany: db.list } } }));
vi.mock('./supabaseAdmin', () => ({ getSupabaseAdmin: () => ({ storage: { getBucket: db.getBucket, from: () => db } }) }));

const email = 'sample@bisuhomeloans.com';
const other = 'second@bisuhomeloans.com';
const row = email + '\t2025550123';

describe('Private Team office lines', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    db.actor.mockResolvedValue({ role: 'ADMIN_III', uiPilot: false });
    db.list.mockResolvedValue([{ email }, { email: other }]);
    db.getBucket.mockResolvedValue({ data: { public: false } });
    db.upload.mockResolvedValue({ error: null });
  });
  it('checks the current administrative role before reading staff or storage', async () => {
    for (const role of [null, 'ADMIN_II', 'MEDIA', 'LOAN_OFFICER', 'DISCLOSURE_SPECIALIST']) {
      db.actor.mockResolvedValueOnce(role && { role });
      expect((await initializeTeamOfficePhones(row)).error).toContain('access required');
    }
    expect(db.list).not.toHaveBeenCalled();
    expect(db.getBucket).not.toHaveBeenCalled();
  });
  it('saves a single immutable file and returns only the selected number', async () => {
    expect(await initializeTeamOfficePhones(row + '\r\n' + other + '\t2025550124\n')).toEqual({ count: 2 });
    expect(db.list).toHaveBeenCalledWith({ where: staffDirectoryWhere, select: { email: true } });
    expect(db.getBucket).toHaveBeenCalledWith('bisu-team-portraits');
    expect(db.upload).toHaveBeenCalledOnce();
    expect(db.upload).toHaveBeenCalledWith('office-phones-v1.json', expect.any(Buffer),
      { contentType: 'application/json', upsert: false, cacheControl: '0' });
    db.exists.mockResolvedValue({ data: true });
    expect(await hasTeamOfficePhones()).toBe(true);
    db.download.mockResolvedValue({ data: new Blob([db.upload.mock.calls[0][1]]) });
    expect(await getTeamOfficePhone(email.toUpperCase())).toBe('2025550123');
    expect(await getTeamOfficePhone(other)).toBe('2025550124');
    expect(await getTeamOfficePhone('sample@federalfirstlending.com')).toBeUndefined();
    expect(await getTeamOfficePhone('another@bisuhomeloans.com')).toBeUndefined();
    db.upload.mockResolvedValue({ error: new Error('duplicate') });
    expect((await initializeTeamOfficePhones(row)).count).toBeUndefined();
  });
  it('rejects the whole set on any unmatched, invalid, repeated or ambiguous record', async () => {
    for (const line of [row.toUpperCase(), other + '\t2025550123', other + '\t20255501',
      'external@example.test\t2025550125', 'unknown@bisuhomeloans.com\t2025550125',
      other + '\t2025550125\textra', other + '\t(202) 555-0125']) {
      expect((await initializeTeamOfficePhones(row + '\n' + line)).error).toBeTruthy();
    }
    db.list.mockResolvedValue([{email}, {email:email.toUpperCase()}]);
    expect((await initializeTeamOfficePhones(row)).error).toContain('did not match');
    expect(db.upload).not.toHaveBeenCalled();
  });
  it('refuses a public bucket and unreadable or corrupt snapshots', async () => {
    db.getBucket.mockResolvedValueOnce({ data: { public: true } }).mockResolvedValueOnce({ data: null });
    expect((await initializeTeamOfficePhones(row)).error).toBeTruthy();
    expect(await getTeamOfficePhone(email)).toBeUndefined();
    expect(db.upload).not.toHaveBeenCalled();
    expect(db.download).not.toHaveBeenCalled();
    db.download.mockResolvedValue({ data: new Blob([JSON.stringify([[email, '2025550123'], [other, 'invalid']])]) });
    expect(await getTeamOfficePhone(email)).toBeUndefined();
  });
});
