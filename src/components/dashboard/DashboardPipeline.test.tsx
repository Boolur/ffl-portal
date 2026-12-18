import React from 'react';
import { DomUtils, parseDocument } from 'htmlparser2';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { dashboardStages, PipelineCharts } from './DashboardPipeline';

vi.mock('@/app/actions/processingPipelineActions', () => ({ getDashboardPipelineCounts: vi.fn() }));
vi.mock('@/lib/usePortalRefresh', () => ({ usePortalRefresh: () => ({}) }));

function render(counts: Record<string, number> | null, loading = false) {
  const html = renderToStaticMarkup(<PipelineCharts counts={counts} loading={loading} />);
  expect(html).not.toMatch(/NaN|Infinity/);
  const doc = parseDocument(html);
  const links = DomUtils.getElementsByTagName('a', doc.children);
  expect(links.map(node => [DomUtils.textContent(node).trim(), node.attribs.href])).toEqual([['View Pipeline', '/pipeline']]);
  const bars = DomUtils.findAll(el => el.attribs.class === 'lr-bar', doc.children);
  return { html, bars, total: DomUtils.textContent(DomUtils.findAll(el => el.attribs.class === 'lr-total', doc.children)[0]) };
}

describe('Current Pipeline', () => {
  it('orders statuses consistently, includes zero counts and combines unrecognized stages', () => {
    expect(dashboardStages({ UNMAPPED: 3, CTC: 2, PLUS_ONE: 0, OTHER: 1, DISCLOSURE_SENT: 5 })
      .map(row => [row.label, row.count])).toEqual([
      ['+1s', 0], ['Disclosures sent', 5], ['Clear to close', 2], ['Other', 4],
    ]);
  });

  it('shows the same totals in the ring and status chart, with only positive slices', () => {
    const { html, bars, total } = render({ DOCS_OUT: 1, PLUS_ONE: 1000, CTC: 0, SUBMITTED_TO_PROCESSING: 500 });
    expect(total).toBe('1,501Active loans');
    expect(bars.map(el => el.attribs['aria-label'])).toEqual([
      '+1s, 1,000 loans', 'Submitted to processing, 500 loans', 'Clear to close, 0 loans', 'Docs out, 1 loan',
    ]);
    expect(html.match(/stroke-dasharray=/g)).toHaveLength(3);
    expect(html).toContain('width:50%');
  });

  it('keeps a zero balance distinct from a missing snapshot', () => {
    const empty = render({ DOCS_OUT: 0, SUBBED_TO_UW: 0 });
    expect(empty.total).toBe('0Active loans');
    expect(empty.bars).toHaveLength(2);
    expect(empty.html).not.toContain('stroke-dasharray');
    expect(render(null, true).html).toContain('Loading pipeline');
    expect(render(null).html).toContain('Pipeline unavailable');
    expect(render(null).total).toBe('–Active loans');
  });
});
