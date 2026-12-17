'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Mail, MapPin, Users } from 'lucide-react';
import type { MediaAudience } from '../../lib/media';
import {
  audienceFields, branchCodes, hasMediaAudience, previewMediaAudience,
  type AudienceField, type AudiencePerson, type BranchChange,
} from '../../lib/mediaAudienceRules';
import { getRoleDisplayLabel } from '../../lib/roleLabels';
import './media-audience.css';

type Props = {
  meeting?: boolean;
  value: MediaAudience;
  onChange: (value: MediaAudience) => void;
  onRecipients: (ids: string[], emailIds: string[]) => void;
  onBusy?: (busy: boolean) => void;
};

const endpoint = '/api/media/audience';
const labels = { roles: 'Roles', teams: 'Teams', branches: 'Branches', people: 'People' };
const empty: MediaAudience = { roles: [], teams: [], branches: [], people: [] };
const roleLabel = (id: string) => {
  if (id === 'LOAN_OFFICER') return 'Loan Officer';
  if (id === 'DISCLOSURE_SPECIALIST') return 'Disclosure Specialist';
  if (id === 'MANAGER') return 'Manager';
  return getRoleDisplayLabel(id);
};
const matches = (text: string, search: string) => text.toLowerCase().includes(search.trim().toLowerCase());
const describe = (person: AudiencePerson) => [person.roles.map(roleLabel).join(', '), person.branch].filter(Boolean).join(' · ');

type Option = { id: string; name: string; detail?: string; count?: number };
function optionsFor(field: AudienceField, people: AudiencePerson[]): Option[] {
  if (field === 'people') return people.map(p => ({ id: p.id, name: p.name, detail: describe(p) }));
  const options = new Map<string, Option>();
  function add(id: string, name: string) {
    options.set(id, { id, name, count: (options.get(id)?.count ?? 0) + 1 });
  }
  for (const person of people) {
    if (field === 'roles') person.roles.forEach(role => add(role, roleLabel(role)));
    if (field === 'teams') person.teams.forEach(team => add(team.id, team.name));
    if (field === 'branches' && person.branch) add(person.branch, person.branch);
  }
  return [...options.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function Search({ value, onChange, placeholder }: {
  value: string; onChange: (value: string) => void; placeholder: string;
}) {
  return <input type="search" value={value} onChange={event => onChange(event.target.value)}
    onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }}
    aria-label={placeholder} placeholder={placeholder} />;
}

type DistributionList = { id: string; name: string };
type ListMembers = { people: string[]; unmatched: number };

// Each list selection mounts a fresh lookup. Changing lists or leaving the tab
// aborts the previous request and clears its preview before another can be added.
function useDistributionLookup<T>(url: string) {
  const [result, setResult] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(url, { cache: 'no-store', signal: controller.signal }).then(async response => {
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) setError(data.error || 'Could not load distribution lists.');
      else setResult(data);
    }).catch(() => {
      if (!controller.signal.aborted) setError('Could not reach Microsoft. Try again or choose people directly.');
    });
    return () => controller.abort();
  }, [url, revision]);
  const status = error ? <div className="ma-actions">
    <span className="ma-error" role="alert">{error}</span>
    <button type="button" onClick={() => { setError(''); setRevision(n => n + 1); }}>Retry</button>
  </div> : <span className="me-hint" role="status">Loading from Microsoft…</span>;
  return { result, status };
}

type ListProps = Pick<Props, 'value' | 'onChange'> & { directory: AudiencePerson[] };

export function distributionSelection(value: MediaAudience, directory: AudiencePerson[], members: ListMembers) {
  const ids = new Set(members.people);
  const matched = directory.filter(person => ids.has(person.id));
  const people = [...new Set([...value.people, ...matched.map(person => person.id)])];
  return {
    matched, skipped: members.unmatched + ids.size - matched.length,
    next: { ...value, people }, additions: people.length - value.people.length,
  };
}

function DistributionMembers({ id, value, directory, onChange }: ListProps & { id: string }) {
  const { result, status } = useDistributionLookup<ListMembers>('/api/media/groups?id=' + encodeURIComponent(id));
  if (!result) return status;
  return <DistributionPreview value={value} directory={directory} onChange={onChange} members={result} />;
}

export function DistributionPreview({ value, directory, onChange, members }: ListProps & { members: ListMembers }) {
  const { matched, skipped, next, additions } = distributionSelection(value, directory, members);
  return <>
    {skipped > 0 && <div className="ma-warning" role="alert">
      {skipped === 1 ? '1 member' : skipped + ' members'} could not be matched to eligible staff and will be skipped.
    </div>}
    {matched.length ? <>
      <div className="ma-list" role="list" aria-label="Distribution list preview">
        {matched.map(person => <div className="ma-row" role="listitem" key={person.id}>
          <span>{person.name}</span>
          {!person.canEmail && <small>Portal only</small>}
          {value.people.includes(person.id) && <small>In People</small>}
        </div>)}
      </div>
      {additions ? <button type="button" className="me-secondary" onClick={() => onChange(next)}>
        Add {additions} to People
      </button> : <strong role="status">All matching members are in People.</strong>}
    </> : <span className="me-hint">No eligible staff in this list.</span>}
  </>;
}

function DistributionPicker(props: ListProps) {
  const { result, status } = useDistributionLookup<{ groups: DistributionList[] }>('/api/media/groups');
  const [id, setId] = useState('');
  if (!result) return status;
  if (!result.groups.length) return <span className="me-hint">No Microsoft distribution lists available.</span>;
  return <>
    <label>Microsoft distribution list
      <select value={id} onChange={event => setId(event.target.value)}>
        <option value="">Choose a list</option>
        {result.groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
      </select>
    </label>
    <span className="me-hint">Review the current members, then add them to People. Later list changes won’t update this meeting.</span>
    {id && <DistributionMembers key={id} id={id} {...props} />}
  </>;
}

function BranchEditor({ people, onClose, onRefresh }: {
  people: AudiencePerson[]; onClose: (updated: AudiencePerson[]) => void; onRefresh: () => void;
}) {
  const [search, setSearch] = useState('');
  const [pending, setPending] = useState(new Map<string, string | null>());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const visible = people.filter(p => matches(p.name + ' ' + describe(p), search));
  const changes: BranchChange[] = people.flatMap(p =>
    pending.has(p.id) ? [{ userId: p.id, from: p.branch, to: pending.get(p.id) ?? null }] : []);

  async function save() {
    if (saving || !changes.length) return;
    setSaving(true);
    setError('');
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ changes }),
      });
      const result = await response.json();
      if (!response.ok || result.saved !== changes.length) {
        setError(result.error || 'Could not save branches. Check your selection.');
        return;
      }
      onClose(people.map(person => pending.has(person.id)
        ? { ...person, branch: pending.get(person.id) ?? null } : person));
    } catch {
      setError('Could not confirm changes. Refresh the list to check your branches.');
    } finally {
      setSaving(false);
    }
  }

  return <div className="ma-panel">
    <strong>Manage branches</strong>
    <span className="me-hint">Saving updates the shared list for future events. Each person can belong to one branch.</span>
    <Search value={search} onChange={setSearch} placeholder="Find staff by name, role or branch" />
    <div className="ma-list">
      {visible.map(person => <label key={person.id} className="ma-row">
        <span>{person.name}<small>{describe(person)}</small></span>
        <select disabled={saving} value={(pending.has(person.id) ? pending.get(person.id) : person.branch) ?? ''}
          aria-label={'Branch for ' + person.name} onChange={event => {
            const next = new Map(pending);
            const branch = event.target.value || null;
            if (branch === person.branch) next.delete(person.id);
            else next.set(person.id, branch);
            setPending(next);
          }}>
          <option value="">Unassigned</option>
          {branchCodes.map(code => <option key={code}>{code}</option>)}
        </select>
      </label>)}
      {!visible.length && <span className="me-hint">No matching staff.</span>}
    </div>
    {error && <span className="ma-error" role="alert">{error}</span>}
    <div className="ma-actions">
      <button type="button" disabled={saving} onClick={() => onClose(people)}>Cancel</button>
      {error && <button type="button" disabled={saving} onClick={onRefresh}>Refresh list</button>}
      <button type="button" className="me-primary" onClick={save} disabled={saving || !changes.length}>
        {saving ? 'Saving…' : 'Save branches (' + changes.length + ')'}
      </button>
    </div>
  </div>;
}

export function AudiencePreview({ recipients, meeting }: { recipients: AudiencePerson[]; meeting?: boolean }) {
  const emailCount = recipients.filter(person => person.canEmail).length;
  return <div className="ma-preview">
    <strong aria-live="polite">{recipients.length === 1 ? '1 person' : recipients.length + ' people'} · {emailCount} eligible for email</strong>
    <div className="ma-list" role="list" aria-label="Audience preview">
      {recipients.map(person => <div className="ma-row" role="listitem" key={person.id}>
        <span>{person.name}<small>{describe(person)}</small></span>
        {!person.canEmail && <small>Portal only</small>}
      </div>)}
    </div>
    <span className="me-hint">Only selected staff and Media editors can see this {meeting ? 'meeting' : 'event'}. Email requires a verified work address and notifications turned on.</span>
  </div>;
}

export function MediaAudiencePicker({ meeting, value, onChange, onRecipients, onBusy }: Props) {
  const [directory, setDirectory] = useState<AudiencePerson[] | null>(null);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const [managing, setManaging] = useState(false);
  const [tab, setTab] = useState<AudienceField | 'lists'>(meeting ? 'people' : 'roles');
  const field = tab === 'lists' ? 'people' : tab;
  const [search, setSearch] = useState('');
  const selected = hasMediaAudience(value);
  const needsDirectory = !directory && (open || selected);
  const people = directory ?? [];
  const { stale, recipients, available } = previewMediaAudience(value, people);
  // Avoid a callback loop when the editor passes a new function on render.
  const lastPreview = useRef('');
  useEffect(() => {
    const ids = recipients.map(p => p.id).sort();
    const emailIds = recipients.filter(p => p.canEmail).map(p => p.id).sort();
    const signature = JSON.stringify([ids, emailIds]);
    if (lastPreview.current === signature) return;
    lastPreview.current = signature;
    onRecipients(ids, emailIds);
  }, [recipients, onRecipients]);

  useEffect(() => {
    if (!needsDirectory) return;
    const controller = new AbortController();
    void fetch(endpoint, { cache: 'no-store', signal: controller.signal }).then(async response => {
      const result = await response.json();
      if (!response.ok || !Array.isArray(result.people)) throw Error();
      if (!controller.signal.aborted) {
        setError('');
        setDirectory(result.people);
      }
    }).catch(() => {
      if (!controller.signal.aborted) setError('Could not load the staff directory.');
    });
    return () => controller.abort();
  }, [needsDirectory, revision]);

  function manageBranches(active: boolean) {
    setManaging(active);
    onBusy?.(active);
  }
  function refresh() {
    manageBranches(false);
    setDirectory(null);
    setError('');
    setRevision(r => r + 1);
  }
  function toggle(id: string) {
    const current = value[field];
    onChange({ ...value, [field]: current.includes(id) ? current.filter(x => x !== id) : [...current, id] });
  }

  const options = optionsFor(field, people);
  const visible = options.filter(option => matches(option.name + ' ' + (option.detail ?? ''), search));
  const heading = meeting ? 'Invitees' : 'Event audience';
  return <section className="ma-picker" aria-label={heading}>
    <button className="ma-toggle" type="button" aria-expanded={open} disabled={managing} onClick={() => setOpen(!open)}>
      <Users size={17} aria-hidden /> {heading}
      <span>{!selected ? (meeting ? 'Choose people' : 'All staff') : !directory || stale ? 'Review' :
        recipients.length === 1 ? '1 person' : recipients.length + ' people'}</span>
      <ChevronDown size={16} aria-hidden />
    </button>
    {!selected && <div className="me-hint">{meeting ? 'Invite people by name, distribution list, role, team or branch.' :
      'All staff can see this event when published. Choose an audience to limit access or send invitations.'}</div>}
    {error && needsDirectory && <div className="ma-actions">
      <span className="ma-error" role="alert">{error}</span>
      <button type="button" onClick={refresh}>Retry</button>
    </div>}
    {needsDirectory && !error && <span className="me-hint" role="status">Loading staff…</span>}
    {directory && selected && stale && !managing && <div className="ma-error" role="alert">
      A person or group is no longer available. Review your selection before saving.
      <button type="button" onClick={() => onChange(available)}>
        {hasMediaAudience(available) ? 'Remove unavailable selections' : 'Clear audience'}
      </button>
    </div>}
    {open && directory && !managing && <div className="ma-panel">
      <span className="me-hint">Select any combination. People in more than one group count once.</span>
      <div className="ma-tabs" role="group" aria-label="Select audience by">
        {audienceFields.map(key => <button key={key} type="button" aria-pressed={tab === key}
          onClick={() => { setTab(key); setSearch(''); }}>
          {labels[key]}{value[key].length > 0 && <span>{value[key].length}</span>}
        </button>)}
        {meeting && <button type="button" aria-label="Distribution lists" aria-pressed={tab === 'lists'}
          onClick={() => { setTab('lists'); setSearch(''); }}><Mail size={14} aria-hidden />Lists</button>}
      </div>
      {tab === 'lists' && <DistributionPicker value={value} directory={people} onChange={onChange} />}
      {field === 'teams' && <span className="me-hint">Teams include active members and managers.</span>}
      {field === 'branches' && <button type="button" className="me-secondary" onClick={() => manageBranches(true)}>
        <MapPin size={15} aria-hidden />Manage branches
      </button>}
      {tab !== 'lists' && (field === 'people' || options.length > 12) && <Search value={search} onChange={setSearch}
        placeholder={'Search ' + labels[field].toLowerCase()} />}
      {tab !== 'lists' && <div className={'ma-list' + (field === 'people' ? '' : ' ma-multi')}>
        {visible.map(option => <label key={option.id} className="ma-row">
          <input type="checkbox" checked={value[field].includes(option.id)} onChange={() => toggle(option.id)} />
          <span>{option.name}{option.detail && <small>{option.detail}</small>}</span>
          {option.count && <small>{option.count}</small>}
        </label>)}
        {!visible.length && <span className="me-hint">{!options.length && field === 'branches'
          ? 'Assign staff to CA, NV or another state to invite a whole branch.' : 'No matching ' + labels[field].toLowerCase() + '.'}</span>}
      </div>}
      {selected && !stale && <button type="button" onClick={() => onChange(empty)}>Clear audience</button>}
    </div>}
    {managing && <BranchEditor people={people} onClose={updated => {
      setDirectory(updated);
      manageBranches(false);
      setSearch('');
    }} onRefresh={refresh} />}
    {recipients.length > 0 && <AudiencePreview recipients={recipients} meeting={meeting} />}
  </section>;
}
