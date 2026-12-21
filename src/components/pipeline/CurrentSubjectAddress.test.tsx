import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProcessingWorkspaceDetails } from './ProcessingWorkspaceViews';

// Run the hook's actual effect and cleanup under controlled tab visibility.
const state = vi.hoisted(() => ({
  reply: null as unknown,
  request: { current: null as unknown },
  effect: () => undefined as void | (() => void),
}));
vi.mock('react', async () => ({
  ...await vi.importActual<typeof import('react')>('react'),
  useRef: () => state.request,
  useState: () => [state.reply, (value: unknown) => { state.reply = value; }],
  useEffect: (effect: typeof state.effect) => { state.effect = effect; },
}));
import { CurrentSubjectAddress, needsProcessingStreet, useCurrentSubjectAddress } from './CurrentSubjectAddress';

const documentStub = Object.assign(new EventTarget(), { visibilityState: 'visible' });
type Reader = (id: string) => Promise<string | null>;
function Probe({ read, id, visible }: { read: Reader; id: string | null; visible: boolean }) {
  const result = useCurrentSubjectAddress(read, id, ['one officer'], visible);
  return <CurrentSubjectAddress lookup={result} fallback="Address not supplied" />;
}
let cleanup: void | (() => void);
function show(read: Reader, id: string | null, visible = true) {
  cleanup?.();
  const html = renderToStaticMarkup(<Probe read={read} id={id} visible={visible} />);
  cleanup = state.effect();
  return html;
}
beforeEach(() => {
  state.reply = null;
  state.request.current = null;
  documentStub.visibilityState = 'visible';
  vi.stubGlobal('document', documentStub);
});
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.unstubAllGlobals();
});

describe('on-demand subject property', () => {
  it('skips closed, hidden and ineligible views, and only reads once on reactivation', async () => {
    const read = vi.fn(async () => '12 Sample Street');
    show(read, null);
    show(read, 'a', false);
    documentStub.visibilityState = 'hidden';
    show(read, 'a');
    expect(read).not.toHaveBeenCalled();
    documentStub.visibilityState = 'visible';
    documentStub.dispatchEvent(new Event('visibilitychange'));
    show(read, 'a', false);
    expect(show(read, 'a')).toContain('Checking Arive');
    await Promise.resolve();
    await Promise.resolve();
    const html = show(read, 'a');
    expect(html).toContain('12 Sample Street');
    expect(html).toContain('Verified via Arive');
    expect(html).toContain('role="status"');
    expect(read).toHaveBeenCalledExactlyOnceWith('a');
    expect(show(read, 'b', false)).not.toContain('12 Sample Street');
  });

  it('never renders a late reply for another file and silently preserves the fallback on failure', async () => {
    let finish!: (value: string) => void;
    const first = new Promise<string>(resolve => { finish = resolve; });
    const read = (id: string) => id === 'a' ? first : Promise.reject(new Error('Private reason'));
    show(read, 'a');
    show(read, 'b');
    await Promise.resolve();
    await Promise.resolve();
    finish('Wrong borrower');
    await first;
    await Promise.resolve();
    const html = show(read, 'b');
    expect(html).toContain('Address not supplied');
    expect(html).not.toMatch(/Wrong borrower|Verified via Arive|Private reason|Checking Arive/);
  });

  it('recognizes a state-only display and preserves real submitted streets, Pilot values and TBD', () => {
    const file = {
      processing: { sheet: 'PIPELINE', pipelineStatus: 'SUBBED_TO_UW' },
      property: { address: 'CA', state: 'CA' },
    };
    const check = (data: object) => needsProcessingStreet(data as ProcessingWorkspaceDetails);
    expect(check(file)).toBe(true);
    expect(check({ ...file, property: { address: 'Suite 5, Sample, CA 90001', unit: 'Suite 5', city: 'Sample', state: 'CA', zip: '90001' } })).toBe(true);
    expect(check({ ...file, property: { address: '15 Sample Way' } })).toBe(false);
    expect(check({ ...file, property: { street: '15 Sample Way' } })).toBe(false);
    expect(check({ ...file, ariveApplication: { property: { addressTbd: true } } })).toBe(false);
    expect(check({ ...file, ariveApplication: { property: { street: '23 Pilot Lane' } } })).toBe(false);
    expect(check({ ...file, processing: { sheet: 'FUNDING' } })).toBe(false);
    expect(check({ ...file, processing: { pipelineStatus: 'FUNDED' } })).toBe(false);
  });
});
