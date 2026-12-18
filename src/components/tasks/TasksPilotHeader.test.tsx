import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { TasksPilotHeader } from './TasksPilotHeader';
import { TasksRouteSyncGate } from './TasksRouteSyncGate';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('next/link', () => ({ default: (props: React.ComponentProps<'a'>) => <a {...props} /> }));

const data = {
  totalLoans: 4, openLoans: 3, completedLoans: 1, loansWithAmount: 2,
  averageAmount: 200000.5, totalVolume: 400001,
  programs: [{ label: 'Purchase', count: 4 }],
  amounts: [{ label: 'Under $250K', count: 2 }],
};

describe('Tasks Pilot presentation', () => {
  it('scopes all new styles to a wrapper omitted by default', () => {
    const standard = renderToStaticMarkup(<TasksRouteSyncGate>Tasks</TasksRouteSyncGate>);
    expect(standard).toBe('<div class="relative">Tasks</div>');
    expect(renderToStaticMarkup(<TasksRouteSyncGate pilot>Tasks</TasksRouteSyncGate>))
      .toContain('data-tasks-pilot="true"');

    const css = readFileSync(new URL('./tasks-pilot.css', import.meta.url), 'utf8');
    const selectors = css.replace(/\/\*[\s\S]*?\*\//g, '').split(/[{}]/)
      .map(s => s.trim()).filter(s => s && !s.startsWith('@') && !s.includes(';'));
    expect(selectors.length).toBeGreaterThan(0);
    for (const selector of selectors) expect(selector).toMatch(/^\[data-tasks-pilot="true"\]/);
  });

  it('retains task counts, separates loans from tasks and shows exact figures in details', () => {
    const html = renderToStaticMarkup(<TasksPilotHeader role="LOAN_OFFICER" totalTaskCountLabel="7 Total Tasks" summary={data} />);
    expect(html).toContain('7 Total Tasks');
    expect(html).toContain('4 loans');
    expect(html).toContain('2 of 4');
    expect(html).toContain('$200,000.50');
    expect(html).toContain('75.0%');
    expect(html).toContain('100.0%');
    expect(html.match(/aria-haspopup="dialog"/g)).toHaveLength(4);
    expect(html).not.toContain('/admin/arive');
  });

  it('preserves the admin link during loading and distinguishes unavailable from zero', () => {
    const props = { role: 'ADMIN_III', totalTaskCountLabel: 'Counting tasks…' };
    expect(renderToStaticMarkup(<TasksPilotHeader {...props} />)).toContain('aria-busy="true"');
    const unavailable = renderToStaticMarkup(<TasksPilotHeader {...props} summary={null} />);
    expect(unavailable).toContain('href="/admin/arive"');
    expect(unavailable).toContain('Loan report unavailable');
    expect(unavailable).not.toContain('0 loans');
    const empty = renderToStaticMarkup(<TasksPilotHeader {...props} summary={{
      totalLoans: 0, openLoans: 0, completedLoans: 0, loansWithAmount: 0,
      averageAmount: null, totalVolume: null, programs: [], amounts: [],
    }} />);
    expect(empty).toContain('No loans in your queues yet');
    expect(empty).not.toMatch(/NaN|Infinity|\$0\.00/);
  });
});
