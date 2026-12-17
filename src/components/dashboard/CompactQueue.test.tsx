import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CompactQueue } from './CompactQueue';
import { DisclosureOverview } from './DisclosureOverview';
import { QcOverview } from './QcOverview';

const summary = {
  newCount: 1, startedCount: 2, waitingMissingCount: 3,
  loRespondedCount: 4, waitingApprovalCount: 5, completedCount: 6,
};

function checkBuckets(html: string, expected: Record<string, string>) {
  const buckets = html.match(/<li>.*?<\/li>/g) ?? [];
  expect(buckets).toHaveLength(Object.keys(expected).length);
  for (const [bucket, text] of Object.entries(expected)) {
    const link = buckets.find(item => item.includes(`href="/tasks?bucket=${bucket}"`));
    expect(link?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()).toBe(text);
  }
}

describe('Compact dashboard queues', () => {
  it('keeps all team queues and separates completed requests on the admin desks', () => {
    const disclosure = renderToStaticMarkup(<DisclosureOverview summary={summary} deskView="team" />);
    const processing = renderToStaticMarkup(<QcOverview summary={summary} deskView="team" />);
    for (const [html, title, completed] of [
      [disclosure, 'Disclosure Desk', 'completed-disclosure'],
      [processing, 'Jr Processing Desk', 'qc-completed-requests'],
    ]) {
      expect(html).toContain('>' + title + '</h2>');
      expect(html).toContain('aria-label="Show status details for ' + title + '"');
      expect(html).toContain('aria-expanded="false"');
      expect(html.match(/href="\/tasks\?bucket=/g)).toHaveLength(5);
      const header = html.split('<ul')[0];
      expect(header).toContain('href="/tasks?bucket=' + completed + '"');
      expect(header).toContain('>6</strong> Completed');
      expect(html).not.toMatch(/My Started|your queue/);
    }
    checkBuckets(disclosure, {
      'new-disclosure': 'New requests 1', 'waiting-missing': 'Waiting on LO 3',
      'lo-responded': 'LO replied 4', 'waiting-approval': 'Awaiting approval 5',
    });
    checkBuckets(processing, {
      'qc-new': 'New requests 1', 'qc-started': 'In progress 2',
      'qc-waiting-missing': 'Waiting on LO 3', 'qc-lo-responded': 'LO replied 4',
    });
  });

  it('keeps an empty admin queue navigable and groups large counts', () => {
    const html = renderToStaticMarkup(<QcOverview deskView="team" summary={{ ...summary, startedCount: 0, completedCount: 1000 }} />);
    expect(html).toContain('href="/tasks?bucket=qc-started"');
    expect(html).toContain('>0</strong>');
    expect(html).toContain('>1,000</strong>');
  });

  it('places each officer status in the matching Tasks bucket, including shared destinations', () => {
    const html = renderToStaticMarkup(<CompactQueue scope="officer" summary={{
      disclosure: summary,
      processing: { ...summary, newCount: 7, completedCount: 8 },
      requests: { total: 43, completedCount: 14, pendingCount: 8, inProgressCount: 20 },
    }} />);
    const links = Array.from(html.matchAll(/<a [^>]*href="\/tasks\?bucket=([^"]+)"[^>]*>(.*?)<\/a>/g),
      ([, bucket, contents]) => [bucket, contents.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()]);
    expect(links).toEqual([
      ['disclosures-sent-completed', '6 Completed'],
      ['submitted-disclosures', 'Submitted 1'],
      ['action-required', 'Missing items 3'],
      ['returned-to-disclosure', 'Returned to desk 4'],
      ['action-required', 'Awaiting approval 5'],
      ['qc-completed', '8 Completed'],
      ['submitted-qc', 'Submitted 7'],
      ['submitted-qc', 'In progress 2'],
      ['action-required-qc', 'Action required 3'],
      ['returned-to-qc', 'Returned to desk 4'],
    ]);
  });

  it.each(['disclosure', 'processing'] as const)('limits the %s view to the assigned desk', scope => {
    const processing = scope === 'processing';
    const html = renderToStaticMarkup(<CompactQueue scope={scope} summary={{
      disclosure: summary, processing: summary,
      requests: { total: 11, completedCount: 6, pendingCount: 2, inProgressCount: 3 },
    }} />);
    expect(html.match(/Open requests/g)).toHaveLength(1);
    expect(html.match(/href="\/tasks\?bucket=/g)).toHaveLength(5);
    expect(html.includes('>Jr Processing Desk</h2>')).toBe(processing);
    expect(html.includes('>Disclosure Desk</h2>')).toBe(!processing);
    expect(html.includes('Files you already started')).toBe(processing);
    expect(html).not.toContain('Files claimed by Jr Processing');
    expect(html).not.toContain('QC');
  });

  it('keeps the original dashboards when the desk view is omitted', () => {
    const disclosure = renderToStaticMarkup(<DisclosureOverview summary={summary} />);
    const processing = renderToStaticMarkup(<QcOverview summary={summary} personalStarted />);
    expect(disclosure).toContain('New Requests in Queue');
    expect(processing).toContain('My Started Processing Requests');
    expect(disclosure + processing).not.toContain('Show status details');
  });
});
