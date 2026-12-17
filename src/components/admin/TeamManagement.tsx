'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, ArrowRightLeft, BriefcaseBusiness, CheckCircle2, FileText, ListChecks, Loader2, Trash2 } from 'lucide-react';
import { getMemberDetails, reassignLoans, type MemberDetails, type TeamMemberSummary } from '@/app/actions/teamActions';
import { deleteTask } from '@/app/actions/taskActions';
import { deleteUser } from '@/app/actions/userActions';
import { getTaskAttachmentDownloadUrl } from '@/app/actions/attachmentActions';
import { FormatDate, FormatNumber } from '@/components/ui/FormatDate';
import { Avatar, ContactEmail, roleTitle, TeamDirectory, TeamProfileDetails } from './TeamDirectory';
import { TeamDialog } from './TeamDialog';
import { useTeamProfiles } from './TeamProfilesProvider';

type TeamProps = { members: TeamMemberSummary[]; currentUserId: string };
type Action = { kind: 'reassign' } | { kind: 'remove' } | { kind: 'task'; task: MemberDetails['tasks'][number] };
const button = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-xl px-3.5 py-2 text-[13px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50';
const tab = button + ' flex-1 text-slate-600 hover:text-slate-900 aria-pressed:bg-white aria-pressed:text-[#235de1] aria-pressed:shadow-sm';
const muted = 'text-[13px] text-[#5e6d82]';
const badge = 'rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700';

function readable(label: string) {
  return label.replaceAll('_', ' ').replace(/\b[A-Z]+\b/g, word => word[0] + word.slice(1).toLowerCase());
}

export function TeamManagement({ members, currentUserId }: TeamProps) {
  const [selectedId, select] = useState<string | null>(null);
  const member = members.find(m => m.id === selectedId);
  return (
    <>
      <TeamDirectory members={members} onManage={m => select(m.id)} />
      {member && (
        <MemberPanel key={member.id} member={member} members={members}
          currentUserId={currentUserId} close={() => select(null)} />
      )}
    </>
  );
}

function MemberPanel({ member, members, currentUserId, close }: TeamProps & {
  member: TeamMemberSummary; close: () => void;
}) {
  const router = useRouter();
  const profiles = useTeamProfiles();
  const [details, setDetails] = useState<MemberDetails | null>(null);
  const [loadError, setLoadError] = useState('');
  const [revision, reload] = useState(0);
  const [section, setSection] = useState<'loans' | 'tasks'>(!member.loanCount && member.taskCount ? 'tasks' : 'loans');
  const [action, setAction] = useState<Action | null>(null);
  const [targetId, setTargetId] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const recipients = members.filter(m => m.active && m.id !== member.id && m.canReceiveLoans);
  const recipient = recipients.find(m => m.id === targetId);

  useEffect(() => {
    let current = true;
    getMemberDetails(member.id).then(data => {
      if (!current) return;
      if (data?.user.id === member.id) setDetails(data);
      else setLoadError('This member is no longer available to view.');
    }).catch(() => {
      if (current) setLoadError('Could not load this member’s assignments.');
    });
    return () => { current = false; };
  }, [member.id, revision]);

  function refreshDetails() {
    setDetails(null);
    setLoadError('');
    reload(n => n + 1);
  }

  function review(next: Action | null) {
    setError('');
    setNotice('');
    setTargetId('');
    setAction(next);
  }

  async function confirmAction() {
    if (!action || saving || !details) return;
    if (action.kind === 'remove' && member.id === currentUserId) return;
    if (action.kind === 'reassign' && !recipient) return;
    setSaving(true);
    setError('');
    try {
      const result = action.kind === 'task' ? await deleteTask(action.task.id)
        : action.kind === 'remove' ? await deleteUser(member.id, currentUserId)
        : await reassignLoans(member.id, targetId);
      if (!result.success) {
        setError(result.error || 'Could not complete the action.');
        return;
      }
      router.refresh();
      if (action.kind === 'remove') {
        close();
        return;
      }
      review(null);
      setNotice(action.kind === 'task' ? 'Task deleted.' : 'Loans reassigned to ' + recipient?.name + '.');
      refreshDetails();
    } catch {
      setError('Could not confirm the change. Reopen this member to check the latest assignments.');
    } finally {
      setSaving(false);
    }
  }

  const account = <div className="mt-3 flex flex-wrap items-center gap-2 text-left">
    <span className={badge}>Portal account</span>
    <span className={muted}>{member.name} · {member.email} · {roleTitle(member.role)}</span>
    {!member.active && <span className="text-xs text-amber-800">Inactive</span>}
    {details && <span className={muted}>Joined <FormatDate date={details.user.createdAt} /></span>}
  </div>;

  return (
    <TeamDialog title="Member Details" onClose={() => { if (!saving) close(); }} wide>
      <div className="space-y-5 text-sm text-[#13233c] [overflow-wrap:anywhere]">
        {profiles ? <TeamProfileDetails member={member} profiles={profiles}>{account}</TeamProfileDetails> : <div className="space-y-3.5">
          <div className="flex items-center gap-3.5">
            <Avatar name={member.name} />
            <div className="min-w-0">
              <h3 className="text-xl font-semibold tracking-tight">{member.name}</h3>
              {account}
            </div>
          </div>
          <ContactEmail email={member.email} />
        </div>}

        {notice && <p role="status" className="flex items-center gap-2 text-emerald-700"><CheckCircle2 size={17} />{notice}</p>}
        {loadError ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 p-4">
            <p role="alert">{loadError}</p>
            <button type="button" className={button + ' bg-white text-blue-700 shadow-sm'} onClick={refreshDetails}>Try Again</button>
          </div>
        ) : !details ? (
          <p role="status" className={muted + ' flex items-center justify-center gap-2 rounded-2xl bg-slate-50 py-12'}>
            <Loader2 size={17} className="motion-safe:animate-spin" /> Loading assignments…
          </p>
        ) : action ? (
          <section className="space-y-4 rounded-2xl border border-[#dfe6f0] p-4 sm:p-5">
            {action.kind === 'reassign' ? (
              <>
                <h3 className="text-base font-semibold tracking-tight">Reassign All Loans</h3>
                <label className="block text-[13px] font-medium">
                  New Loan Officer
                  <select className="mt-2 block h-11 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 text-sm"
                    disabled={saving} value={targetId} onChange={e => { setTargetId(e.target.value); setError(''); }}>
                    <option value="">Select a loan officer</option>
                    {recipients.map(m => <option key={m.id} value={m.id}>{m.name} · {m.email}</option>)}
                  </select>
                </label>
                {!recipients.length && <p className={muted}>No other active loan officers are available.</p>}
                {recipient && <p>Move all loans assigned to {member.name} ({member.email}) to <strong>{recipient.name}</strong> ({recipient.email})? This includes every stage of the pipeline.</p>}
              </>
            ) : (
              <>
                <h3 className="text-base font-semibold tracking-tight">{action.kind === 'remove' ? 'Delete This Account?' : 'Delete This Task?'}</h3>
                {action.kind === 'remove'
                  ? <p>This permanently deletes the account for {member.name} ({member.email}), intake leads and related account records. Assigned tasks will become unassigned.</p>
                  : <p>This permanently deletes <strong>{action.task.title}</strong> for {action.task.loan.borrowerName} and its direct handoff tasks.</p>}
                <p className="font-medium text-red-700">This cannot be undone.</p>
              </>
            )}
            {error && <p role="alert" className="text-red-700">{error}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" autoFocus className={button + ' bg-slate-100 hover:bg-slate-200'} disabled={saving} onClick={() => review(null)}>Cancel</button>
              <button type="button" className={button + (action.kind === 'reassign' ? ' bg-[#235de1] text-white hover:bg-blue-700' : ' bg-red-600 text-white hover:bg-red-700')}
                disabled={saving || (action.kind === 'reassign' && !recipient)} onClick={confirmAction}>
                {saving && <Loader2 size={15} className="motion-safe:animate-spin" />}
                {action.kind === 'reassign' ? 'Confirm Reassignment' : action.kind === 'remove' ? 'Delete Account' : 'Delete Task'}
              </button>
            </div>
          </section>
        ) : (
          <>
            <div role="group" aria-label="Assignments" className="flex gap-1 rounded-2xl bg-slate-100 p-1">
              <button type="button" aria-pressed={section === 'loans'} className={tab} onClick={() => setSection('loans')}>
                <BriefcaseBusiness size={16} /> Loans ({details.loans.length})
              </button>
              <button type="button" aria-pressed={section === 'tasks'} className={tab} onClick={() => setSection('tasks')}>
                <ListChecks size={16} /> Tasks ({details.tasks.length})
              </button>
            </div>
            {section === 'loans' ? details.loans.length ? (
              <section>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold">Assigned Loans</h3>
                  <button type="button" className={button + ' bg-blue-50 text-[#235de1] hover:bg-blue-100'} onClick={() => review({ kind: 'reassign' })}>
                    <ArrowRightLeft size={15} /> Reassign All
                  </button>
                </div>
                <ul className="divide-y divide-slate-100">
                  {details.loans.map(loan => (
                    <li key={loan.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                      <div>
                        <p className="font-medium">{loan.borrowerName}</p>
                        <p className={muted}>{loan.loanNumber} · $<FormatNumber value={loan.amount} /></p>
                      </div>
                      <span className={badge}>{loan.stage}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : <p className={muted + ' py-6 text-center'}>No loans assigned.</p> : details.tasks.length ? (
              <ul className="divide-y divide-slate-100">
                {details.tasks.map(task => (
                  <li key={task.id} className="flex items-center gap-3 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">{task.title}</p>
                      <p className={muted}>{task.loan.borrowerName} · {readable(task.status)}</p>
                      {task.attachments?.filter(a => a.purpose === 'PROOF').map(file => (
                        <Proof key={file.id} file={file} />
                      ))}
                    </div>
                    <button type="button" className={button + ' text-slate-500 hover:bg-red-50 hover:text-red-700'}
                      aria-label={'Delete task ' + task.title} title="Delete Task" onClick={() => review({ kind: 'task', task })}>
                      <Trash2 size={16} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className={muted + ' py-6 text-center'}>No tasks assigned.</p>}
            {member.id !== currentUserId && (
              <div className="flex justify-end border-t border-slate-100 pt-3">
                <button type="button" className={button + ' text-red-700 hover:bg-red-50'} onClick={() => review({ kind: 'remove' })}>
                  <Trash2 size={15} /> Delete User
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </TeamDialog>
  );
}

function Proof({ file }: { file: { id: string; filename: string } }) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  async function openProof() {
    setOpening(true);
    setError('');
    try {
      const result = await getTaskAttachmentDownloadUrl(file.id);
      if (result.success && result.url) window.open(result.url, '_blank', 'noopener,noreferrer');
      else setError(result.error || 'Could not open this attachment.');
    } catch {
      setError('Could not open this attachment.');
    } finally {
      setOpening(false);
    }
  }
  return (
    <div className="mt-1">
      <button type="button" className="inline-flex max-w-full items-center gap-1.5 py-1 text-xs font-medium text-[#235de1] hover:underline"
        disabled={opening} onClick={openProof} title={file.filename}>
        {opening ? <Loader2 size={14} className="motion-safe:animate-spin" /> : <FileText size={14} />}
        <span className="truncate">Proof · {file.filename}</span>
      </button>
      {error && <p role="alert" className="flex items-center gap-2 text-xs text-red-700"><AlertCircle size={14} />{error}</p>}
    </div>
  );
}
