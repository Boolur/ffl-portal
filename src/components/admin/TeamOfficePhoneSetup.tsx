'use client';

import { useState } from 'react';
import { initializeTeamOfficePhones } from '../../app/actions/teamOfficePhoneActions';

export function TeamOfficePhoneSetup() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(0);
  if (saved) return <p role="status" className="mt-6 text-sm text-slate-600">Saved {saved} office numbers.</p>;
  return <details className="mt-6 text-sm text-slate-600">
    <summary className="cursor-pointer font-medium">Set Up Team Office Numbers</summary>
    <p className="my-2">For members without a published phone, paste one BISU email and 10-digit office number per line, separated by a tab. This one-time import saves all matches together in private storage.</p>
    <form onSubmit={async event => {
      event.preventDefault();
      if (busy) return;
      const input = new FormData(event.currentTarget).get('numbers');
      if (typeof input !== 'string') return;
      setBusy(true);
      setError('');
      try {
        const result = await initializeTeamOfficePhones(input);
        if (result.count) setSaved(result.count);
        else setError(result.error || 'Import failed.');
      } catch { setError('Could not reach the portal. Refresh and try again.'); }
      finally { setBusy(false); }
    }}>
      <textarea name="numbers" aria-label="BISU work emails and office numbers" rows={5} maxLength={60000}
        autoComplete="off" spellCheck={false} required disabled={busy} className="mb-2 block w-full rounded-lg border p-3"/>
      <button className="app-btn-secondary" type="submit" disabled={busy}>{busy ? 'Importing…' : 'Import Office Numbers'}</button>
      {error && <p role="alert" className="mt-2 text-red-700">{error}</p>}
    </form>
  </details>;
}
