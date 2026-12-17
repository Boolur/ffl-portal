'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { SupportDesk, UserRole } from '@prisma/client';
import {
  createUser,
  inviteUser,
  updateUserRoles,
  updateUserStatus,
  updateUserEmailNotifications,
  updateUserDeskPermissions,
  updateUserProcessingAssignments,
  updateUserName,
  updateUserEmail,
  migrateActiveUserEmailsToBisuDomain,
  resetUserPassword,
  requestPasswordReset,
  deleteInvite,
  resendInvite,
  deleteUser,
} from '@/app/actions/userActions';
import { updateSupportDeskAssignments } from '@/app/actions/supportChatActions';
import { useRouter } from 'next/navigation';
import { Globe2, PlusCircle, RefreshCw, Loader2, UserPlus, Send, Mail, MessageCircle, X } from 'lucide-react';
import { getRoleDisplayLabel } from '@/lib/roleLabels';
import { FormatDate } from '@/components/ui/FormatDate';
import { canManageRole, canManageUser, getAdminTier } from '@/lib/adminTiers';
import {
  buildProcessingAssignmentOptions,
  getProcessingAssignmentLabel,
  type ProcessingAssignmentGroup,
  type ProcessingAssignmentOption,
} from '@/lib/processingRouting';

type UserRow = {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  roles: UserRole[];
  loDisclosureSubmissionEnabled: boolean;
  loQcSubmissionEnabled: boolean;
  processingAssignmentGroups: string[];
  supportDeskAssignments: SupportDeskAssignmentDraft[];
  emailNotificationsEnabled: boolean;
  active: boolean;
  createdAt: string;
};

type SupportDeskAssignmentDraft = {
  desk: SupportDesk;
  active: boolean;
  lenders: string[];
  loanTypes: string[];
  states: string[];
};

type UserManagementProps = {
  users: UserRow[];
  invites: Array<{
    id: string;
    email: string;
    role: UserRole;
    createdAt: string;
    expiresAt: string;
  }>;
  inviteEmails: string[];
  currentUserId: string;
  actorRoles: UserRole[];
  assignableRoles: UserRole[];
  view?: 'people' | 'invites';
};

// The legacy UserRole.ADMIN value is intentionally hidden from every picker:
// it exists only for enum stability and is backfilled to ADMIN_III at the DB
// layer. All role filters below are role-tier aware.
const ALL_ROLE_OPTIONS: UserRole[] = Object.values(UserRole).filter(
  (r) => r !== UserRole.ADMIN && r !== UserRole.ONBOARDING,
);
const ACTIVE_ROLE_OPTIONS: UserRole[] = ALL_ROLE_OPTIONS.filter(
  (r) =>
    r !== UserRole.QC &&
    r !== UserRole.VA &&
    r !== UserRole.VA_TITLE &&
    r !== UserRole.VA_PAYOFF &&
    r !== UserRole.VA_APPRAISAL &&
    r !== UserRole.VA_HOI
);

const SUPPORT_DESK_OPTIONS = [
  { desk: SupportDesk.SCENARIO, label: 'Scenario Desk' },
  { desk: SupportDesk.PRICING, label: 'Pricing Desk' },
  { desk: SupportDesk.HELP, label: 'Help Desk' },
];

function ownsSeniorProcessingGroups(roleList: UserRole[]) {
  return roleList.includes(UserRole.PROCESSOR_SR) && !roleList.includes(UserRole.PROCESSOR_JR);
}

function getProcessingPanelTitle(roleList: UserRole[]) {
  return ownsSeniorProcessingGroups(roleList) ? 'Sr Processor Assignment' : 'Jr Processing Routing';
}

function getProcessingPanelHint(roleList: UserRole[]) {
  if (ownsSeniorProcessingGroups(roleList)) {
    return 'Each in-house group maps to one active Sr Processor.';
  }
  if (roleList.includes(UserRole.PROCESSOR_SR)) {
    return 'Controls which Processing requests this user sees as a Jr Processor. As a Sr Processor, they are selectable by LOs automatically.';
  }
  return 'Controls which Processing requests this Jr Processor sees.';
}

function csvToList(value: string) {
  return Array.from(
    new Set(
      value
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean)
    )
  );
}

function listToCsv(values: string[]) {
  return values.join(', ');
}

function buildSupportDeskDraft(assignments: SupportDeskAssignmentDraft[] = []) {
  return SUPPORT_DESK_OPTIONS.map(({ desk }) => {
    const existing = assignments.find((assignment) => assignment.desk === desk);
    return {
      desk,
      active: existing?.active ?? false,
      lenders: existing?.lenders ?? [],
      loanTypes: existing?.loanTypes ?? [],
      states: existing?.states ?? [],
    };
  });
}

export function UserManagement({
  users,
  invites,
  inviteEmails,
  currentUserId,
  actorRoles,
  assignableRoles,
  view = 'people',
}: UserManagementProps) {
  const router = useRouter();
  const assignableSet = useMemo(() => new Set(assignableRoles), [assignableRoles]);
  // Create/Invite dropdowns are limited to roles this actor can actually
  // assign. If they lack any assignable admin roles we still want to show
  // non-admin roles in order.
  const creatableRoles = useMemo(
    () => ACTIVE_ROLE_OPTIONS.filter((r) => assignableSet.has(r)),
    [assignableSet],
  );
  // Filter dropdown can still show every role — it's a search tool, not a
  // mutation surface.
  const filterRoles = ACTIVE_ROLE_OPTIONS.filter(role =>
    role !== UserRole.MEDIA || assignableSet.has(role) || users.some(user => user.role === role || user.roles.includes(role))
  );
  const defaultCreatableRole = creatableRoles.includes(UserRole.LOAN_OFFICER)
    ? UserRole.LOAN_OFFICER
    : (creatableRoles[0] ?? UserRole.LOAN_OFFICER);
  const [search, setSearch] = useState('');
  const [selectedRoleFilters, setSelectedRoleFilters] = useState<UserRole[]>([]);
  const [createStatus, setCreateStatus] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [inviteStatus, setInviteStatus] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [directoryStatus, setDirectoryStatus] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [pendingStatus, setPendingStatus] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [isInviting, setIsInviting] = useState(false);
  const [isMigratingEmails, setIsMigratingEmails] = useState(false);
  const dialogResolver = useRef<((value: string | null) => void) | null>(null);
  const [actionDialog, setActionDialog] = useState<{
    mode: 'confirm' | 'prompt';
    title: string;
    message: string;
    value: string;
    inputType?: 'text' | 'email' | 'password';
  } | null>(null);
  const openConfirm = (title: string, message: string) =>
    new Promise<boolean>((resolve) => {
      dialogResolver.current = (value) => resolve(value === 'confirmed');
      setActionDialog({ mode: 'confirm', title, message, value: '' });
    });
  const openPrompt = (
    title: string,
    message: string,
    value = '',
    inputType: 'text' | 'email' | 'password' = 'text',
  ) =>
    new Promise<string | null>((resolve) => {
      dialogResolver.current = resolve;
      setActionDialog({ mode: 'prompt', title, message, value, inputType });
    });
  const closeActionDialog = (value: string | null) => {
    dialogResolver.current?.(value);
    dialogResolver.current = null;
    setActionDialog(null);
  };
  const [formState, setFormState] = useState<{
    name: string;
    email: string;
    roles: UserRole[];
    password: string;
  }>({
    name: '',
    email: '',
    roles: [defaultCreatableRole],
    password: '',
  });
  const [inviteState, setInviteState] = useState<{
    name: string;
    email: string;
    role: UserRole;
  }>({
    name: '',
    email: '',
    role: defaultCreatableRole,
  });
  const [chatDesignationUser, setChatDesignationUser] = useState<UserRow | null>(null);
  const [chatDesignationDraft, setChatDesignationDraft] = useState<SupportDeskAssignmentDraft[]>(
    buildSupportDeskDraft()
  );
  const [isSavingChatDesignations, setIsSavingChatDesignations] = useState(false);
  const [emailNotificationOverrides, setEmailNotificationOverrides] = useState<
    Record<string, boolean>
  >({});
  const [emailNotificationPending, setEmailNotificationPending] = useState<
    Set<string>
  >(new Set());

  useEffect(() => {
    setEmailNotificationOverrides((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([userId, enabled]) => {
          const user = users.find((entry) => entry.id === userId);
          return user && user.emailNotificationsEnabled !== enabled;
        })
      )
    );
  }, [users]);

  const filteredUsers = useMemo(() => {
    const term = search.toLowerCase().trim();
    const matchingUsers = !term
      ? users
      : users.filter(
          (user) =>
            user.name.toLowerCase().includes(term) ||
            user.email.toLowerCase().includes(term)
        );
    const scopedUsers = selectedRoleFilters.length > 0
      ? matchingUsers.filter((user) => {
          const roleList = user.roles?.length ? user.roles : [user.role];
          return roleList.some((role) => selectedRoleFilters.includes(role));
        })
      : matchingUsers;

    return [...scopedUsers].sort((a, b) => {
      const byName = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
      if (byName !== 0) return byName;
      return a.email.localeCompare(b.email, undefined, { sensitivity: 'base' });
    });
  }, [search, selectedRoleFilters, users]);

  const toggleRoleFilter = (role: UserRole) => {
    setSelectedRoleFilters((prev) =>
      prev.includes(role) ? prev.filter((item) => item !== role) : [...prev, role]
    );
  };

  const clearRoleFilters = () => {
    setSelectedRoleFilters([]);
  };

  const handleCreate = async () => {
    if (isCreating) return;
    setCreateStatus(null);
    setIsCreating(true);
    try {
      const result = await createUser(formState);
      if (!result.success) {
        setCreateStatus({ type: 'error', message: result.error || 'Failed to create user.' });
        return;
      }
      setFormState({
        name: '',
        email: '',
        roles: [defaultCreatableRole],
        password: '',
      });
      setCreateStatus({ type: 'success', message: 'User created successfully.' });
      router.refresh();
    } finally {
      setIsCreating(false);
    }
  };

  const handleInvite = async () => {
    if (isInviting) return;
    setInviteStatus(null);
    if (!currentUserId) {
      setInviteStatus({ type: 'error', message: 'Missing inviter identity.' });
      return;
    }
    setIsInviting(true);
    try {
      const result = await inviteUser({
        name: inviteState.name,
        email: inviteState.email,
        role: inviteState.role,
        createdById: currentUserId,
      });
      if (!result.success) {
        setInviteStatus({ type: 'error', message: result.error || 'Failed to send invite.' });
        return;
      }
      setInviteState({ name: '', email: '', role: defaultCreatableRole });
      setInviteStatus({ type: 'success', message: 'Invite sent successfully.' });
      router.refresh();
    } catch (error) {
      console.error('Invite failed', error);
      setInviteStatus({ type: 'error', message: 'Failed to send invite.' });
    } finally {
      setIsInviting(false);
    }
  };

  const handleSendResetEmail = async (email: string) => {
    const confirmed = await openConfirm(
      'Send password reset',
      `Send a secure password reset link to ${email}?`,
    );
    if (!confirmed) return;
    const result = await requestPasswordReset(email);
    if (!result.success) {
      setDirectoryStatus({ type: 'error', message: result.error || 'Failed to send reset link.' });
      return;
    }
    setDirectoryStatus({ type: 'success', message: 'Password reset email sent.' });
  };

  const handleResendInvite = async (inviteId: string) => {
    setPendingStatus(null);
    const result = await resendInvite(inviteId);
    if (!result.success) {
      setPendingStatus({ type: 'error', message: result.error || 'Failed to resend invite.' });
      return;
    }
    setPendingStatus({ type: 'success', message: 'Invite resent successfully.' });
    router.refresh();
  };

  const handleDeleteInvite = async (inviteId: string) => {
    const confirmed = await openConfirm(
      'Delete invitation',
      'Delete this pending invitation? The existing link will no longer work.',
    );
    if (!confirmed) return;
    setPendingStatus(null);
    const result = await deleteInvite(inviteId);
    if (!result.success) {
      setPendingStatus({ type: 'error', message: result.error || 'Failed to delete invite.' });
      return;
    }
    setPendingStatus({ type: 'success', message: 'Invite deleted.' });
    router.refresh();
  };

  const handleRoleChange = async (userId: string, roles: UserRole[]) => {
    const nextRoles = Array.from(new Set(roles));
    if (nextRoles.length === 0) {
      setDirectoryStatus({ type: 'error', message: 'Each user must have at least one role.' });
      return;
    }
    const result = await updateUserRoles(userId, nextRoles);
    if (!result.success) {
      setDirectoryStatus({
        type: 'error',
        message: result.error || 'Failed to update roles.',
      });
      return;
    }
    setDirectoryStatus({ type: 'success', message: 'Roles updated.' });
    router.refresh();
  };

  const toggleRoleInList = (roles: UserRole[], role: UserRole) => {
    if (roles.includes(role)) return roles.filter((r) => r !== role);
    return [...roles, role];
  };

  const handleStatusChange = async (userId: string, active: boolean) => {
    await updateUserStatus(userId, active);
    router.refresh();
  };

  const handleEmailNotificationsChange = async (
    userId: string,
    emailNotificationsEnabled: boolean
  ) => {
    if (emailNotificationPending.has(userId)) return;
    setEmailNotificationOverrides((current) => ({
      ...current,
      [userId]: emailNotificationsEnabled,
    }));
    setEmailNotificationPending((current) => new Set(current).add(userId));
    try {
      const result = await updateUserEmailNotifications(
        userId,
        emailNotificationsEnabled
      );
      if (!result.success) {
        setEmailNotificationOverrides((current) => {
          const next = { ...current };
          delete next[userId];
          return next;
        });
        setDirectoryStatus({
          type: 'error',
          message: result.error || 'Failed to update email notifications.',
        });
        return;
      }
      setDirectoryStatus({
        type: 'success',
        message: emailNotificationsEnabled
          ? 'Email notifications enabled.'
          : 'Email notifications paused.',
      });
      router.refresh();
    } finally {
      setEmailNotificationPending((current) => {
        const next = new Set(current);
        next.delete(userId);
        return next;
      });
    }
  };

  const handleDeskPermissionsChange = async (
    userId: string,
    nextPermissions: { loDisclosureSubmissionEnabled: boolean; loQcSubmissionEnabled: boolean }
  ) => {
    const result = await updateUserDeskPermissions({
      userId,
      loDisclosureSubmissionEnabled: nextPermissions.loDisclosureSubmissionEnabled,
      loQcSubmissionEnabled: nextPermissions.loQcSubmissionEnabled,
    });
    if (!result.success) {
      setDirectoryStatus({
        type: 'error',
        message: result.error || 'Failed to update LO desk permissions.',
      });
      return;
    }
    setDirectoryStatus({ type: 'success', message: 'LO desk permissions updated.' });
    router.refresh();
  };

  const processingAssignmentOptions = useMemo(
    () => buildProcessingAssignmentOptions(users),
    [users]
  );
  const getAssignmentCheckboxOptions = (user: UserRow): ProcessingAssignmentOption[] => {
    const knownGroups = new Set(processingAssignmentOptions.map((option) => option.value));
    const retiredGroups = user.processingAssignmentGroups
      .filter((group) => !knownGroups.has(group))
      .map((group) => ({
        value: group,
        label: `${getProcessingAssignmentLabel(group) || 'Inactive Sr Processor'} (inactive)`,
        method: 'IN_HOUSE' as const,
      }));
    return [...processingAssignmentOptions, ...retiredGroups];
  };

  const handleProcessingAssignmentsChange = async (
    userId: string,
    nextGroups: ProcessingAssignmentGroup[]
  ) => {
    const result = await updateUserProcessingAssignments({
      userId,
      processingAssignmentGroups: nextGroups,
    });
    if (!result.success) {
      setDirectoryStatus({
        type: 'error',
        message: result.error || 'Failed to update JR processing routing.',
      });
      return;
    }
    setDirectoryStatus({ type: 'success', message: 'JR processing routing updated.' });
    router.refresh();
  };

  const openChatDesignations = (user: UserRow) => {
    setChatDesignationUser(user);
    setChatDesignationDraft(buildSupportDeskDraft(user.supportDeskAssignments));
    setDirectoryStatus(null);
  };

  const updateChatDesignationDraft = (
    desk: SupportDesk,
    patch: Partial<SupportDeskAssignmentDraft>
  ) => {
    setChatDesignationDraft((prev) =>
      prev.map((assignment) =>
        assignment.desk === desk ? { ...assignment, ...patch } : assignment
      )
    );
  };

  const handleSaveChatDesignations = async () => {
    if (!chatDesignationUser || isSavingChatDesignations) return;
    setIsSavingChatDesignations(true);
    try {
      const result = await updateSupportDeskAssignments({
        userId: chatDesignationUser.id,
        assignments: chatDesignationDraft,
      });
      if (!result.success) {
        setDirectoryStatus({
          type: 'error',
          message: result.error || 'Failed to update chat designations.',
        });
        return;
      }
      setDirectoryStatus({ type: 'success', message: 'Chat designations updated.' });
      setChatDesignationUser(null);
      router.refresh();
    } finally {
      setIsSavingChatDesignations(false);
    }
  };

  const handleResetPassword = async (userId: string) => {
    const nextPassword = await openPrompt(
      'Set a temporary password',
      'Enter a new password for this user.',
      '',
      'password',
    );
    if (!nextPassword) return;
    const result = await resetUserPassword(userId, nextPassword);
    if (!result.success) {
      setDirectoryStatus({ type: 'error', message: result.error || 'Failed to reset password.' });
      return;
    }
    setDirectoryStatus({ type: 'success', message: 'Password updated.' });
  };

  const handleDeleteUser = async (userId: string) => {
    const confirmed = await openConfirm(
      'Delete account permanently',
      'This cannot be undone. Users with protected loan or document history cannot be deleted.',
    );
    if (!confirmed) return;
    setDirectoryStatus(null);
    try {
      const result = await deleteUser(userId, currentUserId);
      if (!result.success) {
        const message = result.error || 'Failed to delete user.';
        setDirectoryStatus({ type: 'error', message });
        return;
      }
      setDirectoryStatus({ type: 'success', message: 'User deleted.' });
      router.refresh();
    } catch (error) {
      console.error('Delete user failed unexpectedly', error);
      setDirectoryStatus({
        type: 'error',
        message: 'Delete failed unexpectedly. Please try again.',
      });
    }
  };

  const handleEditUserName = async (userId: string, currentName: string) => {
    const nextName = await openPrompt(
      'Edit display name',
      'Enter the name shown throughout the portal.',
      currentName,
    );
    if (!nextName) return;
    const trimmed = nextName.trim();
    if (!trimmed || trimmed === currentName.trim()) return;

    const result = await updateUserName(userId, trimmed);
    if (!result.success) {
      const message = result.error || 'Failed to update name.';
      setDirectoryStatus({ type: 'error', message });
      return;
    }
    setDirectoryStatus({ type: 'success', message: 'User name updated.' });
    router.refresh();
  };

  const handleEditUserEmail = async (userId: string, currentEmail: string) => {
    const nextEmail = await openPrompt(
      'Edit sign-in email',
      'The user will receive a notification at the new address.',
      currentEmail,
      'email',
    );
    if (!nextEmail) return;
    const normalized = nextEmail.toLowerCase().trim();
    if (!normalized || normalized === currentEmail.toLowerCase().trim()) return;
    const confirmed = await openConfirm(
      'Confirm email change',
      `Update this user's sign-in email to ${normalized} and notify the new address?`,
    );
    if (!confirmed) return;

    const result = await updateUserEmail(userId, normalized);
    if (!result.success) {
      const message = result.error || 'Failed to update email.';
      setDirectoryStatus({ type: 'error', message });
      return;
    }
    setDirectoryStatus({
      type: result.warning ? 'error' : 'success',
      message: result.warning || `Email updated to ${normalized} and notification sent.`,
    });
    router.refresh();
  };

  const handleMigrateActiveUserEmails = async () => {
    if (isMigratingEmails) return;
    const confirmed = await openConfirm(
      'Migrate active user emails',
      'Update every active user to the same local address at @bisuhomeloans.com and notify each user. The migration stops before changing anything if an address collision is found.',
    );
    if (!confirmed) return;

    setDirectoryStatus(null);
    setIsMigratingEmails(true);
    try {
      const result = await migrateActiveUserEmailsToBisuDomain();
      if (!result.success) {
        const message = result.error || 'Failed to migrate active-user emails.';
        setDirectoryStatus({ type: 'error', message });
        return;
      }
      const failures = result.notificationFailures ?? [];
      setDirectoryStatus({
        type: failures.length > 0 ? 'error' : 'success',
        message:
          result.migratedCount === 0
            ? 'All active users already use @bisuhomeloans.com.'
            : failures.length > 0
              ? `${result.migratedCount} emails updated, but ${failures.length} notifications failed: ${failures.join(', ')}`
              : `${result.migratedCount} active-user emails updated and notifications sent.`,
      });
      router.refresh();
    } finally {
      setIsMigratingEmails(false);
    }
  };

  const renderStatus = (
    sectionStatus: { type: 'success' | 'error'; message: string } | null
  ) =>
    sectionStatus ? (
      <p
        className={`mt-3 text-sm rounded-lg border px-3 py-2 ${
          sectionStatus.type === 'success'
            ? 'text-green-700 bg-green-50 border-green-200'
            : 'text-red-700 bg-red-50 border-red-200'
        }`}
      >
        {sectionStatus.message}
      </p>
    ) : null;

  return (
    <div className="space-y-6">
      <div className={`app-surface-card p-6 ${view === 'invites' ? 'hidden' : ''}`}>
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Account Provisioning</h2>
            <p className="text-sm text-slate-500 mt-1">
              Create users directly or send secure invites with role-based access.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/admin/users/website-profiles" className="app-btn-secondary">
              <Globe2 className="h-4 w-4" />
              Website profiles
            </Link>
            <button
              onClick={() => router.refresh()}
              className="app-btn-secondary"
            >
              <RefreshCw className="w-4 h-4" />
              Refresh
            </button>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 xl:grid-cols-2 gap-4">
          <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4">
            <div className="flex items-center gap-2">
              <UserPlus className="w-4 h-4 text-blue-600" />
              <h3 className="text-sm font-semibold text-slate-900">Create User</h3>
            </div>
            <div className="mt-3 grid grid-cols-1 gap-3">
              <input
                name="create_name"
                autoComplete="off"
                value={formState.name}
                onChange={(event) => setFormState({ ...formState, name: event.target.value })}
                placeholder="Full name"
                className="px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
              />
              <input
                name="create_email"
                autoComplete="off"
                value={formState.email}
                onChange={(event) => setFormState({ ...formState, email: event.target.value })}
                placeholder="Email"
                className="px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
                    Roles
                  </p>
                  <div className="max-h-36 overflow-y-auto space-y-1.5">
                    {creatableRoles.map((role) => (
                      <label key={role} className="flex items-center gap-2 text-xs text-slate-700">
                        <input
                          type="checkbox"
                          checked={formState.roles.includes(role)}
                          onChange={() =>
                            setFormState((prev) => ({
                              ...prev,
                              // A new editor should not inherit the preselected Loan Officer role.
                              roles: role === UserRole.MEDIA && prev.roles.length === 1 && prev.roles[0] === UserRole.LOAN_OFFICER
                                ? [UserRole.MEDIA]
                                : toggleRoleInList(prev.roles, role),
                            }))
                          }
                        />
                        {getRoleDisplayLabel(role)}
                      </label>
                    ))}
                    {creatableRoles.length === 0 && (
                      <p className="text-[11px] text-slate-500">
                        No roles available. Ask a higher-tier admin to provision.
                      </p>
                    )}
                  </div>
                </div>
                <input
                  type="password"
                  name="create_temp_password"
                  autoComplete="new-password"
                  value={formState.password}
                  onChange={(event) => setFormState({ ...formState, password: event.target.value })}
                  placeholder="Temporary password"
                  className="px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
                />
              </div>
              {formState.roles.includes(UserRole.MEDIA) && (
                <p className="text-xs text-sky-800">
                  {formState.roles.length === 1
                    ? 'Media can edit announcements and events, and view Leaderboard, Lenders, Team and Resources.'
                    : 'This editor can also switch to ' + formState.roles.filter(role => role !== UserRole.MEDIA).map(getRoleDisplayLabel).join(', ') + '.'}
                </p>
              )}
              <button
                onClick={handleCreate}
                disabled={isCreating}
                className="app-btn-primary disabled:opacity-70 disabled:cursor-not-allowed"
              >
                {isCreating ? <Loader2 className="w-4 h-4 animate-spin" /> : <PlusCircle className="w-4 h-4" />}
                {isCreating ? 'Creating...' : 'Create User'}
              </button>
            </div>
            {renderStatus(createStatus)}
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4">
            <div className="flex items-center gap-2">
              <Send className="w-4 h-4 text-indigo-600" />
              <h3 className="text-sm font-semibold text-slate-900">Invite User</h3>
            </div>
            <div className="mt-3 grid grid-cols-1 gap-3">
              <input
                name="invite_name"
                autoComplete="off"
                value={inviteState.name}
                onChange={(event) => setInviteState({ ...inviteState, name: event.target.value })}
                placeholder="Full name"
                className="px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
              />
              <input
                name="invite_email"
                autoComplete="off"
                value={inviteState.email}
                onChange={(event) => setInviteState({ ...inviteState, email: event.target.value })}
                placeholder="Email"
                className="px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <select
                  value={inviteState.role}
                  onChange={(event) =>
                    setInviteState({ ...inviteState, role: event.target.value as UserRole })
                  }
                  className="px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
                  disabled={creatableRoles.length === 0}
                >
                  {creatableRoles.map((role) => (
                    <option key={role} value={role}>
                      {getRoleDisplayLabel(role)}
                    </option>
                  ))}
                </select>
                <button
                  onClick={handleInvite}
                  disabled={isInviting}
                  className="app-btn-primary disabled:opacity-70 disabled:cursor-not-allowed"
                >
                  {isInviting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Mail className="w-4 h-4" />}
                  {isInviting ? 'Sending...' : 'Send Invite'}
                </button>
              </div>
            </div>
            {renderStatus(inviteStatus)}
          </div>
        </div>
      </div>

      <div className={`app-surface-card p-6 ${view === 'invites' ? 'hidden' : ''}`}>
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">User Directory</h2>
            <p className="text-sm text-slate-500 mt-1">
              Manage roles, access, and passwords.
            </p>
          </div>
          <div className="flex items-center gap-3">
            {actorRoles.some((role) => getAdminTier(role) === 3) && (
              <button
                type="button"
                onClick={handleMigrateActiveUserEmails}
                disabled={isMigratingEmails}
                className="app-btn-secondary disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isMigratingEmails ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Mail className="h-4 w-4" />
                )}
                {isMigratingEmails ? 'Migrating...' : 'Migrate Active Emails'}
              </button>
            )}
            <span className="hidden sm:inline-flex rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-600">
              {filteredUsers.length} Users
            </span>
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search users"
              className="w-[220px] max-w-[52vw] px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
            />
          </div>
        </div>

        <div className="mt-4">
          {renderStatus(directoryStatus)}

          <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50/80 p-2.5">
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Role Filters
              </p>
              <button
                type="button"
                onClick={clearRoleFilters}
                className="text-[11px] font-semibold text-blue-700 hover:text-blue-800"
              >
                Clear
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {filterRoles.map((role) => {
                const active = selectedRoleFilters.includes(role);
                return (
                  <button
                    key={`filter-${role}`}
                    type="button"
                    onClick={() => toggleRoleFilter(role)}
                    className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide transition-colors ${
                      active
                        ? 'border-blue-200 bg-blue-50 text-blue-700'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {getRoleDisplayLabel(role)}
                  </button>
                );
              })}
            </div>
          </div>

          {filteredUsers.length === 0 && (
            <p className="text-sm text-slate-500 mt-3">No users found.</p>
          )}
          {filteredUsers.length > 0 && (
            <>
              <div className="hidden lg:block mt-3 overflow-x-auto rounded-xl border border-slate-200">
                <table className="min-w-full table-fixed">
                  <thead className="sticky top-0 z-[1] bg-slate-50">
                    <tr className="border-b border-slate-200 text-left">
                      <th className="w-[22%] px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        User
                      </th>
                      <th className="w-[32%] px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Roles
                      </th>
                      <th className="w-[22%] px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        LO Desk Submit Access
                      </th>
                      <th className="w-[10%] px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Access
                      </th>
                      <th className="w-[14%] px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {filteredUsers.map((user) => {
                      const roleList = user.roles?.length ? user.roles : [user.role];
                      const targetRoles = Array.from(new Set([user.role, ...roleList]));
                      const manageable = canManageUser(actorRoles, targetRoles);
                      const isSelf = user.id === currentUserId;
                      const tierBadge = (() => {
                        const tier = getAdminTier(user.role);
                        if (!tier) return null;
                        const tone =
                          tier === 3
                            ? 'border-indigo-700 bg-indigo-700 text-white'
                            : tier === 2
                              ? 'border-indigo-500 bg-indigo-500 text-white'
                              : 'border-indigo-300 bg-indigo-100 text-indigo-800';
                        return (
                          <span
                            className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${tone}`}
                          >
                            Admin {tier === 1 ? 'I' : tier === 2 ? 'II' : 'III'}
                          </span>
                        );
                      })();
                      const rowRoleOptions = Array.from(
                        new Set([
                          ...roleList,
                          ...ALL_ROLE_OPTIONS.filter((r) => assignableSet.has(r)),
                        ]),
                      ).sort(
                        (a, b) => ALL_ROLE_OPTIONS.indexOf(a) - ALL_ROLE_OPTIONS.indexOf(b),
                      );
                      const disabledTitle = manageable
                        ? undefined
                        : "You can't manage users at or above your admin tier.";
                      return (
                        <tr key={user.id} className="align-top hover:bg-slate-50/70">
                          <td className="px-4 py-3.5">
                            <p className="text-sm font-semibold text-slate-900">{user.name}</p>
                            <p className="mt-0.5 text-xs text-slate-500">{user.email}</p>
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                              {tierBadge}
                              {inviteEmails.includes(user.email.toLowerCase()) && (
                                <span className="inline-flex rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-700">
                                  Invite Pending
                                </span>
                              )}
                              <span className="text-[11px] text-slate-400">
                                Created <FormatDate date={user.createdAt} />
                              </span>
                            </div>
                          </td>
                          <td className="px-4 py-3.5">
                            <div className="grid grid-cols-2 xl:grid-cols-3 gap-x-3 gap-y-1.5">
                              {rowRoleOptions.map((role) => {
                                const checked = roleList.includes(role);
                                const roleDisabled =
                                  !manageable || !canManageRole(actorRoles, role);
                                return (
                                  <label
                                    key={`${user.id}-${role}`}
                                    className={`inline-flex items-center gap-1.5 text-[11px] ${
                                      roleDisabled ? 'text-slate-400' : 'text-slate-700'
                                    }`}
                                    title={roleDisabled ? disabledTitle : undefined}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      disabled={roleDisabled}
                                      onChange={() =>
                                        handleRoleChange(user.id, toggleRoleInList(roleList, role))
                                      }
                                    />
                                    <span className="truncate">{getRoleDisplayLabel(role)}</span>
                                  </label>
                                );
                              })}
                            </div>
                          </td>
                          <td className="px-4 py-3.5">
                            <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                              <label className="inline-flex items-center gap-2 text-[11px] text-slate-700">
                                <input
                                  type="checkbox"
                                  checked={user.loDisclosureSubmissionEnabled}
                                  disabled={!manageable}
                                  onChange={(event) =>
                                    handleDeskPermissionsChange(user.id, {
                                      loDisclosureSubmissionEnabled: event.target.checked,
                                      loQcSubmissionEnabled: user.loQcSubmissionEnabled,
                                    })
                                  }
                                />
                                Disclosure Submit
                              </label>
                              <label className="inline-flex items-center gap-2 text-[11px] text-slate-700">
                                <input
                                  type="checkbox"
                                  checked={user.loQcSubmissionEnabled}
                                  disabled={!manageable}
                                  onChange={(event) =>
                                    handleDeskPermissionsChange(user.id, {
                                      loDisclosureSubmissionEnabled:
                                        user.loDisclosureSubmissionEnabled,
                                      loQcSubmissionEnabled: event.target.checked,
                                    })
                                  }
                                />
                                Processing Submit
                              </label>
                              <p className="text-[10px] text-slate-500">
                                Applies to LO submission access.
                              </p>
                            </div>
                            {(roleList.includes(UserRole.PROCESSOR_JR) ||
                              roleList.includes(UserRole.PROCESSOR_SR)) && (
                              <div className="mt-2 space-y-2 rounded-lg border border-violet-200 bg-violet-50/60 p-2.5">
                                <p className="text-[10px] font-bold uppercase tracking-wide text-violet-700">
                                  {getProcessingPanelTitle(roleList)}
                                </p>
                                {getAssignmentCheckboxOptions(user).map((option) => {
                                  const checked = user.processingAssignmentGroups.includes(
                                    option.value
                                  );
                                  return (
                                    <label
                                      key={`${user.id}-${option.value}`}
                                      className="inline-flex items-center gap-2 text-[11px] text-slate-700"
                                    >
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        disabled={!manageable}
                                        onChange={(event) => {
                                          const nextGroups = event.target.checked
                                            ? [...user.processingAssignmentGroups, option.value]
                                            : user.processingAssignmentGroups.filter(
                                                (group) => group !== option.value
                                              );
                                          handleProcessingAssignmentsChange(
                                            user.id,
                                            nextGroups as ProcessingAssignmentGroup[]
                                          );
                                        }}
                                      />
                                      {option.label}
                                    </label>
                                  );
                                })}
                                <p className="text-[10px] text-slate-500">
                                  {getProcessingPanelHint(roleList)}
                                </p>
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3.5">
                            <div className="space-y-2">
                              <label
                                className="inline-flex items-center gap-2 text-xs text-slate-600"
                                title={!manageable ? disabledTitle : undefined}
                              >
                                <input
                                  type="checkbox"
                                  checked={user.active}
                                  disabled={!manageable || isSelf}
                                  onChange={(event) =>
                                    handleStatusChange(user.id, event.target.checked)
                                  }
                                />
                                Active
                              </label>
                              <label
                                className="inline-flex items-center gap-2 text-xs text-slate-600"
                                title={!manageable ? disabledTitle : undefined}
                              >
                                <input
                                  type="checkbox"
                                  checked={
                                    emailNotificationOverrides[user.id] ??
                                    user.emailNotificationsEnabled
                                  }
                                  disabled={
                                    !manageable || emailNotificationPending.has(user.id)
                                  }
                                  onChange={(event) =>
                                    handleEmailNotificationsChange(
                                      user.id,
                                      event.target.checked
                                    )
                                  }
                                />
                                Email notifications
                              </label>
                            </div>
                          </td>
                          <td className="px-4 py-3.5">
                            <div className="flex flex-wrap gap-1.5">
                              <button
                                onClick={() => handleEditUserName(user.id, user.name)}
                                disabled={!manageable && !isSelf}
                                title={!manageable && !isSelf ? disabledTitle : undefined}
                                className="app-btn-secondary h-8 px-2.5 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                Edit Name
                              </button>
                              <button
                                onClick={() => handleEditUserEmail(user.id, user.email)}
                                disabled={!manageable && !isSelf}
                                title={!manageable && !isSelf ? disabledTitle : undefined}
                                className="app-btn-secondary h-8 px-2.5 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                Edit Email
                              </button>
                              <button
                                onClick={() => handleResetPassword(user.id)}
                                disabled={!manageable}
                                title={!manageable ? disabledTitle : undefined}
                                className="app-btn-secondary h-8 px-2.5 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                Reset Password
                              </button>
                              <button
                                onClick={() => handleSendResetEmail(user.email)}
                                disabled={!manageable}
                                title={!manageable ? disabledTitle : undefined}
                                className="app-btn-secondary h-8 px-2.5 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                Send Reset Link
                              </button>
                              <button
                                onClick={() => openChatDesignations(user)}
                                disabled={!manageable}
                                title={!manageable ? disabledTitle : undefined}
                                className="app-btn-secondary h-8 px-2.5 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                <MessageCircle className="h-3.5 w-3.5" />
                                Chat Designations
                              </button>
                              <button
                                onClick={() => handleDeleteUser(user.id)}
                                disabled={!manageable || isSelf}
                                title={!manageable || isSelf ? disabledTitle : undefined}
                                className="app-btn-danger h-8 px-2.5 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                Delete Account
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="lg:hidden mt-3 space-y-2.5">
                {filteredUsers.map((user) => {
                  const roleList = user.roles?.length ? user.roles : [user.role];
                  const targetRoles = Array.from(new Set([user.role, ...roleList]));
                  const manageable = canManageUser(actorRoles, targetRoles);
                  const isSelf = user.id === currentUserId;
                  const disabledTitle = manageable
                    ? undefined
                    : "You can't manage users at or above your admin tier.";
                  const adminTier = getAdminTier(user.role);
                  const rowRoleOptions = Array.from(
                    new Set([
                      ...roleList,
                      ...ALL_ROLE_OPTIONS.filter((r) => assignableSet.has(r)),
                    ]),
                  ).sort(
                    (a, b) => ALL_ROLE_OPTIONS.indexOf(a) - ALL_ROLE_OPTIONS.indexOf(b),
                  );
                  return (
                    <div key={user.id} className="rounded-xl border border-slate-200 p-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900 truncate">{user.name}</p>
                          <p className="text-xs text-slate-500 truncate">{user.email}</p>
                          {adminTier && (
                            <span
                              className={`mt-1 inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                                adminTier === 3
                                  ? 'border-indigo-700 bg-indigo-700 text-white'
                                  : adminTier === 2
                                    ? 'border-indigo-500 bg-indigo-500 text-white'
                                    : 'border-indigo-300 bg-indigo-100 text-indigo-800'
                              }`}
                            >
                              Admin {adminTier === 1 ? 'I' : adminTier === 2 ? 'II' : 'III'}
                            </span>
                          )}
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-2">
                          <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                            <input
                              type="checkbox"
                              checked={user.active}
                              disabled={!manageable || isSelf}
                              onChange={(event) =>
                                handleStatusChange(user.id, event.target.checked)
                              }
                            />
                            Active
                          </label>
                          <label
                            className="inline-flex items-center gap-1.5 text-xs text-slate-600"
                            title={!manageable ? disabledTitle : undefined}
                          >
                            <input
                              type="checkbox"
                              checked={
                                emailNotificationOverrides[user.id] ??
                                user.emailNotificationsEnabled
                              }
                              disabled={
                                !manageable || emailNotificationPending.has(user.id)
                              }
                              onChange={(event) =>
                                handleEmailNotificationsChange(
                                  user.id,
                                  event.target.checked
                                )
                              }
                            />
                            Email notifications
                          </label>
                        </div>
                      </div>

                      <div className="mt-2.5 grid grid-cols-2 gap-x-2.5 gap-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                        {rowRoleOptions.map((role) => {
                          const checked = roleList.includes(role);
                          const roleDisabled =
                            !manageable || !canManageRole(actorRoles, role);
                          return (
                            <label
                              key={`${user.id}-mobile-${role}`}
                              className={`inline-flex items-center gap-1.5 text-[11px] ${
                                roleDisabled ? 'text-slate-400' : 'text-slate-700'
                              }`}
                              title={roleDisabled ? disabledTitle : undefined}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={roleDisabled}
                                onChange={() =>
                                  handleRoleChange(user.id, toggleRoleInList(roleList, role))
                                }
                              />
                              <span className="truncate">{getRoleDisplayLabel(role)}</span>
                            </label>
                          );
                        })}
                      </div>

                      <div className="mt-2.5 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                        <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                          LO Desk Submit Access
                        </p>
                        <div className="grid grid-cols-1 gap-1.5">
                          <label className="inline-flex items-center gap-2 text-[11px] text-slate-700">
                            <input
                              type="checkbox"
                              checked={user.loDisclosureSubmissionEnabled}
                              disabled={!manageable}
                              onChange={(event) =>
                                handleDeskPermissionsChange(user.id, {
                                  loDisclosureSubmissionEnabled: event.target.checked,
                                  loQcSubmissionEnabled: user.loQcSubmissionEnabled,
                                })
                              }
                            />
                            Disclosure Submit
                          </label>
                          <label className="inline-flex items-center gap-2 text-[11px] text-slate-700">
                            <input
                              type="checkbox"
                              checked={user.loQcSubmissionEnabled}
                              disabled={!manageable}
                              onChange={(event) =>
                                handleDeskPermissionsChange(user.id, {
                                  loDisclosureSubmissionEnabled:
                                    user.loDisclosureSubmissionEnabled,
                                  loQcSubmissionEnabled: event.target.checked,
                                })
                              }
                            />
                            Processing Submit
                          </label>
                        </div>
                        <p className="mt-1.5 text-[10px] text-slate-500">
                          Applies to LO submission access.
                        </p>
                      </div>

                      {(roleList.includes(UserRole.PROCESSOR_JR) ||
                        roleList.includes(UserRole.PROCESSOR_SR)) && (
                        <div className="mt-2.5 rounded-lg border border-violet-200 bg-violet-50/60 p-2.5">
                          <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-violet-700">
                            {getProcessingPanelTitle(roleList)}
                          </p>
                          <div className="grid grid-cols-1 gap-1.5">
                            {getAssignmentCheckboxOptions(user).map((option) => {
                              const checked = user.processingAssignmentGroups.includes(option.value);
                              return (
                                <label
                                  key={`${user.id}-mobile-${option.value}`}
                                  className="inline-flex items-center gap-2 text-[11px] text-slate-700"
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    disabled={!manageable}
                                    onChange={(event) => {
                                      const nextGroups = event.target.checked
                                        ? [...user.processingAssignmentGroups, option.value]
                                        : user.processingAssignmentGroups.filter(
                                            (group) => group !== option.value
                                          );
                                      handleProcessingAssignmentsChange(
                                        user.id,
                                        nextGroups as ProcessingAssignmentGroup[]
                                      );
                                    }}
                                  />
                                  {option.label}
                                </label>
                              );
                            })}
                          </div>
                          <p className="mt-1.5 text-[10px] text-slate-500">
                            {getProcessingPanelHint(roleList)}
                          </p>
                        </div>
                      )}

                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {inviteEmails.includes(user.email.toLowerCase()) && (
                          <span className="inline-flex rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-700">
                            Invite Pending
                          </span>
                        )}
                        <span className="text-[11px] text-slate-400">
                          Created <FormatDate date={user.createdAt} />
                        </span>
                      </div>

                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        <button
                          onClick={() => handleEditUserName(user.id, user.name)}
                          disabled={!manageable && !isSelf}
                          title={!manageable && !isSelf ? disabledTitle : undefined}
                          className="app-btn-secondary h-8 px-2.5 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          Edit Name
                        </button>
                        <button
                          onClick={() => handleEditUserEmail(user.id, user.email)}
                          disabled={!manageable && !isSelf}
                          title={!manageable && !isSelf ? disabledTitle : undefined}
                          className="app-btn-secondary h-8 px-2.5 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          Edit Email
                        </button>
                        <button
                          onClick={() => handleResetPassword(user.id)}
                          disabled={!manageable}
                          title={!manageable ? disabledTitle : undefined}
                          className="app-btn-secondary h-8 px-2.5 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          Reset Password
                        </button>
                        <button
                          onClick={() => handleSendResetEmail(user.email)}
                          disabled={!manageable}
                          title={!manageable ? disabledTitle : undefined}
                          className="app-btn-secondary h-8 px-2.5 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          Send Reset Link
                        </button>
                        <button
                          onClick={() => openChatDesignations(user)}
                          disabled={!manageable}
                          title={!manageable ? disabledTitle : undefined}
                          className="app-btn-secondary h-8 px-2.5 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          <MessageCircle className="h-3.5 w-3.5" />
                          Chat Designations
                        </button>
                        <button
                          onClick={() => handleDeleteUser(user.id)}
                          disabled={!manageable || isSelf}
                          title={!manageable || isSelf ? disabledTitle : undefined}
                          className="app-btn-danger h-8 px-2.5 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          Delete Account
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>

      <div className={`app-surface-card p-6 ${view === 'people' ? 'hidden' : ''}`}>
        <h2 className="text-lg font-semibold text-slate-900">Pending Invites</h2>
        <p className="text-sm text-slate-500 mt-1">Invitations waiting to be accepted.</p>
        <div className="mt-4 space-y-2">
          {renderStatus(pendingStatus)}
          {invites.length === 0 && (
            <p className="text-sm text-slate-500">No pending invites.</p>
          )}
          {invites.map((invite) => {
            const inviteManageable = canManageRole(actorRoles, invite.role);
            const inviteDisabledTitle = inviteManageable
              ? undefined
              : "You can't manage invites for roles above your admin tier.";
            return (
              <div
                key={invite.id}
                className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 border border-slate-200 rounded-lg px-4 py-2"
              >
                <div>
                  <p className="text-sm font-medium text-slate-900">{invite.email}</p>
                  <p className="text-xs text-slate-500">
                    {getRoleDisplayLabel(invite.role)} • Expires{' '}
                    <FormatDate date={invite.expiresAt} />
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <span className="text-slate-400">
                    Sent <FormatDate date={invite.createdAt} />
                  </span>
                  <button
                    onClick={() => handleResendInvite(invite.id)}
                    disabled={!inviteManageable || (invite.role === UserRole.MEDIA && !assignableSet.has(invite.role))}
                    title={inviteDisabledTitle}
                    className="app-btn-secondary h-8 px-2.5 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    Resend
                  </button>
                  <button
                    onClick={() => handleDeleteInvite(invite.id)}
                    disabled={!inviteManageable}
                    title={inviteDisabledTitle}
                    className="app-btn-danger h-8 px-2.5 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    Delete
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {actionDialog && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/45 p-4">
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="user-action-dialog-title"
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
            onSubmit={(event) => {
              event.preventDefault();
              closeActionDialog(
                actionDialog.mode === 'confirm' ? 'confirmed' : actionDialog.value.trim() || null,
              );
            }}
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 id="user-action-dialog-title" className="text-lg font-semibold text-slate-900">
                  {actionDialog.title}
                </h2>
                <p className="mt-2 text-sm text-slate-600">{actionDialog.message}</p>
              </div>
              <button
                type="button"
                onClick={() => closeActionDialog(null)}
                className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            {actionDialog.mode === 'prompt' && (
              <input
                autoFocus
                type={actionDialog.inputType || 'text'}
                value={actionDialog.value}
                onChange={(event) =>
                  setActionDialog((current) =>
                    current ? { ...current, value: event.target.value } : current,
                  )
                }
                className="app-input mt-5 w-full"
                required
              />
            )}
            <div className="mt-6 flex justify-end gap-3">
              <button type="button" onClick={() => closeActionDialog(null)} className="app-btn-secondary">
                Cancel
              </button>
              <button type="submit" className={actionDialog.title.includes('Delete') ? 'app-btn-danger' : 'app-btn-primary'}>
                Confirm
              </button>
            </div>
          </form>
        </div>
      )}

      {chatDesignationUser && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Chat designations"
        >
          <div className="max-h-[90vh] w-full max-w-3xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 bg-slate-50 px-5 py-4">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-blue-700">
                  Chat Designations
                </p>
                <h2 className="mt-1 text-xl font-extrabold text-slate-900">
                  {chatDesignationUser.name}
                </h2>
                <p className="text-sm text-slate-500">{chatDesignationUser.email}</p>
              </div>
              <button
                type="button"
                onClick={() => setChatDesignationUser(null)}
                className="rounded-full p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
                aria-label="Close chat designations"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="max-h-[calc(90vh-11rem)] overflow-y-auto p-5">
              <p className="mb-4 rounded-xl border border-blue-100 bg-blue-50 px-3 py-2 text-sm text-blue-800">
                Assign the desks this user can handle. For Scenario Desk, filters narrow routing by
                lender, loan type, or state. Leave filters blank to make the user a general fallback
                for that desk.
              </p>
              <div className="space-y-4">
                {chatDesignationDraft.map((assignment) => {
                  const option = SUPPORT_DESK_OPTIONS.find((entry) => entry.desk === assignment.desk);
                  return (
                    <div
                      key={assignment.desk}
                      className={`rounded-2xl border p-4 ${
                        assignment.active
                          ? 'border-blue-200 bg-blue-50/50'
                          : 'border-slate-200 bg-slate-50/70'
                      }`}
                    >
                      <label className="flex items-center gap-2 text-sm font-bold text-slate-900">
                        <input
                          type="checkbox"
                          checked={assignment.active}
                          onChange={(event) =>
                            updateChatDesignationDraft(assignment.desk, {
                              active: event.target.checked,
                            })
                          }
                        />
                        {option?.label || assignment.desk}
                      </label>
                      <div className="mt-3 grid gap-3 md:grid-cols-3">
                        <label className="block text-xs font-semibold text-slate-600">
                          Lenders
                          <input
                            value={listToCsv(assignment.lenders)}
                            onChange={(event) =>
                              updateChatDesignationDraft(assignment.desk, {
                                lenders: csvToList(event.target.value),
                              })
                            }
                            placeholder="UWM, Rocket, ..."
                            className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-normal text-slate-900"
                          />
                        </label>
                        <label className="block text-xs font-semibold text-slate-600">
                          Loan Types
                          <input
                            value={listToCsv(assignment.loanTypes)}
                            onChange={(event) =>
                              updateChatDesignationDraft(assignment.desk, {
                                loanTypes: csvToList(event.target.value),
                              })
                            }
                            placeholder="FHA, Non-QM, VA"
                            className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-normal text-slate-900"
                          />
                        </label>
                        <label className="block text-xs font-semibold text-slate-600">
                          States
                          <input
                            value={listToCsv(assignment.states)}
                            onChange={(event) =>
                              updateChatDesignationDraft(assignment.desk, {
                                states: csvToList(event.target.value),
                              })
                            }
                            placeholder="CA, TX, AZ"
                            className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-normal text-slate-900"
                          />
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="flex flex-col-reverse gap-2 border-t border-slate-200 bg-white px-5 py-4 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => setChatDesignationUser(null)}
                className="app-btn-secondary"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveChatDesignations}
                disabled={isSavingChatDesignations}
                className="app-btn-primary disabled:cursor-not-allowed disabled:opacity-70"
              >
                {isSavingChatDesignations ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <MessageCircle className="h-4 w-4" />
                )}
                Save Designations
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
