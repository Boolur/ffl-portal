import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ProcessingPipelineSheet as Sheet } from '@prisma/client';
import { CompactPipelineTotals, ProcessorPipelineOverview } from './ProcessorPipelineOverview';

vi.mock('@/components/layout/PortalLoadingState', () => ({
  PortalLoadingState: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock('@/lib/usePortalRefresh', () => ({ usePortalRefresh: () => ({ error: '', refresh: vi.fn() }) }));
vi.mock('@/app/actions/processingPipelineActions', () => ({ getProcessingPipelineSheetCounts: vi.fn() }));

describe('processor pipeline overview', () => {
  it('keeps the existing cards by default and the three pipeline links in either layout', () => {
    const normal = renderToStaticMarkup(<ProcessorPipelineOverview />);
    const compact = renderToStaticMarkup(<ProcessorPipelineOverview compact />);
    expect(normal.match(/app-surface-card/g)).toHaveLength(3);
    expect(compact).not.toContain('app-surface-card');
    expect(compact).toContain('aria-busy="true"');
    for (const html of [normal, compact]) {
      expect(html.match(/href="\/pipeline"/g)).toHaveLength(3);
      expect(html).toContain('Loading pipeline totals');
      expect(html).toContain('Files currently in Processing');
      expect(html).toContain('Files moved for restructuring');
      expect(html).toContain('Funded and signing records');
    }
  });

  it('keeps each scoped count with its sheet, including a genuine zero', () => {
    const counts = { [Sheet.PIPELINE]: 134, [Sheet.RESTRUCTURE]: 0, [Sheet.FUNDING]: 18 };
    const html = renderToStaticMarkup(<CompactPipelineTotals counts={counts} loading={false} error="" refresh={vi.fn()} />);
    const labels = Array.from(html.matchAll(/<a [^>]*>(.*?)<\/a>/g), match => match[1].replace(/<[^>]*>/g, ' '));
    expect(labels[0]).toMatch(/Active Pipeline.*\b134\b/);
    expect(labels[1]).toMatch(/Restructures.*\b0\b/);
    expect(labels[2]).toMatch(/Fundings.*\b18\b/);
    expect(html).toContain('aria-busy="false"');
    expect(html).toContain('Pipeline files');
    expect(html).toContain('<span>152</span>');
    expect(html).toContain('conic-gradient');
    expect(html).not.toContain('Retry');
  });

  it('distinguishes empty sheets from failed or pending reads', () => {
    const empty = renderToStaticMarkup(<CompactPipelineTotals counts={{}} loading={false} error="" refresh={vi.fn()} />);
    expect(empty).toContain('<span>0</span>');
    expect(empty.match(/<strong>0<\/strong>/g)).toHaveLength(3);
    expect(empty).not.toMatch(/NaN|Infinity|conic-gradient/);
    const failed = renderToStaticMarkup(<CompactPipelineTotals counts={{}} loading error="Unavailable" refresh={vi.fn()} />);
    expect(failed).not.toMatch(/>0<|NaN|Infinity|conic-gradient/);
    expect(failed).toContain('Retry');
  });

  it('keeps the last known totals and retry available after a refresh failure', () => {
    const html = renderToStaticMarkup(<CompactPipelineTotals counts={{ [Sheet.FUNDING]: 23 }}
      loading={false} error="This view could not be updated." refresh={vi.fn()} />);
    expect(html).toContain('role="status"');
    expect(html).toContain('This view could not be updated.');
    expect(html).toContain('Retry');
    expect(html).toContain('>23<');
    expect(html).toContain('<span>23</span>');
    expect(html.match(/<strong>0<\/strong>/g)).toHaveLength(2);
    expect(html).not.toContain('Loading pipeline totals');
  });
});
