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
  purposesFromTasks: 0,
  programs: [{ label: 'Purchase', count: 4 }],
  types: [{ label: 'Conventional', count: 2 }, { label: 'VA', count: 2 }],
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
    expect(html.match(/aria-haspopup="dialog"/g)).toHaveLength(5);
    expect(html).toContain('View all-time loan report for Loan Type');
    expect(html).toContain('50.0%');
    expect(html).not.toContain('Examples from your loans');
    expect(html).not.toContain('the report uses the purpose saved on the task');
    expect(html).not.toContain('/admin/arive');
  });

  it('summarizes the largest types and keeps the full list in the dialog', () => {
    const types = ['Conventional', 'FHA', 'VA', 'HELOC', 'HELOAN', 'Non-QM', 'Reverse', 'USDA']
      .map(label => ({ label, count: 1 }));
    const html = renderToStaticMarkup(<TasksPilotHeader role="MANAGER" totalTaskCountLabel="8 Total Tasks" summary={{
      ...data, totalLoans: 8, completedLoans: 5, programs: [{ label: 'Purchase', count: 8 }], types,
    }} />);
    const [cards, dialog] = html.split('<dialog');
    expect(cards).toContain('Remaining · 3');
    expect(cards).not.toContain('Reverse');
    expect(dialog).not.toContain('Remaining');
    for (const { label } of types) expect(dialog).toContain(label);
    expect(dialog.match(/12\.5%/g)).toHaveLength(8);
  });

  it('keeps the rest of the report visible when the type lookup fails', () => {
    const html = renderToStaticMarkup(<TasksPilotHeader role="MANAGER" totalTaskCountLabel="7 Total Tasks" summary={{ ...data, types: [], purposesFromTasks: null }} />);
    expect(html).toContain('Loan types unavailable');
    expect(html).toContain('Task purposes are unavailable');
    expect(html).toContain('Purchase');
    expect(html).not.toContain('No loans in your queues yet');
  });

  it('shows masked examples only in the optional collapsed loan purpose details', () => {
    const html = renderToStaticMarkup(<TasksPilotHeader role="LOAN_OFFICER" totalTaskCountLabel="7 Total Tasks" summary={{
      ...data, purposesFromTasks: 1, programs: [{ label: 'Unspecified', count: 3 }, { label: 'Purchase', count: 1 }],
      purposeExamples: [
        { initials: 'AB', ending: '0123', date: '08/17/2026', purpose: 'Purchase', type: 'VA' },
        { initials: 'CD', ending: '4321', date: '11/01/2026', purpose: null, type: 'FHA' },
      ],
    }} />);
    const [cards, dialog] = html.split('<dialog');
    expect(cards).not.toContain('0123');
    expect(dialog).toContain('For 1 loan with a blank purpose field');
    expect(dialog).toContain('<summary>Examples from your loans with a blank purpose field</summary>');
    expect(dialog).not.toMatch(/<details[^>]* open/);
    expect(dialog).toContain('••••0123');
    expect(dialog).toContain('<td>08/17/2026</td><td>Purchase</td><td>VA</td>');
    expect(dialog).toContain('<td>11/01/2026</td><td>—</td><td>FHA</td>');
  });

  it('preserves the admin link during loading and distinguishes unavailable from zero', () => {
    const props = { role: 'ADMIN_III', totalTaskCountLabel: 'Counting tasks…' };
    const loading = renderToStaticMarkup(<TasksPilotHeader {...props} />);
    expect(loading).toContain('aria-busy="true"');
    expect(loading.match(/tp-card motion-safe:animate-pulse/g)).toHaveLength(5);
    const unavailable = renderToStaticMarkup(<TasksPilotHeader {...props} summary={null} />);
    expect(unavailable).toContain('href="/admin/arive"');
    expect(unavailable).toContain('Loan report unavailable');
    expect(unavailable).not.toContain('0 loans');
    const empty = renderToStaticMarkup(<TasksPilotHeader {...props} summary={{
      totalLoans: 0, openLoans: 0, completedLoans: 0, loansWithAmount: 0,
      averageAmount: null, totalVolume: null, purposesFromTasks: 0, programs: [], types: [], amounts: [],
    }} />);
    expect(empty).toContain('No loans in your queues yet');
    expect(empty).not.toMatch(/NaN|Infinity|\$0\.00/);
  });
});
