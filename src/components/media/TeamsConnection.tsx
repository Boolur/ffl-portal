'use client';

import React, { useEffect, useState } from 'react';
import { Artwork } from './Artwork';

type TeamsStatus = {
  configured: boolean;
  connected: boolean;
  canConnect: boolean;
  organizer: string;
};

export function useTeamsStatus(enabled: boolean) {
  const [status, setStatus] = useState<TeamsStatus | null>();
  useEffect(() => {
    if (!enabled) return;
    let pending: AbortController | undefined;
    async function refresh() {
      if (document.hidden) return;
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      try {
        const response = await fetch('/api/media/teams', { cache: 'no-store', signal: controller.signal });
        const result = response.ok ? await response.json() : null;
        if (!controller.signal.aborted) setStatus(result);
      } catch {
        if (!controller.signal.aborted) setStatus(null);
      }
    }
    void refresh();
    // Microsoft sign-in opens separately so an unfinished meeting stays intact.
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      pending?.abort();
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [enabled]);
  return status;
}

export function TeamsConnection({ status, formId, existing, manual, onManual }: {
  status: TeamsStatus | null | undefined;
  formId: string;
  existing: boolean;
  manual: boolean;
  onManual: (value: boolean) => void;
}) {
  const setup = !existing && status?.configured && !status.connected && status.canConnect;
  const message = existing ? 'Your current Teams link stays in the Outlook invitations unless you change it.'
    : manual ? 'Outlook invitations will include the Teams link you enter below.'
    : status === undefined ? 'Checking automatic links for Outlook invitations…'
    : !status ? 'Unable to check Teams. Save a draft or use an existing link.'
    : status.connected ? 'Publishing creates a Teams link and includes it in the Outlook invitations.'
    : setup ? 'Connect the organizer once to generate links automatically for all Media editors.'
    : 'Ask an administrator to set up automatic links, or use an existing Teams link.';

  return <div className="me-teams">
    <Artwork theme="teams" />
    <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
      <strong>Microsoft Teams</strong>
      <div role="status">
        <p>{message}</p>
        {!existing && !manual && status?.organizer && (setup || status.connected) &&
          <p>Organizer · <b>{status.organizer}</b></p>}
      </div>
      {!existing && <div className="me-actions" style={{ flexWrap: 'wrap', marginTop: 6 }}>
        {setup && !manual && <button className="me-primary" form={formId} type="submit" formNoValidate
          style={{ order: 0, whiteSpace: 'normal' }}>Connect Microsoft Teams</button>}
        <button type="button" className="bm-link" style={{ whiteSpace: 'normal', minHeight: 32, padding: '4px 8px' }}
          onClick={() => onManual(!manual)}>
          {manual ? 'Back to automatic links' : 'Use an existing Teams link'}
        </button>
      </div>}
    </div>
  </div>;
}
