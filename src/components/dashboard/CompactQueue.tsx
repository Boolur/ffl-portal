import type { DashboardSummary } from '../../lib/dashboardSummary';
import { OpenRequests } from './AdminDashboard';
import { DisclosureOverview } from './DisclosureOverview';
import { QcOverview } from './QcOverview';
import styles from './CompactQueue.module.css';

type Scope = 'officer' | 'team' | 'processing' | 'disclosure';

// The server supplies the active role's counts. This controls which desks to
// show and which Task buckets the viewer can open, never the data permissions.
export function CompactQueue({ summary, scope }: { summary: DashboardSummary; scope: Scope }) {
  const both = scope === 'team' || scope === 'officer';
  const deskView = scope === 'officer' ? 'officer' : 'team';
  return <section aria-label="Request overview" className={styles.area}>
    <div className={both ? styles.desks : styles.single}>
      <OpenRequests requests={summary.requests} />
      {scope !== 'processing' &&
        <DisclosureOverview summary={summary.disclosure} deskView={deskView} />}
      {scope !== 'disclosure' &&
        <QcOverview summary={summary.processing} deskView={deskView} personalStarted={scope === 'processing'} />}
    </div>
  </section>;
}
