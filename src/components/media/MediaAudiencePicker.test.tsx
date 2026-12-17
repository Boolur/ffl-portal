import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AudiencePreview, MediaAudiencePicker } from './MediaAudiencePicker';
import { previewMediaAudience } from '../../lib/mediaAudienceRules';

const empty = { roles: [], teams: [], branches: [], people: [] };
const people = [
  { id: 'a', name: 'Dee Clark', roles: ['LOAN_OFFICER', 'ADMIN_III'], teams: [], branch: 'CA', canEmail: true },
  { id: 'b', name: 'Chris Cole', roles: ['MANAGER'], teams: [], branch: 'CA', canEmail: false },
  { id: 'c', name: 'Kit Allen', roles: ['PROCESSOR_JR'], teams: [], branch: 'NV', canEmail: true },
];

describe('event audience preview', () => {
  it('shows the visibility default before the editor chooses a group', () => {
    const html = renderToStaticMarkup(
      <MediaAudiencePicker value={empty} onChange={vi.fn()} onRecipients={vi.fn()} />
    );
    expect(html).toContain('All Pilot users');
    expect(html).toContain('Choose an audience');
    expect(html).not.toContain('Loading staff');
  });

  it('lists each person once and distinguishes portal access from email eligibility', () => {
    const { recipients } = previewMediaAudience({
      ...empty, roles: ['LOAN_OFFICER', 'ADMIN_III'], people: ['a'], branches: ['CA'],
    }, people);
    const html = renderToStaticMarkup(<AudiencePreview recipients={recipients} />);
    expect(html).toContain('2 people');
    expect(html).toContain('1 eligible for email');
    expect(html.match(/Dee Clark/g)).toHaveLength(1);
    expect(html).toContain('Loan Officer, Admin III');
    expect(html).toContain('Chris Cole');
    expect(html).toContain('Portal only');
    expect(html).not.toContain('Kit Allen');
  });

  it('blocks stale selections until an editor reviews the remaining audience', () => {
    const preview = previewMediaAudience({ ...empty, branches: ['NV'], people: ['a', 'inactive'] }, people);
    expect(preview.stale).toBe(true);
    expect(preview.recipients).toEqual([]);
    expect(preview.available).toEqual({ ...empty, branches: ['NV'], people: ['a'] });
    expect(previewMediaAudience(preview.available, people).recipients.map(p => p.id)).toEqual(['a', 'c']);
  });
});
