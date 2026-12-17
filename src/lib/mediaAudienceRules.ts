import type { MediaAudience } from './media';

export type AudiencePerson = {
  id: string;
  name: string;
  roles: string[];
  teams: { id: string; name: string }[];
  branch: string | null;
  canEmail: boolean;
};

export const audienceFields = ['roles', 'teams', 'branches', 'people'] as const;
export type AudienceField = typeof audienceFields[number];
export const branchCodes = 'CA NV AL AK AZ AR CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ');
export type BranchChange = { userId: string; from: string | null; to: string | null };

export function validMediaAudience(value: unknown): value is MediaAudience {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== audienceFields.length) return false;
  return audienceFields.every(key => {
    const values = (value as MediaAudience)[key];
    return Array.isArray(values) && values.length <= 2000 && new Set(values).size === values.length &&
      values.every(id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id));
  });
}

export const hasMediaAudience = (value: MediaAudience) => audienceFields.some(key => value[key].length);

// The same union drives the editor preview and the server's recipient snapshot.
// A stale selection invalidates the whole preview, even if other groups match.
export function previewMediaAudience(value: MediaAudience, people: AudiencePerson[]) {
  const selected = {
    roles: new Set(value.roles), teams: new Set(value.teams),
    branches: new Set(value.branches), people: new Set(value.people),
  };
  const matched = new Set<string>();
  const matches = (field: AudienceField, id: string) => {
    if (!selected[field].has(id)) return false;
    matched.add(field + '/' + id);
    return true;
  };
  const recipients = people.filter(person => {
    // Check every category, including overlapping roles or teams.
    const hits = [
      matches('people', person.id),
      person.branch && matches('branches', person.branch),
      ...person.roles.map(id => matches('roles', id)),
      ...person.teams.map(team => matches('teams', team.id)),
    ];
    return hits.some(Boolean);
  });
  const available: MediaAudience = { roles: [], teams: [], branches: [], people: [] };
  for (const field of audienceFields) {
    available[field] = value[field].filter(id => matched.has(field + '/' + id));
  }
  const stale = audienceFields.some(field => value[field].length !== available[field].length);
  return { recipients: stale ? [] : recipients, stale, available };
}
