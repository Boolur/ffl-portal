'use client';
import { useActionState } from 'react';
import { runCheck } from './probe';

export function WestCheck() {
  const [result, action, pending] = useActionState(runCheck, '');
  return <form action={action} className="space-y-4">
    <button className="app-btn-secondary" name="action" value="network" disabled={pending}>Check outgoing IP only</button>
    <button className="app-btn-secondary ml-2" name="action" value="health" disabled={pending}>Review recent request statuses</button>
    <p>The Arive test uses one fresh sign-in and a single read of the designated test loan. A different outgoing IP stops the test before authentication.</p>
    <label className="block">Expected San Francisco IP
      <input className="block mt-2 rounded-md border p-2" name="expected" placeholder="Enter exact address" autoComplete="off" />
    </label>
    <button className="app-btn-primary" name="action" value="check" disabled={pending}>Verify test loan</button>
    <pre aria-live="polite" className="whitespace-pre-wrap rounded-md bg-slate-100 p-4 text-sm text-slate-900">{pending ? 'Checking…' : result}</pre>
  </form>;
}
