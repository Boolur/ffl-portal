import 'server-only';
import { createHash } from 'node:crypto';
import { collectAriveEgressDiagnostic } from '@/lib/ariveDiagnostics';

export function isTestPreview() {
  return process.env.VERCEL_ENV === 'preview' && process.env.VERCEL_GIT_COMMIT_REF === 'west-check-20261222'
    && Date.now() < Date.parse('2026-12-25T08:00:00Z');
}

export async function checkNetwork() {
  if (!isTestPreview()) throw new Error('Inactive preview.');
  const report = await collectAriveEgressDiagnostic();
  const first = report.samples[0]?.ip;
  const stable = first && report.samples.every(s => s.ip === first) ? first : null;
  const approved = report.region === 'sfo1' && !!stable && [
    'cbffdb660561e51edee7ffb80145240ebb8b2b1e91db444c0de4a871bffcd4bd',
    '89b5b88dc7edef56c236d46591bea474a1f321a457bbcf3f62a3b41f4676725b',
  ].includes(createHash('sha256').update(stable).digest('hex'));
  return { region: report.region, at: report.checkedAt, sample: stable, approved,
    addresses: report.samples.map(s => s.ip || 'Unavailable'), build: report.deployment.slice(0, 7) };
}
