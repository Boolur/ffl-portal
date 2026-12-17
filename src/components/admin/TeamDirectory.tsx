'use client';

import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { ArrowUpRight, BriefcaseBusiness, Check, CheckSquare, ChevronDown, ChevronRight, Copy, LayoutGrid, List, Mail, Phone, Search, UsersRound, X } from 'lucide-react';
import type { TeamMemberSummary } from '@/app/actions/teamActions';
import { getTeamProfileDetails } from '../../app/actions/teamProfileActions';
import { getRoleDisplayLabel } from '@/lib/roleLabels';
import { TeamDialog } from './TeamDialog';
import { useTeamPortraits, useTeamProfiles } from './TeamProfilesProvider';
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

type Profiles = NonNullable<ReturnType<typeof useTeamProfiles>>;

function nmlsId(value?: string) {
  const id = value?.trim().replace(/^(?:NMLS\s*)?#?\s*/i, '');
  return id && /^\d{1,10}$/.test(id) ? id : undefined;
}

// Only presentation changes. Actions receive the original account object.
function displayMember(member: Contact, profiles: Profiles | null) {
  const profile = profiles?.[member.email.trim().toLowerCase()];
  const email = profile?.email?.trim() || member.email;
  return {
    ...profile,
    email,
    name: profile?.name?.trim() || member.name || email,
    title: profile?.title?.trim() || roleTitle(member.role),
    nmls: nmlsId(profile?.nmls),
  };
}

function portraitUrl(value: string | undefined, profileLink = false) {
  if (!value) return;
  if (!profileLink && value.startsWith('data:image/webp;base64,')) return value;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return;
    if (profileLink && !['www.bisuhomeloans.com', 'bisuhomeloans.com'].includes(url.host)) return;
    return value;
  } catch { return; }
}

function Portrait({ name, photoUrl, fallbackPhotoUrl, large = false }: {
  name: string; photoUrl?: string; fallbackPhotoUrl?: string; large?: boolean;
}) {
  const [failed, setFailed] = useState<string[]>([]);
  const src = [portraitUrl(photoUrl), portraitUrl(fallbackPhotoUrl)].find(url => url && !failed.includes(url));
  return <span className="team-portrait" aria-hidden="true">
    {src
      // Signed portraits must not be proxied or cached by the image optimizer.
      // eslint-disable-next-line @next/next/no-img-element
      ? <img src={src} alt="" width={large ? 300 : 184} height={large ? 300 : 184}
          loading={large ? 'eager' : 'lazy'} decoding="async" referrerPolicy="no-referrer"
          onError={() => setFailed(previous => [...previous, src])}/>
      : <Avatar name={name}/>}
  </span>;
}

type Details = Awaited<ReturnType<typeof getTeamProfileDetails>>;

function workPhone(value?: string) {
  if (!value || !/^\+?[\d().\s-]+$/.test(value)) return;
  const digits = value.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  if (!/^\d{10}$/.test(digits)) return;
  return { href: 'tel:+1' + digits, label: '(' + digits.slice(0, 3) + ') ' + digits.slice(3, 6) + '-' + digits.slice(6) };
}

export function TeamProfileDetails({ member, profiles, children }: {
  member: Contact; profiles: Profiles; children?: ReactNode;
}) {
  const portraits = useTeamPortraits();
  const info = displayMember(member, profiles);
  const href = portraitUrl(info.profileUrl, true);
  const [loaded, setLoaded] = useState<{ email: string; details: Details }>();
  const email = member.email;
  useEffect(() => {
    let current = true;
    getTeamProfileDetails(email).then(details => {
      if (current) setLoaded({ email, details });
    }).catch(() => {
      if (current) setLoaded({ email, details: {} });
    });
    return () => { current = false; };
  }, [email]);
  const details = loaded?.email === email ? loaded.details : undefined;
  const phone = workPhone(details?.phone) || workPhone(info.phone);
  const nmls = nmlsId(details?.nmls) || info.nmls;
  const bio = details?.bio?.trim() || info.bio?.trim();
  const facts = [
    ['Location', details?.city?.trim()],
    ['Specialties', details?.specialties?.join(' · ')],
    ['Languages', details?.languages?.join(', ')],
    ['Licensed in', details?.licensedStates?.join(', ')],
  ].filter(([, value]) => value);
  return <div className="team-profile-detail">
    <div className="team-profile-bio">
      {portraits ? <Portrait name={info.name} photoUrl={info.photoUrl} fallbackPhotoUrl={info.fallbackPhotoUrl} large/>
        : <Avatar name={info.name}/>}
      <div>
        <h3>{info.name}</h3>
        <p>{info.title}</p>
        {nmls && <span className="team-nmls">{'NMLS #' + nmls}</span>}
        {href && <a className="team-external" href={href} target="_blank" rel="noopener noreferrer">
          View BISU Profile <ArrowUpRight size={16} aria-hidden="true"/>
        </a>}
      </div>
    </div>
    <ContactEmail email={info.email}/>
    {phone && <a className="team-phone" href={phone.href}>
      <Phone size={15} aria-hidden="true"/>{phone.href === 'tel:+18555173388' && 'BISU main line '}{phone.label}
    </a>}
    {!details && <p className="team-profile-loading" role="status">Loading contact details…</p>}
    {facts.length > 0 && <dl className="team-profile-facts">
      {facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>}
    {bio && <p className="team-profile-summary">{bio}</p>}
    {children}
  </div>;
}

export function TeamDirectory({ members, onManage }: DirectoryProps) {
  const profiles = useTeamProfiles();
  const portraits = useTeamPortraits();
  const [search, setSearch] = useState('');
  const [titleFilter, setTitle] = useState('');
  const [status, setStatus] = useState('');
  const [list, setList] = useState(false);
  const [selectedEmail, select] = useState<string | null>(null);
  const selected = members.find(member => member.email === selectedEmail);
  const id = useId();
  const entries = useMemo(() => members.map(person => ({ person, info: displayMember(person, profiles) })), [members, profiles]);
  const titles = useMemo(() => Array.from(new Set(entries.map(({ info }) => info.title))).sort(), [entries]);
  const currentTitle = titles.includes(titleFilter) ? titleFilter : '';
  const filtered = useMemo(() => {
    const terms = search.trim().toLowerCase().split(/\s+/);
    return entries.filter(({ person: m, info }) => {
      if (currentTitle && info.title !== currentTitle) return false;
      if (status && 'active' in m && m.active !== (status === 'active')) return false;
      const text = [info.name, info.email, info.title, info.nmls && 'NMLS #' + info.nmls].join(' ').toLowerCase();
      return terms.every(term => text.includes(term));
    });
  }, [entries, search, currentTitle, status]);
  const hasFilters = Boolean(search || currentTitle || status);
  function reset() { setSearch(''); setTitle(''); setStatus(''); }

  return <section className={portraits ? 'team-directory team-portraits' : 'team-directory'} aria-labelledby={id}>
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
        <input type="search" aria-label="Search team" placeholder="Name, title, email, or NMLS" value={search} onChange={e => setSearch(e.target.value)}/>
      </label>
      <label className="team-select">
        <select aria-label="Filter by title" value={currentTitle} onChange={e => setTitle(e.target.value)}>
          <option value="">All Titles</option>
          {titles.map(label => <option key={label}>{label}</option>)}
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
      {filtered.map(({ person, info }) => {
        const admin = onManage && 'loanCount' in person ? person as TeamMemberSummary : null;
        const { name, title, nmls, photoUrl, email } = info;
        return <li key={person.email} className="team-person">
          <button type="button" className="team-profile" onClick={() => admin && onManage ? onManage(admin) : select(person.email)}
            aria-label={'View ' + name} aria-haspopup="dialog">
            {portraits ? <Portrait name={name} photoUrl={photoUrl} fallbackPhotoUrl={info.fallbackPhotoUrl}/> : <Avatar name={name}/>}
            <span className="team-identity">
              <strong title={name}>{name}</strong>
              <span>{title}{admin && !admin.active && <em>Inactive</em>}</span>
              {nmls && <span className="team-nmls">{'NMLS #' + nmls}</span>}
            </span>
            <ChevronRight size={17} aria-hidden="true"/>
          </button>
          <ContactEmail email={email}/>
          {admin && <div className="team-work">
            <span><BriefcaseBusiness size={15}/>{admin.loanCount} {admin.loanCount === 1 ? 'Loan' : 'Loans'}</span>
            <span><CheckSquare size={15}/>{admin.taskCount} {admin.taskCount === 1 ? 'Task' : 'Tasks'}</span>
          </div>}
        </li>;
      })}
    </ul>}
    {selected && !onManage && <TeamDialog title="Team Member" onClose={() => select(null)}>
      {profiles ? <TeamProfileDetails member={selected} profiles={profiles}/> : <div className="team-contact-detail">
        <Avatar name={selected.name}/>
        <h3>{selected.name}</h3>
        <p>{roleTitle(selected.role)}</p>
        <ContactEmail email={selected.email}/>
      </div>}
    </TeamDialog>}
  </section>;
}
