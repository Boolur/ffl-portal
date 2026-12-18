'use client';

import { useState, type ReactNode } from 'react';

// The existing operator panels poll and can initiate live diagnostics. Merely
// opening a readiness report should never mount their effects.
export function AriveAdminTools({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <details className="app-surface-card" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer text-sm font-semibold focus-visible:outline-offset-4">{title}</summary>
    {open && <div className="mt-4 space-y-4">{children}</div>}
  </details>;
}
