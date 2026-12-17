'use client';

import { useId, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, ChevronRight, FileCheck2, FolderOpen, Info } from 'lucide-react';
import styles from './CompactQueue.module.css';

type Bucket = {
  id: string;
  href: string;
  title: string;
  subtitle: string;
  count: number;
  chipLabel: string;
  shortLabel?: string;
  iconClassName: string;
};

type Props = {
  title: 'Disclosures' | 'Jr Processing';
  cards: Bucket[];
  primary: Bucket;
  progress?: 'in your queue' | 'in progress';
};

export function CompactQueue({ title, cards, primary, progress }: Props) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const disclosure = title === 'Disclosures';
  const Icon = disclosure ? FileCheck2 : FolderOpen;
  const request = primary.count === 1 ? 'request' : 'requests';
  const details = expanded ? 'Hide status details' : 'Show status details';

  return <section className={styles.queue} aria-labelledby={id}>
    <div className={styles.header}>
      <span className={disclosure ? styles.blue : styles.violet}><Icon size={21} aria-hidden="true" /></span>
      <div>
        <div className={styles.title}>
          <h2 id={id}>{title}</h2>
          <button type="button" title={details} aria-label={details + ' for ' + title}
            aria-expanded={expanded} aria-controls={id + '-buckets'} onClick={() => setExpanded(value => !value)}>
            <Info size={15} aria-hidden="true" />
          </button>
        </div>
        <p>{primary.count} {progress ? `${request} ${progress}` : `new ${request}`}</p>
      </div>
      <Link className={styles.open} href={primary.href} aria-label={'Open in Tasks for ' + primary.title}>
        <span>Open in </span>Tasks <ArrowUpRight size={15} aria-hidden="true" />
      </Link>
    </div>
    <ul id={id + '-buckets'} className={expanded ? styles.details : styles.metrics}>
      {cards.map(card => <li key={card.id}>
        <Link href={card.href} title={card.title + '. ' + card.subtitle}>
          <strong><span aria-hidden="true" className={styles.dot + ' ' + card.iconClassName} />{card.count}</strong>
          {expanded ? <>
            <span className={styles.description}>{card.title}<small>{card.subtitle}</small></span>
            <ChevronRight size={16} aria-hidden="true" />
          </> : <span>{card.shortLabel ?? card.chipLabel}</span>}
        </Link>
      </li>)}
    </ul>
  </section>;
}
