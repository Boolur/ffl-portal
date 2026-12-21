'use client';

import React, { useEffect, useRef, useState } from 'react';
import { BellRing, CalendarDays, Check, MapPin, X } from 'lucide-react';
import type { Reply } from '../../lib/media';
import { display, time } from './dates';
import styles from './RsvpReminder.module.css';

type Reminder = {
  id: string; title: string; start: string; eventType: string; location: string;
  description: string; reminderHours: number;
};

const choices: [Reply, string][] = [['going', 'Going'], ['maybe', 'Maybe'], ['declined', 'Decline']];

async function request(action: 'check' | 'reply', body: object) {
  return fetch('/api/media?reminder=' + action, {
    method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
  });
}

export function RsvpReminder({ viewerId }: { viewerId: string }) {
  const [event, setEvent] = useState<Reminder | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const current = useRef<Reminder | null>(null);
  const saving = useRef(false);

  function dismiss() {
    if (saving.current) return;
    dialog.current?.close();
    current.current = null;
    setEvent(null);
    setError('');
  }

  useEffect(() => {
    let disposed = false;
    let checking = false;
    let last = 0;
    const check = async () => {
      const open = current.current;
      if (disposed || checking || saving.current || document.hidden || !document.hasFocus() ||
          Date.now() - last < 5000 || (!open && document.querySelector('dialog[open], [aria-modal="true"]'))) return;
      checking = true;
      last = Date.now();
      try {
        const response = await request('check', { viewerId, openId: open?.id });
        if (disposed || saving.current || current.current !== open) return;
        if (!response.ok) {
          if ([401, 403, 404].includes(response.status)) dismiss();
          return;
        }
        const { event: next } = await response.json() as { event: Reminder | null };
        if (disposed || saving.current || current.current !== open) return;
        if (!next || Date.parse(next.start) <= Date.now()) {
          if (open) dismiss();
          return;
        }
        current.current = next;
        setEvent(next);
      } catch {
        // Leave other portal work undisturbed on transient connectivity errors.
      } finally { checking = false; }
    };
    const launch = window.setTimeout(check, 1200);
    const interval = window.setInterval(check, 60000);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      disposed = true;
      window.clearTimeout(launch);
      window.clearInterval(interval);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [viewerId]);

  useEffect(() => {
    if (!event) return;
    const node = dialog.current;
    const show = () => {
      if (node?.isConnected && !node.open && !document.hidden && document.hasFocus() &&
          !document.querySelector('dialog[open], [aria-modal="true"]:not(dialog)')) node.showModal();
    };
    show();
    window.addEventListener('focus', show);
    const delay = Date.parse(event.start) - Date.now();
    const timeout = delay < 2147483647 ? window.setTimeout(dismiss, Math.max(delay, 0)) : undefined;
    return () => {
      window.removeEventListener('focus', show);
      window.clearTimeout(timeout);
    };
  }, [event]);

  useEffect(() => {
    if (!confirmation) return;
    const timer = window.setTimeout(() => setConfirmation(''), 3500);
    return () => window.clearTimeout(timer);
  }, [confirmation]);

  async function respond(reply: Reply) {
    if (!event || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const response = await request('reply', { viewerId, action: 'rsvp', id: event.id, reply });
      if ([401, 403, 404, 409].includes(response.status)) {
        saving.current = false;
        dismiss();
        window.dispatchEvent(new Event('bisu:rsvp-saved'));
        return;
      }
      if (!response.ok || !(await response.json()).saved) throw new Error();
      saving.current = false;
      dismiss();
      setConfirmation('RSVP saved for ' + event.title);
      window.dispatchEvent(new Event('bisu:rsvp-saved'));
    } catch {
      setError('We couldn’t save your response. Please try again.');
    } finally { saving.current = false; setBusy(false); }
  }

  return <>
    {confirmation && <div role="status" className={styles.toast}><Check size={18}/>{confirmation}</div>}
    {event && <dialog ref={dialog} className={styles.card} aria-labelledby="bisu-rsvp-title"
      onCancel={e => { e.preventDefault(); dismiss(); }}>
      <div className={styles.header}>
        <span><BellRing size={17} aria-hidden/> RSVP Reminder</span>
        <button type="button" aria-label="Remind me later" disabled={busy} onClick={dismiss}><X size={20}/></button>
      </div>
      <div className={styles.body}>
        <h2 id="bisu-rsvp-title">{event.title}</h2>
        <p><CalendarDays size={17}/>{display(event.start, { weekday: 'long', month: 'long', day: 'numeric' })} at {time(event.start)} PT</p>
        {event.location && <p><MapPin size={17}/>{event.location}</p>}
        {event.description && <div className={styles.description}>{event.description}</div>}
        <h3>Will you attend?</h3>
        <div className={styles.actions}>
          {choices.map(([reply, label]) => <button key={reply} type="button" disabled={busy}
            onClick={() => respond(reply)}>{label}</button>)}
        </div>
        {error && <div className={styles.error} role="alert">{error}</div>}
        <button type="button" className={styles.later} disabled={busy} onClick={dismiss}>
          {busy ? 'Saving…' : 'Remind me later'}
        </button>
      </div>
    </dialog>}
  </>;
}
