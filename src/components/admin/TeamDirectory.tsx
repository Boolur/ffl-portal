'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import { BriefcaseBusiness, Check, CheckSquare, ChevronDown, ChevronRight, Copy, LayoutGrid, List, Mail, Search, UsersRound, X } from 'lucide-react';
import type { TeamMemberSummary } from '@/app/actions/teamActions';
import { getRoleDisplayLabel } from '@/lib/roleLabels';
import { TeamDialog } from './TeamDialog';
import './teamDirectory.css';

type Contact = Pick<TeamMemberSummary, 'name' | 'role' | 'email'>;
type DirectoryProps =
  | { members: Contact[]; onManage?: never }
  | { members: TeamMemberSummary[]; onManage: (member: TeamMemberSummary) => void };

export function roleTitle(role: string) {
  return getRoleDisplayLabel(role).replace(/\b[A-Z]{4,}\b/g, word => word[0] + word.slice(1).toLowerCase());
}

export function Avatar({ name }: { name: string }) {
  const words = name.trim().split(/\s+/);
  const initials = (words[0][0] || '') + (words.length > 1 ? words[words.length - 1][0] : '');
  const color = Array.from(name).reduce((sum, char) => sum + char.charCodeAt(0), 0) % 6;
  return <span aria-hidden="true" className={'team-avatar team-tone-' + color}>{initials.toUpperCase() || <UsersRound size={19}/>}</span>;
}

export function ContactEmail({ email }: { email: string }) {
  const [status, setStatus] = useState('');
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(''), 2400);
    return () => window.clearTimeout(timer);
  }, [status]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(email);
      setStatus('Copied');
    } catch {
      setStatus('Select the email to copy');
    }
  }

  return <div className="team-email">
    <Mail size={15} aria-hidden="true"/>
    <a title={email} href={'mailto:' + encodeURIComponent(email).replace('%40', '@')}>{email}</a>
    <button type="button" className="team-icon" title="Copy Email" aria-label={'Copy email for ' + email} onClick={copy}>
      {status === 'Copied' ? <Check size={16}/> : <Copy size={15}/>}
    </button>
    <span role="status" className="team-copy-status">{status}</span>
  </div>;
}

export function TeamDirectory({ members, onManage }: DirectoryProps) {
  const [search, setSearch] = useState('');
  const [role, setRole] = useState('');
  const [status, setStatus] = useState('');
  const [list, setList] = useState(false);
  const [selected, select] = useState<Contact | null>(null);
  const id = useId();
  const roles = useMemo(() => Array.from(new Set(members.map(m => roleTitle(m.role)))).sort(), [members]);
  const filtered = useMemo(() => {
    const terms = search.trim().toLowerCase().split(/\s+/);
    return members.filter(m => {
      if (role && roleTitle(m.role) !== role) return false;
      if (status && 'active' in m && m.active !== (status === 'active')) return false;
      const text = [m.name, m.email, roleTitle(m.role)].join(' ').toLowerCase();
      return terms.every(term => text.includes(term));
    });
  }, [members, search, role, status]);
  const hasFilters = Boolean(search || role || status);
  function reset() { setSearch(''); setRole(''); setStatus(''); }

  return <section className="team-directory" aria-labelledby={id}>
    <header className="team-heading">
      <div>
        <h1 id={id}>Team</h1>
        <p>{onManage ? 'View member profiles, loans, and assigned tasks.' : 'Find a teammate and get in touch.'}</p>
      </div>
      <div className="team-view" role="group" aria-label="Directory layout">
        <button type="button" aria-label="Grid view" title="Grid View" aria-pressed={!list} onClick={() => setList(false)}><LayoutGrid size={17}/></button>
        <button type="button" aria-label="List view" title="List View" aria-pressed={list} onClick={() => setList(true)}><List size={18}/></button>
      </div>
    </header>
    <div className="team-toolbar">
      <label className="team-search"><Search size={17}/>
        <input type="search" aria-label="Search team" placeholder="Search by name, role, or email" value={search} onChange={e => setSearch(e.target.value)}/>
      </label>
      <label className="team-select">
        <select aria-label="Filter by role" value={role} onChange={e => setRole(e.target.value)}>
          <option value="">All Roles</option>
          {roles.map(label => <option key={label}>{label}</option>)}
        </select>
        <ChevronDown size={16}/>
      </label>
      {onManage && <label className="team-select">
        <select aria-label="Filter by status" value={status} onChange={e => setStatus(e.target.value)}>
          <option value="">All Statuses</option><option value="active">Active</option><option value="inactive">Inactive</option>
        </select>
        <ChevronDown size={16}/>
      </label>}
    </div>
    <div className="team-count">
      <span role="status">{filtered.length}{hasFilters && ' of ' + members.length} {(!hasFilters ? filtered.length : members.length) === 1 ? 'Member' : 'Members'}</span>
      {hasFilters && <button type="button" onClick={reset}><X size={14}/>Clear Filters</button>}
    </div>
    {filtered.length === 0 ? <div className="team-empty">
      <UsersRound size={25}/><h2>{hasFilters ? 'No Matching Members' : 'No Team Members Yet'}</h2>
      {hasFilters && <p>Try a different name or clear the filters.</p>}
    </div> : <ul className={list ? 'team-people team-list' : 'team-people'}>
      {filtered.map(person => {
        const admin = onManage && 'loanCount' in person ? person as TeamMemberSummary : null;
        const name = person.name || person.email;
        return <li key={person.email} className="team-person">
          <button type="button" className="team-profile" onClick={() => admin && onManage ? onManage(admin) : select(person)}
            aria-label={'View ' + name} aria-haspopup="dialog">
            <Avatar name={name}/>
            <span className="team-identity">
              <strong title={name}>{name}</strong>
              <span>{roleTitle(person.role)}{admin && !admin.active && <em>Inactive</em>}</span>
            </span>
            <ChevronRight size={17} aria-hidden="true"/>
          </button>
          <ContactEmail email={person.email}/>
          {admin && <div className="team-work">
            <span><BriefcaseBusiness size={15}/>{admin.loanCount} {admin.loanCount === 1 ? 'Loan' : 'Loans'}</span>
            <span><CheckSquare size={15}/>{admin.taskCount} {admin.taskCount === 1 ? 'Task' : 'Tasks'}</span>
          </div>}
        </li>;
      })}
    </ul>}
    {selected && !onManage && <TeamDialog title="Team Member" onClose={() => select(null)}>
      <div className="team-contact-detail">
        <Avatar name={selected.name}/>
        <h3>{selected.name}</h3>
        <p>{roleTitle(selected.role)}</p>
        <ContactEmail email={selected.email}/>
      </div>
    </TeamDialog>}
  </section>;
}
