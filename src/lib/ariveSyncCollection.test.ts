import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/ariveCrypto', () => ({ decryptAriveCredentials: vi.fn() }));
import { collectAriveLoan } from './ariveSyncCollection';

function fixture() {
  const details = { id: 'synthetic', stage: 'A' };
  const read = vi.fn()
    .mockResolvedValueOnce(details)
    .mockResolvedValueOnce({ loanTrackers: [] })
    .mockResolvedValueOnce({ count: 101, loanNotes: Array.from({ length: 100 }, (_, id) => ({ id: String(id), text: 'Note' })) })
    .mockResolvedValueOnce({ count: 101, loanNotes: [{ id: '100', text: 'Note' }] })
    .mockResolvedValueOnce({ stage: 'A', id: 'synthetic' });
  const verify = vi.fn(() => 'verified');
  return { guid: 'synthetic', read, verify, sourceChanged: () => new Error('changed') };
}

describe('one complete Arive observation', () => {
  it('keeps the guarded session for all note pages and fences them with two matching reads', async () => {
    const input = fixture();
    const result = await collectAriveLoan(input);
    expect(result.identity).toBe('verified');
    expect(result.notes).toHaveLength(101);
    expect(input.verify).toHaveBeenCalledTimes(1);
    expect(input.read.mock.calls).toEqual([
      ['/loans/synthetic'], ['/loans/synthetic/trackers'],
      ['/loans/synthetic/notes?limit=100&offset=0'], ['/loans/synthetic/notes?limit=100&offset=100'],
      ['/loans/synthetic'],
    ]);
  });
  it('refuses private trackers and notes before verification', async () => {
    const input = fixture();
    input.verify.mockImplementation(() => { throw new Error('identity'); });
    await expect(collectAriveLoan(input)).rejects.toThrow('identity');
    expect(input.read).toHaveBeenCalledTimes(1);
  });
  it('does not return a partial snapshot on provider errors or a changed final read', async () => {
    const interrupted = fixture();
    interrupted.read.mockReset().mockResolvedValueOnce({}).mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('cooldown'));
    await expect(collectAriveLoan(interrupted)).rejects.toThrow('cooldown');
    expect(interrupted.read).toHaveBeenCalledTimes(3);
    const changed = fixture();
    changed.read.mockReset().mockResolvedValueOnce({}).mockResolvedValueOnce({})
      .mockResolvedValueOnce({ count: 0, loanNotes: [] }).mockResolvedValueOnce({ stage: 'B' });
    const recheck = vi.fn();
    await expect(collectAriveLoan({ ...changed, recheck })).rejects.toThrow('changed');
    expect(recheck).toHaveBeenCalledWith({ stage: 'B' });
  });
});
