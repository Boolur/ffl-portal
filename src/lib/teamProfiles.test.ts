import { beforeEach, describe, expect, it, vi } from 'vitest';
import { importTeamContacts, loadTeamProfiles } from './teamProfiles';

const store = vi.hoisted(() => ({
  getBucket: vi.fn(), createBucket: vi.fn(), upload: vi.fn(), download: vi.fn(), directory: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('./supabaseAdmin', () => ({ getSupabaseAdmin: () => ({ storage: { ...store, from: () => store } }) }));
const staff = vi.hoisted(() => vi.fn());
vi.mock('./bisuPublicDirectory', () => ({
  getBisuPublicDirectory: store.directory, getBisuStaffDirectory: staff, directoryName: (s:string) => s.trim().toLowerCase(),
}));

const member = { email: 'tester@bisuhomeloans.com', role: 'LOAN_OFFICER', name: 'Example Person' };
const legacy = { ...member, email: 'Tester@FederalFirstLending.com' };
const link = 'https://www.bisuhomeloans.com/officer/sample';
const bytes = Buffer.alloc(32);
bytes.write('RIFF');
bytes.writeUInt32LE(24, 4);
bytes.write('WEBPVP8 ', 8);
const item = { email: member.email, name: 'Example Person', webp: bytes.toString('base64') };
const snapshot = JSON.stringify([item]);
describe('Staff portrait privacy', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    staff.mockResolvedValue(new Map());
    store.getBucket.mockResolvedValue({ data: { public:false } });
    store.download.mockResolvedValue({ data: new Blob([snapshot]) });
    store.upload.mockResolvedValue({ error: null });
    store.directory.mockResolvedValue({ [member.email]: { profileUrl: link, photoUrl: 'https://www.bisuhomeloans.com/officers/tester.png' } });
  });
  it('limits the response to matched, active roles and preserves the portal key on a verified legacy address', async () => {
    expect(await loadTeamProfiles([legacy])).toEqual({
      [legacy.email.toLowerCase()]: { profileUrl: link, name: item.name, email: member.email,
        photoUrl: 'https://www.bisuhomeloans.com/officers/tester.png', fallbackPhotoUrl: 'data:image/webp;base64,' + item.webp },
    });
    expect(await loadTeamProfiles([])).toEqual({});
    expect(await loadTeamProfiles([{...member, active:false}])).toEqual({});
    expect(await loadTeamProfiles([{...member, role:'ONBOARDING'}])).toEqual({});
    expect(await loadTeamProfiles([{...member, email:'tester@example.test'}])).toEqual({});
    expect(await loadTeamProfiles([{...legacy, name:'Different Person'}])).toEqual({});
    expect(await loadTeamProfiles([legacy, member])).toEqual({});
  });
  it('uses a unique leadership title without losing the officer number or individual link', async () => {
    staff.mockResolvedValue(new Map([['example person', { name:member.name, title:'Partner', profileUrl:'https://www.bisuhomeloans.com/team#founders' }]]));
    store.directory.mockResolvedValue({ [member.email]: { name:member.name, title:'Originator', profileUrl:link, nmls:'12345' } });
    expect((await loadTeamProfiles([member], false))[member.email]).toEqual({
      email:member.email, name:member.name, title:'Partner', profileUrl:link, nmls:'12345',
    });
    expect(store.download).not.toHaveBeenCalled();
    const other = { ...member, email:'second@bisuhomeloans.com' };
    expect((await loadTeamProfiles([member, other], false))[member.email].title).toBe('Originator');
  });
  it('keeps a published link when private storage is unavailable and refuses a public destination', async () => {
    store.getBucket.mockResolvedValue({ data: { public:true } });
    expect((await loadTeamProfiles([member]))[member.email]).toEqual(expect.objectContaining({ profileUrl:link }));
    await expect(importTeamContacts([member], snapshot)).rejects.toThrow();
    expect(store.download).not.toHaveBeenCalled();
    expect(store.upload).not.toHaveBeenCalled();
  });
  it('ignores links in a snapshot and never returns a stored link when the website withdraws one', async () => {
    store.directory.mockResolvedValue({});
    store.download.mockResolvedValue({ data:new Blob([JSON.stringify([{ ...item, profileUrl: link }])]) });
    expect((await loadTeamProfiles([member]))[member.email]).not.toHaveProperty('profileUrl');
  });
  it('creates private storage once, excluding all unmatched contacts and fields', async () => {
    store.getBucket.mockResolvedValueOnce({ data:null });
    store.createBucket.mockResolvedValue({ error:null });
    expect(await importTeamContacts([member], JSON.stringify([{...item, extra: 'ignored'}, {...item, email: 'unknown@bisuhomeloans.com'}])))
      .toEqual({ contacts:1, portraits:1 });
    expect(store.createBucket).toHaveBeenCalledWith('bisu-team-portraits', expect.objectContaining({ public:false }));
    expect(store.upload.mock.calls[0][1].toString()).toEqual(JSON.stringify([{ name:item.name, email:item.email, webp:item.webp }]));
    expect(store.upload.mock.calls[0][2].upsert).toBe(false);
  });
  it('rejects invalid or duplicate portraits before attempting storage', async () => {
    for (const rows of [[item,item],[{ ...item, webp:'not an image' }],[{ ...item, email:'test@personal.example' }],[]]) {
      await expect(importTeamContacts([member],JSON.stringify(rows))).rejects.toThrow();
    }
    expect(store.upload).not.toHaveBeenCalled();
  });
});
