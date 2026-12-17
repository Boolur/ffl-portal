import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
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
    const disclosure = renderToStaticMarkup(<DisclosureOverview summary={summary} adminDesk />);
    const processing = renderToStaticMarkup(<QcOverview summary={summary} adminDesk />);
    for (const [html, title, completed] of [
      [disclosure, 'Disclosure Desk', 'completed-disclosure'],
      [processing, 'Jr Processing Desk', 'qc-completed-requests'],
    ]) {
      expect(html).toContain('>' + title + '</h2>');
      expect(html).toContain('aria-label="Show status details for ' + title + '"');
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
    const html = renderToStaticMarkup(<QcOverview adminDesk summary={{ ...summary, startedCount: 0, completedCount: 1000 }} />);
    expect(html).toContain('href="/tasks?bucket=qc-started"');
    expect(html).toContain('>0</strong>');
    expect(html).toContain('>1,000</strong>');
  });

  it('preserves the disclosure queue, counts and direct links for all five statuses', () => {
    const html = renderToStaticMarkup(<DisclosureOverview summary={summary} compact />);
    expect(html).toContain('>Disclosures</h2>');
    expect(html).toContain('1 new request');
    expect(html).toContain('aria-label="Show status details for Disclosures"');
    expect(html).toContain('aria-expanded="false"');
    expect(html.split('</a>')[0]).toContain('href="/tasks?bucket=new-disclosure"');
    checkBuckets(html, {
      'new-disclosure': '1 New', 'waiting-missing': '3 Pending LO',
      'lo-responded': '4 LO replied', 'waiting-approval': '5 Approval',
      'completed-disclosure': '6 Completed',
    });
  });

  it.each([false, true])('preserves processing buckets and personal scope (%s)', personal => {
    const html = renderToStaticMarkup(<QcOverview summary={summary} compact personalStarted={personal} />);
    expect(html).toContain('>Jr Processing</h2>');
    expect(html).toContain(personal ? '2 requests in your queue' : '2 requests in progress');
    expect(html).not.toContain('QC');
    expect(html).toContain('The loan officer replied. Review the updated file.');
    expect(html.split('</a>')[0]).toContain('href="/tasks?bucket=qc-started"');
    checkBuckets(html, {
      'qc-new': '1 New', 'qc-started': personal ? '2 My Started' : '2 Started',
      'qc-waiting-missing': '3 Pending LO', 'qc-lo-responded': '4 LO replied',
      'qc-completed-requests': '6 Completed',
    });
  });

  it('opens new processing requests when there are no started files', () => {
    const html = renderToStaticMarkup(<QcOverview summary={{ ...summary, startedCount: 0, newCount: 0 }} compact />);
    expect(html).toContain('0 new requests');
    expect(html.split('</a>')[0]).toContain('href="/tasks?bucket=qc-new"');
  });

  it('keeps the original dashboards when compact is omitted', () => {
    const disclosure = renderToStaticMarkup(<DisclosureOverview summary={summary} />);
    const processing = renderToStaticMarkup(<QcOverview summary={summary} personalStarted />);
    expect(disclosure).toContain('New Requests in Queue');
    expect(processing).toContain('My Started Processing Requests');
    expect(disclosure + processing).not.toContain('Show status details');
  });
});
