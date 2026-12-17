import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AudiencePreview, DistributionPreview, distributionSelection, MediaAudiencePicker } from './MediaAudiencePicker';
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
    expect(html).toContain('All staff');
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

describe('meeting distribution lists', () => {
  it('offers lists on meetings without changing the default event audience', () => {
    const props = { value: empty, onChange: vi.fn(), onRecipients: vi.fn() };
    expect(renderToStaticMarkup(<MediaAudiencePicker {...props} meeting />)).toContain('distribution list');
    expect(renderToStaticMarkup(<MediaAudiencePicker {...props} />)).not.toContain('distribution list');
  });

  it('merges a snapshot into People, retaining existing filters and preventing duplicate invites', () => {
    const value = { roles: ['LOAN_OFFICER'], branches: ['NV'], teams: ['west'], people: ['c'] };
    const directory = people.map(p => ({ ...p, teams: [{ id: 'west', name: 'West' }] }));
    const members = { people: ['c', 'b', 'b', 'a'], unmatched: 0 };
    const { next, additions } = distributionSelection(value, directory, members);
    expect(next).toEqual({ ...value, people: ['c', 'a', 'b'] });
    expect(additions).toBe(2);
    expect(value.people).toEqual(['c']);
    expect(distributionSelection(next, directory, members).additions).toBe(0);
    expect(previewMediaAudience(next, directory).recipients.map(p => p.id)).toEqual(['a', 'b', 'c']);
    expect(previewMediaAudience({ ...next, ...empty, people: next.people.filter(id => id !== 'b') }, directory)
      .recipients.map(p => p.id)).toEqual(['a', 'c']);
  });

  it('previews unmatched and stale accounts before adding and distinguishes portal-only staff', () => {
    const members = { people: ['a', 'b', 'inactive'], unmatched: 2 };
    const onChange = vi.fn();
    const html = renderToStaticMarkup(<DistributionPreview
      value={{ ...empty, people: ['a'] }} directory={people} members={members} onChange={onChange} />);
    expect(html).toContain('3 members could not be matched');
    expect(html).toContain('In People');
    expect(html).toContain('Portal only');
    expect(html).toContain('Add 1 to People');
    expect(html).not.toContain('inactive');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('offers no action when the list is empty or every member is already included', () => {
    for (const ids of [[], ['a']]) {
      const html = renderToStaticMarkup(<DistributionPreview value={{ ...empty, people: ['a'] }}
        directory={people} members={{ people: ids, unmatched: 0 }} onChange={vi.fn()} />);
      expect(html).not.toContain('<button');
      expect(html).toContain(ids.length ? 'All matching members' : 'No eligible staff');
    }
  });
});
