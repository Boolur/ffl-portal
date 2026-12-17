'use client';

import { useState } from 'react';
import { useTeamProfiles } from './TeamProfilesProvider';
import { initializeTeamPortraits } from '../../app/actions/teamPortraitActions';

export function TeamPortraitSetup() {
  const profiles = useTeamProfiles();
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  if (!profiles || Object.values(profiles).some(item =>
    item.photoUrl?.startsWith('data:') || item.fallbackPhotoUrl?.startsWith('data:'))) return null;
  return <details className="mt-8 text-xs text-slate-600">
    <summary className="cursor-pointer font-medium">Set Up Team Portraits</summary>
    <p className="my-2">Import a verified BISU directory once. Only active matches are saved in private storage. This leaves sign-in details and roles unchanged.</p>
    <form onSubmit={async event => {
      event.preventDefault();
      if (saved || busy) return;
      const data = new FormData(event.currentTarget);
      setStatus('');
      setBusy(true);
      try {
        const result = await initializeTeamPortraits(data);
        setStatus(result.message || result.error || 'Import failed.');
        setSaved(Boolean(result.message));
      } catch {
        setStatus('Could not reach the portal. Refresh and try again.');
      } finally { setBusy(false); }
    }}>
      <input type="file" name="directory" aria-label="Verified BISU directory" accept=".json" disabled={busy || saved} required/>
      <button type="submit" className="app-btn-secondary" disabled={busy || saved}>{busy ? 'Importing…' : 'Import Portraits'}</button>
      <p className="mt-2" role="status">{status}</p>
      {saved && <a className="underline" href="/team">Refresh Team</a>}
    </form>
  </details>;
}
