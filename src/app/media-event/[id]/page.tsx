'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, CalendarDays, CalendarOff, LoaderCircle } from 'lucide-react';
import { Details } from '@/components/media/MediaHub';
import type { Reply } from '@/lib/media';
import { requestInvitation } from './invitation';

export default function InvitationPage() {
  const { id } = useParams<{ id: string }>();
  return <Invitation key={id} id={id} />;
}

type Result = Awaited<ReturnType<typeof requestInvitation>> | 'loading' | 'error';

function Invitation({ id }: { id: string }) {
  const [result, setResult] = useState<Result>('loading');
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const saving = useRef(false);

  useEffect(() => {
    let active = true;
    requestInvitation(id).then(
      item => { if (active) setResult(item); },
      () => { if (active) setResult('error'); },
    );
    return () => { active = false; };
  }, [id, attempt]);

  async function respond(reply: Reply | null) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setSaveFailed(false);
    try {
      setResult(await requestInvitation(id, reply));
    } catch {
      setSaveFailed(true);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return <section className="bisu-media mx-auto w-full max-w-[680px] py-3 sm:py-6" aria-labelledby="invitation-heading">
    <div className="bm-head bm-between flex-wrap">
      <Link href="/" className="bm-link"><ArrowLeft size={16} /> Back to Dashboard</Link>
      <h1 id="invitation-heading" className="bm-line font-semibold"><CalendarDays size={16} />
        {typeof result === 'object' && result.eventType === 'meeting' ? 'Meeting invitation' : 'Event invitation'}
      </h1>
    </div>
    <div className="bm-box">
      {result === 'loading' && <div className="bm-empty" role="status">
        <LoaderCircle className="motion-safe:animate-spin" size={20} /> Loading invitation
      </div>}
      {result === 'error' && <div className="bm-padding bm-stack items-start">
        <p role="alert">We couldn&rsquo;t load your invitation.</p>
        <button type="button" className="bm-btn" onClick={() => {
          setResult('loading');
          setAttempt(n => n + 1);
        }}>Try again</button>
      </div>}
      {result === 'signin' && <div className="bm-padding bm-stack items-start">
        <h2>Sign in to view this invitation</h2>
        <Link className="bm-btn bm-primary" href={'/login?callbackUrl=' + encodeURIComponent('/media-event/' + encodeURIComponent(id))}>
          Sign in
        </Link>
      </div>}
      {result === 'unavailable' && <div className="bm-padding bm-stack items-start" role="status">
        <span className="bm-symbol"><CalendarOff size={20} /></span>
        <h2>Invitation unavailable</h2>
        <p className="bm-description">The event may have ended, been removed, or been shared with another account.</p>
      </div>}
      {typeof result === 'object' && <>
        <Details item={result} respond={respond} busy={busy} review={false} />
        {saveFailed && <p role="alert" className="bm-error">We couldn&rsquo;t confirm your RSVP. Please try again.</p>}
      </>}
    </div>
  </section>;
}
