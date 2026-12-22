import { notFound } from 'next/navigation';
import { WestCheck } from './WestCheck';
import { isTestPreview } from './network';

export const runtime = 'nodejs';
export const preferredRegion = 'sfo1';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export default function WestPreviewPage() {
  if (!isTestPreview()) notFound();
  return <main className="mx-auto max-w-2xl space-y-5 p-8">
    <h1 className="app-page-title">San Francisco connection test</h1>
    <p>Protected preview · Admin III · Read only</p>
    <WestCheck />
  </main>;
}
