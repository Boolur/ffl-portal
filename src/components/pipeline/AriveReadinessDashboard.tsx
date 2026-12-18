'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useSession } from 'next-auth/react';
import type { UserRole } from '@prisma/client';
import { ArrowRightLeft, ChevronDown, ChevronLeft, ChevronRight, CircleCheck, Clock3, Eye, FileSearch, RefreshCw, Search } from 'lucide-react';
import { getAriveReadiness } from '@/app/actions/ariveReadinessActions';
import { isAdminIII } from '@/lib/adminTiers';
import { onPortalIdentityReset } from '@/lib/portalLiveUpdates';
import type {
  ChangeArea, LaunchGroup, LaunchRow, PreviewFolder, ReadinessData, ReadinessQuery, StaffFolder,
} from '@/lib/ariveReadinessTypes';
import s from './AriveReadinessDashboard.module.css';

const folder: Record<PreviewFolder, string> = {
  PIPELINE: 'Pipeline', RESTRUCTURE: 'Restructures', FUNDING: 'Fundings', ARCHIVED: 'Archive',
};
const groups: Record<LaunchGroup, string> = {
  CHANGED: 'Would change', UNCHANGED: 'No change', REVIEW: 'Needs review', STALE: 'Stale', EXCLUDED: 'Excluded',
};
const tone: Record<LaunchGroup, string> = {
  CHANGED: s.info, UNCHANGED: s.good, REVIEW: s.warn, STALE: s.alert, EXCLUDED: '',
};
const areas: Record<ChangeArea, [string, string]> = {
  STAGE: ['Loan stage', 'Status and stage date'],
  SERVICES: ['Services', 'Title, appraisal, HOI, payoff and closing disclosure'],
  LOAN: ['Loan details', 'Borrower and loan details'],
  NOTES: ['Structured notes', 'Pending items, signing and payoff expiration'],
  LOCK: ['Rate lock', 'Rate lock fields'],
  PAYMENTS: ['Payment dates', 'Funding and payment dates'],
};
const targets = Object.keys(folder) as PreviewFolder[];
const sources = targets.filter((v): v is StaffFolder => v !== 'ARCHIVED');
const num = (value: number) => value.toLocaleString('en-US');
const count = (value: number, singular: string) => num(value) + ' ' + singular + (value === 1 ? '' : 's');
const seconds = (value: number | null) => value == null ? 'Unmeasured' : num(value) + 's';
const timestamp = (iso: string) => new Date(iso).toLocaleString('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
});

function Overview({ data }: { data: ReadinessData }) {
  const m = data.metrics;
  const held = data.groups.REVIEW + data.groups.STALE;
  const facts = [
    ['Pilot requests · last minute', num(m.requestsMinute)],
    ['Pilot requests · 24h', num(m.requests24h)],
    ['Arive limit', m.providerLimit == null ? 'Unconfirmed' :
      num(m.providerLimit) + (m.providerWindowSeconds ? ' per ' + m.providerWindowSeconds + 's' : ' · window unknown')],
    ['Throttles (429) · 24h', num(m.throttles24h)],
    ['Server errors (5xx) · 24h', num(m.errors5xx24h)],
    ['Cooldown until', m.cooldownUntil ? timestamp(m.cooldownUntil) : 'None'],
    ['Median check interval', seconds(m.p50Seconds)],
    ['95th percentile interval', seconds(m.p95Seconds)],
    ['Longest interval', seconds(m.worstSeconds)],
    ['Note timings · 24h', num(m.measuredNotes24h)],
    ['Notes over 60s · 24h', num(m.lateNotes24h)],
    ['Slowest note · 24h', seconds(m.worstNoteSeconds)],
    ['Staff enrollment', m.staffEnrollment ? 'On' : 'Off'],
    ['Staff collection', m.staffCollection ? 'On' : 'Off'],
    ['Apply staff updates', m.staffApplication ? 'On' : 'Off'],
    ['Staff request limit', m.staffLimitPerMinute == null ? 'Provider settings' : num(m.staffLimitPerMinute) + ' per minute'],
  ];
  return <div className={s.section}>
    <div className={s.inline}>
      <span className={s.badge + ' ' + (m.pilotEnabled ? s.good : s.warn)}>Pilot collection {m.pilotEnabled ? 'enabled' : 'off'}</span>
      <span className={s.badge + ' ' + (m.staffWritesAllowed ? s.alert : s.good)}>Arive writes to staff loans {m.staffWritesAllowed ? 'allowed' : 'blocked'}</span>
      {!!m.cooldownUntil && <span className={s.badge + ' ' + s.warn}>Cooldown until {timestamp(m.cooldownUntil)}</span>}
      <small>As of {timestamp(data.asOf)}</small>
    </div>
    <div className={s.metrics}>
      <div className={s.metric}>
        <div className={s.inline}><CircleCheck size={16}/>Verified matches</div>
        <strong>{num(data.verified)} <span>/ {num(data.scope)}</span></strong>
        <small>{num(data.activeVerified)} of {num(data.active)} active files verified</small>
      </div>
      <div className={s.metric}>
        <div className={s.inline}><Clock3 size={16}/>Checked within 60s</div>
        <strong>{num(data.activeFresh)} <span>/ {num(data.active)}</span></strong>
        <small>Staff Pipeline · last successful check</small>
      </div>
      <div className={s.metric}>
        <div className={s.inline}><ArrowRightLeft size={16}/>Would change</div>
        <strong>{num(data.groups.CHANGED)}</strong>
        <small>{num(data.groups.UNCHANGED)} unchanged</small>
      </div>
      <div className={s.metric}>
        <div className={s.inline}><FileSearch size={16}/>On hold</div>
        <strong>{num(held)}</strong>
        <small>{num(data.groups.REVIEW)} for review · {num(data.groups.STALE)} stale</small>
      </div>
    </div>
    <p>Only notes have measured Arive-to-screen times. {m.measuredNotes24h
      ? num(m.lateNotes24h) + ' of ' + num(m.measuredNotes24h) + ' note timings exceeded 60 seconds in the last 24 hours.'
      : 'No note timings in the last 24 hours.'} Other changes still need timing tests.</p>
    <details className={s.health}>
      <summary>Request volume, timing and staff settings</summary>
      <dl className={s.facts}>{facts.map(([label, value]) =>
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <p>Request counts include retries. Intervals measure the time between checks of active Pilot files.
        In the last 24 hours, {num(m.untimedRenders24h)} screen updates lacked a source time and could not be timed.
        The staff request limit is separate from Pilot collection.</p>
    </details>
  </div>;
}

function LoanComparison({ row }: { row: LaunchRow }) {
  const [open, setOpen] = useState(false);
  const held = row.group === 'STALE' || row.group === 'REVIEW';
  const changes = row.to && row.to !== row.from
    ? [{ field: 'folder', label: 'Folder', before: folder[row.from], after: folder[row.to] }, ...row.changes]
    : row.changes;
  return <div className={s.record}>
    <button type="button" className={s.row} aria-expanded={open} onClick={() => setOpen(!open)}>
      <span><b>{row.borrower || 'Unnamed borrower'}</b><small>{row.loanNumber ? 'Arive #' + row.loanNumber : 'No Arive number'}</small></span>
      <span>{folder[row.from]}{row.to && row.to !== row.from ? ' → ' + folder[row.to] : ''}
        <small>{row.to ? row.stage || 'No stage' : 'No projection'}</small>
      </span>
      <span><span className={s.badge + ' ' + tone[row.group]}>{groups[row.group]}</span>
        <small>{held ? 'On hold' : row.group === 'EXCLUDED' ? 'Test file' : count(changes.length, 'difference')}</small>
      </span>
      <span><small>{row.lastCheck ? timestamp(row.lastCheck) : 'No check recorded'}</small></span>
      {open ? <ChevronDown size={16}/> : <ChevronRight size={16}/>}
    </button>
    {open && <div className={s.detail}>
      <div className={s.inline}>
        <b>{row.verified ? 'Verified match' : 'Unverified match'}</b>
        {held && <span className={s.badge + ' ' + s.warn}>On hold · illustrative differences only</span>}
      </div>
      {row.reasons.length > 0 && <ul>{row.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>}
      {changes.length > 0 ? <table className={s.diff} aria-label="Field comparison">
        <thead><tr><th scope="col">Field</th><th scope="col">BISU today</th><th scope="col">Pilot preview</th></tr></thead>
        <tbody>{changes.map(change => <tr key={change.field}>
          <th scope="row">{change.label}</th><td>{change.before || '—'}</td><td>{change.after || '—'}</td>
        </tr>)}</tbody>
      </table> : <p>{row.to ? 'No field differences.' : 'No safe comparison available.'}</p>}
    </div>}
  </div>;
}

type ReportProps = {
  data: ReadinessData;
  query: ReadinessQuery;
  request: (query: ReadinessQuery) => void;
  busy: boolean;
};

export function ReadinessReport({ data, query, request, busy }: ReportProps) {
  const [term, setTerm] = useState(query.search || '');
  const [expanded, setExpanded] = useState(Boolean(query.from || query.to || query.group || query.search || query.area || query.field));
  const stageFiles = data.fields.find(entry => entry.field === 'pipelineStatus')?.total ?? 0;
  const productFiles = data.fields.find(entry => entry.field === 'program')?.total ?? 0;
  const fields = data.fields.filter(entry => !query.area || query.area === entry.area);
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  function filter(next: ReadinessQuery) {
    setTerm(next.search || '');
    setExpanded(true);
    request({ ...next, page: 1 });
  }
  return <>
    <Overview data={data}/>
    <div className={s.section}>
      <div className={s.toolbar}>
        <h3>Folder changes</h3>
        <span className={s.badge + ' ' + s.info}>{count(data.moves, 'potential move')} · all require review</span>
      </div>
      <p>Select a count to compare current and Pilot folders. Totals include matches on hold. Test files ({num(data.groups.EXCLUDED)}) appear only under Excluded.</p>
      <div className={s.layout}>
        <table className={s.matrix} aria-label="Current folders by Pilot destination">
          <thead><tr><th scope="col">Today → Pilot</th>
            {targets.map(to => <th key={to} scope="col">{folder[to]}</th>)}
            <th scope="col">Unmatched</th><th scope="col">Total</th></tr></thead>
          <tbody>{data.matrix.map(({ from, total, unmatched, targets: counts }) =>
            <tr key={from}>
              <th scope="row">{folder[from]}</th>
              {targets.map(to => <td key={to} data-column={folder[to]}>{counts[to] ?
                <button type="button" className={from !== to ? s.info : undefined} disabled={busy}
                  aria-label={folder[from] + ' to ' + folder[to] + ', ' + count(counts[to], 'loan')}
                  aria-pressed={query.from === from && query.to === to && !query.group && !query.search && !query.area}
                  onClick={() => filter({ from, to })}>{num(counts[to])}</button> : '0'}</td>)}
              <td data-column="Unmatched">{unmatched ?
                <button type="button" className={s.warn} disabled={busy}
                  aria-label={folder[from] + ' unmatched, ' + count(unmatched, 'loan')}
                  aria-pressed={query.from === from && query.to === 'UNMATCHED' && !query.group && !query.search && !query.area}
                  onClick={() => filter({ from, to: 'UNMATCHED' })}>{num(unmatched)}</button> : '0'}</td>
              <td data-column="Total"><b>{num(total)}</b></td>
            </tr>)}</tbody>
        </table>
      </div>
    </div>
    <div className={s.section}>
      <h3>Changes by field</h3>
      <p>Select a group to compare verified loans. Counts include holds, and one loan can appear in several groups.</p>
      <div className={s.areas}>
        {(Object.keys(areas) as ChangeArea[]).map(area => {
          const { total, held } = data.areas[area];
          const [label, description] = areas[area];
          return <button key={area} type="button" title={description} disabled={busy || (!total && query.area !== area)}
            aria-label={label + ', ' + count(total, 'loan') + ', ' + num(held) + ' on hold'}
            aria-pressed={query.area === area}
            onClick={() => filter(query.area === area ? { ...query, area: undefined, field: undefined } : { area })}>
            <b>{label}</b>
            <span><strong>{num(total)}</strong><small>{num(held)} on hold</small></span>
          </button>;
        })}
      </div>
      <p>Of {num(data.areas.STAGE.total)} loans with stage or timing differences, {num(stageFiles)} have a different BISU stage.</p>
      {productFiles > 0 && <p className={s.mapping}><b>Check the program mapping.</b> On {count(productFiles, 'loan')}, Pilot shows a lender product
        where BISU can show a purpose such as Purchase. Keep these fields separate during rollout.</p>}
    </div>
    <div className={s.section}>
      <div className={s.toolbar}>
        <h3>Loan comparison</h3>
        <button type="button" className={s.button} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Hide loans' : 'Compare loans'} {expanded ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}
        </button>
      </div>
      {expanded && <>
        {query.area && <p>{areas[query.area][1]} · {count(data.total, 'matching loan')}</p>}
        <form className={s.controls} onSubmit={event => { event.preventDefault(); if (!busy) filter({ ...query, search: term.trim() || undefined }); }}>
          <label className={s.search}><Search size={16}/>
            <input type="search" autoComplete="off" maxLength={120} value={term} onChange={e => setTerm(e.target.value)}
              aria-label="Borrower or Arive number" placeholder="Borrower or Arive #" disabled={busy}/>
          </label>
          <button type="submit" className={s.button} disabled={busy}>Search</button>
          <select aria-label="Comparison result" value={query.group || ''} disabled={busy}
            onChange={e => filter({ ...query, group: e.target.value as LaunchGroup || undefined,
              area: ['EXCLUDED', 'UNCHANGED'].includes(e.target.value) ? undefined : query.area,
              field: ['EXCLUDED', 'UNCHANGED'].includes(e.target.value) ? undefined : query.field,
              to: e.target.value === 'EXCLUDED' ? undefined : query.to })}>
            <option value="">All staff loans</option>
            {(Object.keys(groups) as LaunchGroup[]).map(key =>
              <option value={key} key={key}>{groups[key]} ({num(data.groups[key])})</option>)}
          </select>
          <select aria-label="Changed field" value={query.field || ''}
            disabled={busy || query.group === 'EXCLUDED' || query.group === 'UNCHANGED'}
            onChange={e => filter({ ...query, field: e.target.value || undefined })}>
            <option value="">All fields</option>
            {query.field && !fields.some(f => f.field === query.field) && <option value={query.field}>No current differences</option>}
            {fields.map(f => <option value={f.field} key={f.field}>{f.label} ({num(f.total)} · {num(f.held)} held)</option>)}
          </select>
          <select aria-label="Current folder" value={query.from || ''} disabled={busy}
            onChange={e => filter({ ...query, from: e.target.value as StaffFolder || undefined })}>
            <option value="">All current folders</option>
            {sources.map(key => <option value={key} key={key}>From {folder[key]}</option>)}
          </select>
          <select aria-label="Pilot folder" value={query.to || ''} disabled={busy || query.group === 'EXCLUDED'}
            onChange={e => filter({ ...query, to: e.target.value as ReadinessQuery['to'] || undefined })}>
            <option value="">All Pilot folders</option>
            {targets.map(key => <option value={key} key={key}>To {folder[key]}</option>)}
            <option value="UNMATCHED">Unmatched only</option>
          </select>
          <button type="button" className={s.button} disabled={busy} onClick={() => filter({})}>Clear</button>
        </form>
        <div className={s.list}>
          <div className={s.legend}><span>Borrower</span><span>Today → Pilot</span><span>Result</span><span>Last success</span></div>
          {busy ? <div className={s.empty} role="status">Checking saved files…</div> :
            data.rows.length ? data.rows.map(row => <LoanComparison key={row.id} row={row}/>) :
              <div className={s.empty}>No loans match these filters.</div>}
        </div>
        <div className={s.toolbar + ' ' + s.footer}>
          <small aria-live="polite">{count(data.total, 'result')} · Page {data.page} of {pages}</small>
          <div className={s.inline}>
            <button type="button" className={s.button} disabled={busy || data.page <= 1} onClick={() => request({ ...query, page: data.page - 1 })}>
              <ChevronLeft size={14}/> Previous</button>
            <button type="button" className={s.button} disabled={busy || data.page >= pages} onClick={() => request({ ...query, page: data.page + 1 })}>
              Next <ChevronRight size={14}/></button>
          </div>
        </div>
      </>}
    </div>
  </>;
}

function AuthorizedDashboard() {
  const [report, setReport] = useState<{ data: ReadinessData; query: ReadinessQuery } | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [revoked, setRevoked] = useState(false);
  const generation = useRef(0);
  const invalidate = useCallback(() => { generation.current++; }, []);
  const clearAccess = useCallback(() => {
    invalidate();
    setReport(null);
    setRevoked(true);
    setBusy(false);
    setError('');
  }, [invalidate]);
  const request = useCallback(async (query: ReadinessQuery) => {
    const current = ++generation.current;
    setBusy(true);
    setError('');
    try {
      const response = await getAriveReadiness(query);
      if (current !== generation.current) return;
      if (response.success) setReport({ data: response.data, query });
      else if (response.denied) clearAccess();
      else {
        setReport(null);
        setError(response.error);
      }
    } catch {
      if (current !== generation.current) return;
      setReport(null);
      setError('Could not load the preview. Refresh to try again.');
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }, [clearAccess]);

  useEffect(() => {
    const unsubscribe = onPortalIdentityReset(clearAccess);
    void request({});
    return () => { invalidate(); unsubscribe(); };
  }, [clearAccess, invalidate, request]);

  if (revoked) return null;
  return <section className={s.dashboard} aria-label="Arive rollout preview" aria-busy={busy}>
    <div className={s.header}>
      <div>
        <div className={s.eyebrow + ' ' + s.inline}><Eye size={14}/>Admin III · Read-only</div>
        <h2>Arive rollout preview</h2>
        <p>Compare staff records with saved Pilot data. Refreshing makes no changes.</p>
        <p>Includes Pipeline, Restructures and Fundings from the last 90 days or with missing funding dates.</p>
      </div>
      <button type="button" className={s.button} disabled={busy} onClick={() => void request(report?.query || {})}>
        <RefreshCw size={14}/> {busy ? 'Refreshing…' : 'Refresh preview'}
      </button>
    </div>
    {error && <div className={s.section} role="alert">{error}</div>}
    {report && <ReadinessReport {...report} request={request} busy={busy}/>}
  </section>;
}

export function AriveReadinessDashboard() {
  const { data, status } = useSession();
  const role = data?.user?.activeRole || data?.user?.role;
  if (status !== 'authenticated' || !data?.user?.id || !isAdminIII(role as UserRole)) return null;
  return <AuthorizedDashboard key={data.user.id + ':' + role}/>;
}
