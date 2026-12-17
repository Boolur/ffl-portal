'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { MediaFeed, MediaCommand } from '@/lib/media';
import { MediaHub } from './MediaHub';

async function request(command?: MediaCommand): Promise<MediaFeed> {
  const result = await fetch('/api/media', {
    cache: 'no-store',
    method: command ? 'POST' : 'GET',
    headers: command ? { 'Content-Type': 'application/json' } : undefined,
    body: command ? JSON.stringify(command) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const data = await result.json().catch(() => null);
  if (result.status === 401 || result.status === 403 || result.status === 404) {
    throw new AccessError('This view is no longer available. Refresh the dashboard to check your role and Pilot setting.');
  }
  if (!result.ok || !Array.isArray(data?.items)) throw new Error(data?.error || 'Could not load the latest updates. Please try again.');
  return data;
}

class AccessError extends Error {}

export function PortalMedia({ editor = false }: { editor?: boolean }) {
  const [feed, setFeed] = useState<MediaFeed>();
  const [error, setError] = useState('');
  const requests = useRef({ version: 0 });
  const saving = useRef(false);
  const refresh = useCallback(async () => {
    if (saving.current || document.hidden || document.querySelector('dialog[open]')) return;
    const state = requests.current;
    const ticket = ++state.version;
    try {
      const result = await request();
      if (state.version === ticket) { setFeed(result); setError(''); }
    } catch (cause) {
      if (state.version !== ticket) return;
      if (cause instanceof AccessError) setFeed(undefined);
      setError(cause instanceof AccessError ? cause.message : 'Unable to refresh announcements.');
    }
  }, []);
  useEffect(() => {
    const state = requests.current;
    void refresh();
    const clock = window.setInterval(refresh, 90000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      state.version++;
      window.clearInterval(clock);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [refresh]);
  async function commit(command: MediaCommand) {
    if (saving.current) throw new Error('A change is still being saved.');
    requests.current.version++;
    saving.current = true;
    try {
      setFeed(await request(command));
      setError('');
    } catch (cause) {
      if (cause instanceof AccessError) {
        setFeed(undefined);
        setError(cause.message);
      }
      throw cause;
    } finally {
      saving.current = false;
    }
  }
  return <>
    {error && <p role="alert" className="text-sm text-slate-600">{error} <button type="button" className="text-blue-600 underline" onClick={refresh}>Retry</button></p>}
    {feed ? <MediaHub items={feed.items} editor={editor} commit={commit} /> :
      !error && <div className="app-surface-card text-sm text-slate-500" role="status">
        {editor ? 'Opening Media & Events…' : 'Loading announcements…'}
      </div>}
  </>;
}
