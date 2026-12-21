'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { ProcessingWorkspaceDetails } from './ProcessingWorkspaceViews';

export type SubjectLookup = { pending: boolean; address: string | null };

// Some older submissions built a display address out of only a unit or locality.
// A saved street, a full address, or an explicit TBD always takes precedence.
export function needsProcessingStreet(details: ProcessingWorkspaceDetails) {
  const { property, ariveApplication, processing } = details;
  const saved = ariveApplication?.property;
  if (processing.sheet === 'FUNDING' || processing.pipelineStatus === 'FUNDED' || processing.fundedAt ||
    property.street?.trim() || saved?.street?.trim() || saved?.addressTbd) return false;
  const locality = [property.unit, property.city, [property.state, property.zip].filter(Boolean).join(' ')]
    .filter(Boolean).join(', ');
  return !property.address?.trim() || property.address.trim() === locality;
}

// A lookup belongs to the open file only. Keep it across tab changes and Pilot
// refreshes, never in the report, an editable draft, or a shared client cache.
export function useCurrentSubjectAddress(
  read: (id: string) => Promise<string | null>,
  id: string | null,
  identity: (string | null | undefined)[],
  visible = true,
): SubjectLookup | null {
  const key = id && JSON.stringify([id, ...identity]);
  const request = useRef<{ key: string; result: Promise<string | null> } | null>(null);
  const [reply, setReply] = useState<{ key: string; address: string | null } | null>(null);
  useEffect(() => {
    if (!id || !key || !visible || reply?.key === key) return;
    let cancelled = false;
    const check = () => {
      if (document.visibilityState !== 'visible') return;
      document.removeEventListener('visibilitychange', check);
      if (request.current?.key !== key) {
        request.current = { key, result: read(id).catch(() => null) };
      }
      void request.current.result.then(address => {
        if (!cancelled) setReply({ key, address: address?.trim() || null });
      });
    };
    document.addEventListener('visibilitychange', check);
    check();
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', check);
    };
  }, [id, key, read, visible, reply?.key]);
  if (!key || !visible) return null;
  return reply?.key === key ? { pending: false, address: reply.address } : { pending: true, address: null };
}

export function CurrentSubjectAddress({ lookup, fallback }: { lookup?: SubjectLookup | null; fallback: string }) {
  if (!lookup) return <>{fallback}</>;
  return (
    <span role="status" aria-atomic="true" className="min-w-0 break-words">
      {lookup.pending ? 'Checking Arive…' : lookup.address || fallback}
      {lookup.address && <span className="mt-1 block text-xs font-medium text-blue-700">Verified via Arive</span>}
    </span>
  );
}
