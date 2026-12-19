import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ProcessingStatusBar, toggleChoice } from './ProcessingStatusBar';

const statuses = [
  { value: 'SUBBED_TO_UW', label: 'Subbed to UW' },
  { value: 'APPROVED_WITH_CONDITIONS', label: 'Approved with conditions' },
] as const;

describe('Processing status filters', () => {
  it('selects more than one item and removes each independently', () => {
    const first = toggleChoice(undefined, 'SUBBED_TO_UW');
    const both = toggleChoice(first, 'APPROVED_WITH_CONDITIONS');
    expect(both).toEqual(['SUBBED_TO_UW', 'APPROVED_WITH_CONDITIONS']);
    expect(first).toEqual(['SUBBED_TO_UW']);
    const last = toggleChoice(both, 'SUBBED_TO_UW');
    expect(last).toEqual(['APPROVED_WITH_CONDITIONS']);
    expect(toggleChoice(last, 'APPROVED_WITH_CONDITIONS')).toBeUndefined();
  });

  it.each([false, true])('keeps the same status buttons when Arive is available = %s', pilot => {
    const stages = pilot ? [{ value: 'QUALIFICATION', label: 'Qualification', count: 1 }] : [];
    const html = renderToStaticMarkup(<ProcessingStatusBar statuses={statuses} stages={stages}
      filters={{ pipelineStatuses: statuses.map(option => option.value) }} onChange={vi.fn()} />);
    expect(html).toContain('Quick pipeline status filters');
    expect(html).toContain('Subbed to UW');
    expect(html).toContain('Approved with conditions');
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(2);
    expect(html).not.toContain('<select');
    expect(html.includes('Arive stages')).toBe(pilot);
  });

  it('does not add incompatible status filters to Fundings', () => {
    expect(renderToStaticMarkup(<ProcessingStatusBar statuses={[]} stages={[]} filters={{}} onChange={vi.fn()} />)).toBe('');
  });
});
