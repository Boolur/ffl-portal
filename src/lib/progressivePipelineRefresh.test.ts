import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkPipelineReadScope, createPipelineRevisionPoll, createProgressivePipelineRefresh } from './progressivePipelineRefresh';
import { appendPipelineRows, orderPipelineRows } from './processingPipelinePagination';

function deferred<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { resolve, promise };
}
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
type Row = { id: string; value?: string };
function setup(onSlowChange?: (slow: boolean) => void) {
  const loadInitial = vi.fn(async (view: string) => ({ success: true as const, rows: [{ id: view }], total: 1, remainingIds: [] as string[] }));
  const loadMore = vi.fn(async (ids: string[]) => ({ success: true as const, rows: ids.map((id) => ({ id })) }));
  const callbacks = { onStart: vi.fn(), onPage: vi.fn(), onFailure: vi.fn(), onError: vi.fn(), onIdle: vi.fn() };
  const loader = createProgressivePipelineRefresh<string, Row>({ loadInitial, loadMore, onSlowChange, ...callbacks });
  return { loader, loadInitial, loadMore, ...callbacks };
}
afterEach(() => vi.useRealTimers());

describe('Pilot grid polling', () => {
  it('rejects role and mode changes for both initial and continuation reads', () => {
    const result = { success: true as const, viewerId: 'first', role: 'ADMIN', pilotMode: true, rows: [{ id: 'private' }] };
    expect(checkPipelineReadScope(result, result)).toBe(result);
    for (const scope of [{ ...result, pilotMode: false }, { ...result, role: 'LO' }, { ...result, viewerId: 'second' }]) {
      const denied = checkPipelineReadScope(result, scope);
      expect(denied.success).toBe(false);
      expect(denied).not.toHaveProperty('rows');
    }
  });

  it('skips busy ticks, avoids a duplicate initial refresh and compares against completed reads only', async () => {
    const onChecked = vi.fn();
    let view: object | null = null;
    let loaded = '11';
    let revision = '11';
    const read = vi.fn(async () => ({ success: true as const, collecting: true, revision }));
    const poll = createPipelineRevisionPoll({ idleView: () => view, read, loadedRevision: () => loaded, onChecked, onAccessChanged: vi.fn() });
    await poll.check();
    expect(read).not.toHaveBeenCalled();
    view = {};
    await poll.check();
    expect(onChecked).toHaveBeenLastCalledWith(true, false);
    revision = '12';
    await poll.check();
    expect(onChecked).toHaveBeenLastCalledWith(true, true);
    // A failed refresh leaves the previous completed revision in place for retry.
    await poll.check();
    expect(onChecked).toHaveBeenLastCalledWith(true, true);
    loaded = '12';
    await poll.check();
    expect(onChecked).toHaveBeenLastCalledWith(true, false);
  });

  it('ignores a check that overlaps a new sheet, an edit, or a role reset', async () => {
    let view: object | null = {};
    const read = vi.fn(async () => ({ success: true as const, collecting: true, revision: '22' }));
    const onChecked = vi.fn();
    const poll = createPipelineRevisionPoll({ idleView: () => view, read, loadedRevision: () => '21', onChecked, onAccessChanged: vi.fn() });
    const first = poll.check();
    void poll.check();
    view = {};
    await first;
    expect(read).toHaveBeenCalledOnce();
    const second = poll.check();
    view = null;
    await second;
    view = {};
    const third = poll.check();
    poll.dispose();
    await third;
    expect(onChecked).not.toHaveBeenCalled();
  });
});

describe('progressive pipeline loading', () => {
  it('waits for a slow previous sheet without dropping the latest Fundings filters or stacking actions', async () => {
    vi.useFakeTimers();
    const slow = vi.fn();
    const s = setup(slow);
    const old = deferred<{ success: true; rows: Row[] }>();
    s.loadMore.mockReturnValueOnce(old.promise);
    s.loader.resume('Pipeline', Array.from({ length: 130 }, (_, i) => String(i)));
    s.loader.request('Fundings');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(slow).toHaveBeenCalledExactlyOnceWith(true);
    expect(s.onError).not.toHaveBeenCalled();
    expect(s.onIdle).not.toHaveBeenCalled();
    expect(s.loader.isBusy()).toBe(true);
    s.loader.request('Fundings, current month');
    expect(s.loadInitial).not.toHaveBeenCalled();
    old.resolve({ success: true, rows: [{ id: 'wrong sheet' }] });
    await flush();
    expect(slow.mock.calls).toEqual([[true], [false]]);
    expect(s.loadMore).toHaveBeenCalledOnce();
    expect(s.loadInitial).toHaveBeenCalledExactlyOnceWith('Fundings, current month');
    expect(s.onPage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ rows: [{ id: 'Fundings, current month' }] }));
    expect(s.loader.isBusy()).toBe(false);
  });

  it('accepts a slow current page, including its manifest revision, and supports retry on a subsequent failure', async () => {
    vi.useFakeTimers();
    const s = setup(vi.fn());
    const pending = deferred<{ success: true; rows: Row[]; total: number; remainingIds: string[]; pilotRevision: string }>();
    s.loadInitial.mockReturnValueOnce(pending.promise);
    s.loader.request('fundings');
    await vi.advanceTimersByTimeAsync(22_000);
    pending.resolve({ success: true, rows: [{ id: 'first' }], total: 2, remainingIds: ['next'], pilotRevision: '12' });
    await flush();
    expect(s.onPage).toHaveBeenNthCalledWith(1, expect.objectContaining({ pilotRevision: '12', remaining: 1 }));
    expect(s.onPage).toHaveBeenNthCalledWith(2, expect.objectContaining({ rows: [{ id: 'next' }], remaining: 0 }));
    s.loadInitial.mockRejectedValueOnce(new Error('Network error'));
    s.loader.request('fundings');
    await flush();
    expect(s.onError).toHaveBeenCalledExactlyOnceWith(false);
    s.loader.request('fundings');
    await flush();
    expect(s.onPage).toHaveBeenCalledTimes(3);
    expect(s.loader.isBusy()).toBe(false);
  });

  it('discards the old role’s slow response and queued requests after unmount', async () => {
    vi.useFakeTimers();
    const slow = vi.fn();
    const s = setup(slow);
    const pending = deferred<{ success: true; rows: Row[] }>();
    s.loadMore.mockReturnValueOnce(pending.promise);
    s.loader.resume('old role', ['late']);
    await vi.advanceTimersByTimeAsync(20_000);
    s.loader.request('old role search');
    s.loader.dispose();
    pending.resolve({ success: true, rows: [{ id: 'late' }] });
    await flush();
    expect(slow).toHaveBeenCalledExactlyOnceWith(true);
    expect(s.loadInitial).not.toHaveBeenCalled();
    expect(s.onPage).not.toHaveBeenCalled();
    expect(s.onIdle).not.toHaveBeenCalled();
  });

  it('loads every remaining row in bounded batches while preserving result order', async () => {
    const s = setup();
    const ids = Array.from({ length: 251 }, (_, i) => `row-${i}`);
    s.loader.resume('pipeline', ids);
    await flush(); await flush();
    expect(s.loadMore.mock.calls.map(([batch]) => batch.length)).toEqual([100, 100, 51]);
    expect(s.onPage.mock.calls.flatMap(([page]) => page.rows.map((row: Row) => row.id))).toEqual(ids);
    expect(s.onPage.mock.calls.map(([page]) => page.remaining)).toEqual([151, 51, 0]);
    expect(s.onStart).not.toHaveBeenCalled();
    expect(s.loader.isBusy()).toBe(false);
  });

  it('prioritizes the latest search and discards any pending old-view chunk', async () => {
    const s = setup();
    const pending = deferred<{ success: true; rows: Row[] }>();
    s.loadMore.mockReturnValueOnce(pending.promise);
    s.loader.resume('old view', Array.from({ length: 201 }, (_, i) => String(i)));
    s.loader.request('borrower a');
    s.loader.request('borrower ab');
    pending.resolve({ success: true, rows: [{ id: 'stale' }] });
    await flush();
    expect(s.loadMore).toHaveBeenCalledTimes(1);
    expect(s.loadInitial).toHaveBeenCalledExactlyOnceWith('borrower ab');
    expect(s.onPage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ rows: [{ id: 'borrower ab' }], append: false, remaining: 0 }));
  });

  it('reports inaccessible or deleted continuation rows so totals remain honest', async () => {
    const s = setup();
    s.loadMore.mockResolvedValueOnce({ success: true, rows: [{ id: 'still-visible' }] });
    s.loader.resume('pipeline', ['removed', 'still-visible']);
    await flush();
    expect(s.onPage).toHaveBeenCalledWith(expect.objectContaining({ removed: 1, remaining: 0 }));
  });

  it('retains the 20-second stop guard and does not append late responses', async () => {
    vi.useFakeTimers();
    const s = setup();
    const pending = deferred<{ success: true; rows: Row[] }>();
    s.loadMore.mockReturnValueOnce(pending.promise);
    s.loader.resume('pipeline', ['late']);
    await vi.advanceTimersByTimeAsync(20_000);
    s.loader.request('new search');
    pending.resolve({ success: true, rows: [{ id: 'late' }] });
    await flush();
    expect(s.onError).toHaveBeenCalledExactlyOnceWith(true);
    expect(s.onPage).not.toHaveBeenCalled();
    expect(s.loadInitial).not.toHaveBeenCalled();
    expect(s.onStart).not.toHaveBeenCalled();
  });

  it('stops remaining chunks on an authorization failure and permits a fresh search', async () => {
    const onFailure = vi.fn();
    const onPage = vi.fn();
    const loadMore = vi.fn(async () => ({ success: false as const, error: 'Not authorized.' }));
    const loadInitial = vi.fn(async () => ({ success: true as const, rows: [], total: 0, remainingIds: [] }));
    const loader = createProgressivePipelineRefresh<string, Row>({
      loadMore, loadInitial, onFailure, onPage, onStart: vi.fn(), onError: vi.fn(), onIdle: vi.fn(),
    });
    loader.resume('pipeline', Array.from({ length: 201 }, (_, i) => String(i)));
    await flush();
    expect(loadMore).toHaveBeenCalledOnce();
    expect(onFailure).toHaveBeenCalledExactlyOnceWith('Not authorized.');
    loader.request('new search');
    await flush();
    expect(loadInitial).toHaveBeenCalledOnce();
    expect(onPage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ rows: [], append: false, remaining: 0 }));
  });

  it('keeps global manifest ordering and never overwrites an edited visible row', () => {
    expect(orderPipelineRows(['c', 'b', 'a'], [{ id: 'a' }, { id: 'c' }])).toEqual([{ id: 'c' }, { id: 'a' }]);
    expect(appendPipelineRows([{ id: 'a', value: 'edited' }], [{ id: 'a', value: 'stale' }, { id: 'b' }, { id: 'b' }])).toEqual([{ id: 'a', value: 'edited' }, { id: 'b' }]);
  });

  it('discards a background response when editing starts, without requesting more chunks', async () => {
    const loadInitial = vi.fn(async () => ({ success: true as const, rows: [{ id: 'first' }], total: 2, remainingIds: ['next'] }));
    const loadMore = vi.fn(async () => ({ success: true as const, rows: [{ id: 'next' }] }));
    const onPage = vi.fn(() => false);
    const loader = createProgressivePipelineRefresh<string, Row>({ loadInitial, loadMore, onPage, onStart: vi.fn(), onFailure: vi.fn(), onError: vi.fn(), onIdle: vi.fn() });
    loader.request('pipeline');
    await flush();
    expect(onPage).toHaveBeenCalledOnce();
    expect(loadMore).not.toHaveBeenCalled();
    expect(loader.isBusy()).toBe(false);
  });

  it('resumes saved current-view progress after hiding instead of appending the old in-flight response', async () => {
    const s = setup();
    const pending = deferred<{ success: true; rows: Row[] }>();
    s.loadMore.mockReturnValueOnce(pending.promise);
    s.loader.resume('searched view', ['next']);
    s.loader.dispose();
    pending.resolve({ success: true, rows: [{ id: 'old response' }] });
    await flush();
    expect(s.onPage).not.toHaveBeenCalled();
    const resumed = setup();
    resumed.loader.resume('searched view', ['next']);
    await flush();
    expect(resumed.loadInitial).not.toHaveBeenCalled();
    expect(resumed.onPage).toHaveBeenCalledWith(expect.objectContaining({ view: 'searched view', rows: [{ id: 'next' }], remainingIds: [] }));
  });
});
