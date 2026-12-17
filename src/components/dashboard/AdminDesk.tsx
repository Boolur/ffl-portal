'use client';

import { useId, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, ChevronRight, FileCheck2, FolderOpen, Info, type LucideIcon } from 'lucide-react';
import styles from './AdminDesk.module.css';

type QueueLink = {
  id: string;
  href: string;
  title: string;
  subtitle: string;
  icon: LucideIcon;
  count: number;
};

type Props = {
  title: 'Disclosure Desk' | 'Jr Processing Desk';
  active: (QueueLink & { deskLabel: string; iconClassName: string })[];
  completed: QueueLink;
};

export function AdminDesk({ title, active, completed }: Props) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  // Compare status counts against the largest visible queue within this desk.
  const largest = Math.max(1, ...active.map(card => card.count));
  const disclosure = title === 'Disclosure Desk';
  const Icon = disclosure ? FileCheck2 : FolderOpen;
  const details = expanded ? 'Hide status details' : 'Show status details';
  return <section className={styles.desk} aria-labelledby={id}>
    <div className={disclosure ? styles.disclosure : styles.processing}>
      <div className={styles.header}>
        <span className={styles.mark}><Icon size={20} aria-hidden /></span>
        <h2 id={id}>{title}</h2>
        <button type="button" aria-label={details + ' for ' + title} title={details}
          aria-controls={id + '-active'} aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
          <Info size={16} aria-hidden />
        </button>
        <Link className={styles.history} href={completed.href}
          aria-label={completed.count + ' ' + completed.title} title={completed.subtitle}>
          <completed.icon size={16} aria-hidden />
          <strong>{completed.count.toLocaleString('en-US')}</strong> Completed
          <ArrowUpRight size={14} aria-hidden />
        </Link>
      </div>
      <ul className={expanded ? styles.expanded : styles.active} id={id + '-active'}>
        {active.map(card => <li key={card.id}>
          <Link href={card.href} title={card.title + '. ' + card.subtitle}
            aria-label={card.deskLabel + ', ' + card.count + ', ' + title}
            aria-describedby={expanded ? id + '-' + card.id : undefined}>
            <span className={styles.symbol + ' ' + card.iconClassName}><card.icon size={17} aria-hidden /></span>
            <span>{card.deskLabel}{expanded && <small id={id + '-' + card.id}>{card.subtitle}</small>}</span>
            {!expanded && <span className={styles.meter} aria-hidden="true">
              <span style={{ width: `${100 * card.count / largest}%` }} />
            </span>}
            <strong>{card.count.toLocaleString('en-US')}</strong>
            <ChevronRight size={15} aria-hidden />
          </Link>
        </li>)}
      </ul>
    </div>
  </section>;
}
