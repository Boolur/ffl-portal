'use server';

import { prisma } from '@/lib/prisma';
import { revalidatePath } from 'next/cache';
import { OnboardingStatus, ProcessingPipelineSheet, UserRole } from '@prisma/client';
import { hash } from 'bcryptjs';
import { randomBytes } from 'crypto';
import { sendEmail } from '@/lib/email';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { getRoleDisplayLabel } from '@/lib/roleLabels';
import {
  getSeniorProcessorAssignmentGroup,
  normalizeProcessingAssignmentGroups,
  PROCESSING_ASSIGNMENT_OPTIONS,
  usesGroupsForSeniorOwnership,
} from '@/lib/processingRouting';
import { listProcessingAssignmentOptions } from '@/lib/processingAssignmentDirectory';
import {
  assignableRolesFor,
  canAccessUserManagement,
  canAssignRole,
  canManageRole,
  canManageUser,
  highestAdminTier,
} from '@/lib/adminTiers';
import { ensureWebsiteLoanOfficerProfileDraft } from '@/lib/websiteLoanOfficerProfiles';
import { isOnboardingEnabled } from '@/lib/onboardingFeature';
import { mediaWorkspaceAvailable } from '@/lib/mediaFeature';

// The legacy `UserRole.ADMIN` value should never be assigned to new users;
// admins must pick one of the explicit tiers instead.
const ALLOWED_ROLES: UserRole[] = Object.values(UserRole).filter(
  (role) =>
    role !== UserRole.ADMIN &&
    role !== UserRole.ONBOARDING &&
    role !== UserRole.QC &&
    role !== UserRole.VA &&
    role !== UserRole.VA_TITLE &&
    role !== UserRole.VA_PAYOFF &&
    role !== UserRole.VA_APPRAISAL &&
    role !== UserRole.VA_HOI,
);
const INVITE_TTL_DAYS = 7;
const INVITE_TTL_HOURS = INVITE_TTL_DAYS * 24;
const RESET_TTL_HOURS = 2;
const BISU_EMAIL_DOMAIN = 'bisuhomeloans.com';

const normalizeEmail = (email: string) => email.toLowerCase().trim();
const getBaseUrl = () => process.env.NEXTAUTH_URL || 'http://localhost:3000';
const isValidEmail = (email: string) =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
const toBisuEmail = (email: string) => {
  const localPart = normalizeEmail(email).split('@')[0];
  return localPart ? `${localPart}@${BISU_EMAIL_DOMAIN}` : '';
};
const normalizeRoleList = (roles: UserRole[]) =>
  Array.from(new Set(roles.filter((role) => ALLOWED_ROLES.includes(role))));

async function syncWebsiteProfileForRoles(
  userId: string,
  name: string,
  roles: UserRole[],
) {
  if (roles.includes(UserRole.LOAN_OFFICER)) {
    await ensureWebsiteLoanOfficerProfileDraft(userId, name);
    return;
  }
  await prisma.websiteLoanOfficerProfile.updateMany({
    where: { userId },
    data: { publishedAt: null },
  });
}

// Returns the authenticated User Management actor, or null if the caller is
// not logged in or lacks any admin-tier access. Every mutation below uses
// this to short-circuit before touching the database.
async function getUserManagementActor(): Promise<
  | {
      userId: string;
      role: UserRole;
      roles: UserRole[];
    }
  | null
> {
  const session = await getServerSession(authOptions);
  const userId = session?.user?.id as string | undefined;
  const role = session?.user?.role as UserRole | undefined;
  const sessionRoles = session?.user?.roles as UserRole[] | undefined;
  const roles = sessionRoles && sessionRoles.length > 0 ? sessionRoles : role ? [role] : [];
  if (!userId || roles.length === 0) return null;
  if (!canAccessUserManagement(roles)) return null;
  return { userId, role: role ?? roles[0], roles };
}

// Expose the actor + the list of roles they're allowed to assign. Read-only
// helper consumed by the User Management page to hydrate UI dropdowns.
export async function getUserManagementContext() {
  const actor = await getUserManagementActor();
  if (!actor) {
    return { actorRoles: [] as UserRole[], assignableRoles: [] as UserRole[] };
  }
  return {
    actorRoles: actor.roles,
    assignableRoles: assignableRolesFor(actor.roles),
  };
}

// Load the highest-tier role info for a target user so we can feed it to
// canManageUser. Returns null if the user doesn't exist.
async function loadTargetUserRoles(
  userId: string,
): Promise<UserRole[] | null> {
  const target = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, roles: true },
  });
  if (!target) return null;
  const combined = new Set<UserRole>([target.role, ...(target.roles ?? [])]);
  return Array.from(combined);
}
// A Sr-only Processor owns their own routing group so LOs can select them and
// Jr Processors can be routed to them. Users who are also Jr Processors keep
// their groups as Jr queue routing instead.
async function syncSeniorProcessorOwnGroup(userId: string, previousRoles: UserRole[] = []) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, role: true, roles: true, processingAssignmentGroups: true },
  });
  if (!user || !usesGroupsForSeniorOwnership(user)) return;

  const ownGroup = getSeniorProcessorAssignmentGroup(user);
  const wasJrProcessor = previousRoles.includes(UserRole.PROCESSOR_JR);
  if (!wasJrProcessor && user.processingAssignmentGroups.includes(ownGroup)) return;

  const existingOwner = await prisma.user.findFirst({
    where: {
      id: { not: user.id },
      active: true,
      processingAssignmentGroups: { has: ownGroup },
      OR: [
        { role: UserRole.PROCESSOR_SR },
        { roles: { has: UserRole.PROCESSOR_SR } },
      ],
      NOT: [
        { role: UserRole.PROCESSOR_JR },
        { roles: { has: UserRole.PROCESSOR_JR } },
      ],
    },
    select: { id: true },
  });

  // Former Jr routing groups would otherwise turn into Sr ownership claims.
  const keptGroups = wasJrProcessor ? [] : user.processingAssignmentGroups;
  const nextGroups = existingOwner
    ? keptGroups
    : Array.from(new Set([...keptGroups, ownGroup]));
  await prisma.user.update({
    where: { id: user.id },
    data: { processingAssignmentGroups: nextGroups },
  });
}

const formatRoleLabel = (role: UserRole) => getRoleDisplayLabel(role);
const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

function buildAccountInviteEmail(input: {
  recipientName: string;
  role: UserRole;
  inviteUrl: string;
  baseUrl: string;
}) {
  const roleLabel = formatRoleLabel(input.role);
  const subject = 'Welcome to BISU Portal - Set up your account';
  const logoUrl = process.env.EMAIL_BRAND_LOGO_URL?.trim() || `${input.baseUrl}/logo.png`;

  const html = `
  <div style="margin:0;padding:24px;background:#f8fafc;font-family:Inter,Segoe UI,Arial,sans-serif;color:#0f172a;">
    <table role="presentation" style="max-width:680px;width:100%;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">
      <tr>
        <td style="padding:20px 24px;border-bottom:1px solid #e2e8f0;background:linear-gradient(135deg,#eff6ff,#eef2ff);">
          <table role="presentation" style="width:100%;">
            <tr>
              <td style="vertical-align:middle;">
                <img src="${escapeHtml(
                  logoUrl
                )}" alt="BISU Home Loans" width="180" style="display:block;width:180px;max-width:180px;height:auto;max-height:44px;object-fit:contain;" />
              </td>
              <td style="vertical-align:middle;text-align:right;">
                <span style="display:inline-block;padding:6px 10px;border-radius:999px;background:#dbeafe;color:#1d4ed8;font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;">Account Invite</span>
              </td>
            </tr>
          </table>
        </td>
      </tr>
      <tr>
        <td style="padding:28px 24px 8px;">
          <h1 style="margin:0 0 10px;font-size:24px;line-height:1.2;color:#0f172a;">You're invited to BISU Portal</h1>
          <p style="margin:0;color:#475569;font-size:15px;line-height:1.7;">
            Hi ${escapeHtml(
              input.recipientName
            )}, your account is ready. Click below to create your password and finish setup.
          </p>
        </td>
      </tr>
      <tr>
        <td style="padding:4px 24px 12px;">
          <table role="presentation" style="width:100%;border-collapse:collapse;">
            <tr>
              <td style="padding:10px 0;color:#64748b;font-size:13px;font-weight:600;width:140px;vertical-align:top;">Role</td>
              <td style="padding:10px 0;color:#0f172a;font-size:14px;font-weight:700;">${escapeHtml(
                roleLabel
              )}</td>
            </tr>
            <tr>
              <td style="padding:10px 0;color:#64748b;font-size:13px;font-weight:600;width:140px;vertical-align:top;">Invite Expires</td>
              <td style="padding:10px 0;color:#0f172a;font-size:14px;font-weight:700;">In ${INVITE_TTL_DAYS} days</td>
            </tr>
          </table>
        </td>
      </tr>
      <tr>
        <td style="padding:16px 24px 28px;">
          <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="border-collapse:separate;">
            <tr>
              <td bgcolor="#1d4ed8" style="border-radius:12px;background:#1d4ed8;">
                <a
                  href="${escapeHtml(input.inviteUrl)}"
                  style="display:inline-block;padding:14px 24px;border:1px solid #1e40af;border-radius:12px;background:linear-gradient(135deg,#2563eb,#1d4ed8);color:#ffffff;font-size:15px;line-height:1.2;font-weight:700;text-decoration:none;letter-spacing:0.01em;"
                >
                  Set Up My Account
                </a>
              </td>
            </tr>
          </table>
          <p style="margin:14px 0 0;color:#64748b;font-size:12px;line-height:1.6;">
            If the button above does not work, copy and paste this URL into your browser:<br />
            <a href="${escapeHtml(input.inviteUrl)}" style="color:#2563eb;text-decoration:none;">${escapeHtml(
    input.inviteUrl
  )}</a>
          </p>
          <p style="margin:16px 0 0;color:#94a3b8;font-size:12px;line-height:1.6;">
            This invitation link is private to you. If you did not expect this email, you can safely ignore it.
          </p>
        </td>
      </tr>
    </table>
  </div>
  `;

  const text = [
    'You are invited to BISU Portal.',
    '',
    `Name: ${input.recipientName}`,
    `Role: ${roleLabel}`,
    `Invite expires in: ${INVITE_TTL_DAYS} days`,
    '',
    `Set up your account: ${input.inviteUrl}`,
  ].join('\n');

  return { subject, html, text };
}

function buildPasswordResetEmail(input: {
  recipientName: string;
  resetUrl: string;
  baseUrl: string;
}) {
  const subject = 'Reset your BISU Portal password';
  const logoUrl = process.env.EMAIL_BRAND_LOGO_URL?.trim() || `${input.baseUrl}/logo.png`;

  const html = `
  <div style="margin:0;padding:24px;background:#f8fafc;font-family:Inter,Segoe UI,Arial,sans-serif;color:#0f172a;">
    <table role="presentation" style="max-width:680px;width:100%;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">
      <tr>
        <td style="padding:20px 24px;border-bottom:1px solid #e2e8f0;background:linear-gradient(135deg,#eff6ff,#eef2ff);">
          <table role="presentation" style="width:100%;">
            <tr>
              <td style="vertical-align:middle;">
                <img src="${escapeHtml(
                  logoUrl
                )}" alt="BISU Home Loans" width="180" style="display:block;width:180px;max-width:180px;height:auto;max-height:44px;object-fit:contain;" />
              </td>
              <td style="vertical-align:middle;text-align:right;">
                <span style="display:inline-block;padding:6px 10px;border-radius:999px;background:#dbeafe;color:#1d4ed8;font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;">Security</span>
              </td>
            </tr>
          </table>
        </td>
      </tr>
      <tr>
        <td style="padding:28px 24px 8px;">
          <h1 style="margin:0 0 10px;font-size:24px;line-height:1.2;color:#0f172a;">Reset your password</h1>
          <p style="margin:0;color:#475569;font-size:15px;line-height:1.7;">
            Hi ${escapeHtml(
              input.recipientName
            )}, we received a request to reset your BISU Portal password.
          </p>
        </td>
      </tr>
      <tr>
        <td style="padding:4px 24px 12px;">
          <table role="presentation" style="width:100%;border-collapse:collapse;">
            <tr>
              <td style="padding:10px 0;color:#64748b;font-size:13px;font-weight:600;width:140px;vertical-align:top;">Link Expires</td>
              <td style="padding:10px 0;color:#0f172a;font-size:14px;font-weight:700;">In ${RESET_TTL_HOURS} hours</td>
            </tr>
            <tr>
              <td style="padding:10px 0;color:#64748b;font-size:13px;font-weight:600;width:140px;vertical-align:top;">Action</td>
              <td style="padding:10px 0;color:#0f172a;font-size:14px;font-weight:700;">Create a new password</td>
            </tr>
          </table>
        </td>
      </tr>
      <tr>
        <td style="padding:16px 24px 28px;">
          <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="border-collapse:separate;">
            <tr>
              <td bgcolor="#1d4ed8" style="border-radius:12px;background:#1d4ed8;">
                <a
                  href="${escapeHtml(input.resetUrl)}"
                  style="display:inline-block;padding:14px 24px;border:1px solid #1e40af;border-radius:12px;background:linear-gradient(135deg,#2563eb,#1d4ed8);color:#ffffff;font-size:15px;line-height:1.2;font-weight:700;text-decoration:none;letter-spacing:0.01em;"
                >
                  Reset Password
                </a>
              </td>
            </tr>
          </table>
          <p style="margin:14px 0 0;color:#64748b;font-size:12px;line-height:1.6;">
            If the button above does not work, copy and paste this URL into your browser:<br />
            <a href="${escapeHtml(input.resetUrl)}" style="color:#2563eb;text-decoration:none;">${escapeHtml(
    input.resetUrl
  )}</a>
          </p>
          <p style="margin:16px 0 0;color:#94a3b8;font-size:12px;line-height:1.6;">
            If you did not request this, you can safely ignore this email.
          </p>
        </td>
      </tr>
    </table>
  </div>
  `;

  const text = [
    'We received a request to reset your BISU Portal password.',
    '',
    `Name: ${input.recipientName}`,
    `Reset link expires in: ${RESET_TTL_HOURS} hours`,
    '',
    `Reset your password: ${input.resetUrl}`,
    '',
    'If you did not request this, you can ignore this email.',
  ].join('\n');

  return { subject, html, text };
}

function buildEmailUpdatedEmail(input: {
  recipientName: string;
  newEmail: string;
  baseUrl: string;
}) {
  const subject = 'Your BISU Portal email has been updated';
  const logoUrl = process.env.EMAIL_BRAND_LOGO_URL?.trim() || `${input.baseUrl}/logo.png`;
  const portalUrl = input.baseUrl;

  const html = `
  <div style="margin:0;padding:24px;background:#f8fafc;font-family:Inter,Segoe UI,Arial,sans-serif;color:#0f172a;">
    <table role="presentation" style="max-width:680px;width:100%;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">
      <tr>
        <td style="padding:20px 24px;border-bottom:1px solid #e2e8f0;background:linear-gradient(135deg,#eff6ff,#eef2ff);">
          <table role="presentation" style="width:100%;">
            <tr>
              <td style="vertical-align:middle;">
                <img src="${escapeHtml(logoUrl)}" alt="BISU Home Loans" width="180" style="display:block;width:180px;max-width:180px;height:auto;max-height:44px;object-fit:contain;" />
              </td>
              <td style="vertical-align:middle;text-align:right;">
                <span style="display:inline-block;padding:6px 10px;border-radius:999px;background:#dbeafe;color:#1d4ed8;font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;">Account Update</span>
              </td>
            </tr>
          </table>
        </td>
      </tr>
      <tr>
        <td style="padding:28px 24px 8px;">
          <h1 style="margin:0 0 10px;font-size:24px;line-height:1.2;color:#0f172a;">Your sign-in email has been updated</h1>
          <p style="margin:0;color:#475569;font-size:15px;line-height:1.7;">
            Hi ${escapeHtml(input.recipientName)}, your email has been updated on
            <a href="${portalUrl}" style="color:#2563eb;text-decoration:none;">www.bisuportal.com</a>
            to <strong style="color:#0f172a;">${escapeHtml(input.newEmail)}</strong>.
          </p>
        </td>
      </tr>
      <tr>
        <td style="padding:16px 24px 28px;">
          <p style="margin:0;color:#475569;font-size:14px;line-height:1.7;">
            Use this new email address the next time you sign in. Your password has not changed.
          </p>
          <p style="margin:16px 0 0;color:#94a3b8;font-size:12px;line-height:1.6;">
            If you were not expecting this update, contact your BISU Portal administrator.
          </p>
        </td>
      </tr>
    </table>
  </div>
  `;

  const text = [
    `Hi ${input.recipientName},`,
    '',
    `Your email has been updated on www.bisuportal.com to ${input.newEmail}.`,
    'Use this new email address the next time you sign in. Your password has not changed.',
    '',
    'If you were not expecting this update, contact your BISU Portal administrator.',
  ].join('\n');

  return { subject, html, text };
}

export async function getAllUsers() {
  return prisma.user.findMany({
    where: { role: { not: UserRole.ONBOARDING } },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      roles: true,
      loDisclosureSubmissionEnabled: true,
      loQcSubmissionEnabled: true,
      processingAssignmentGroups: true,
      emailNotificationsEnabled: true,
      supportDeskAssignments: {
        select: {
          desk: true,
          active: true,
          lenders: true,
          loanTypes: true,
          states: true,
        },
        orderBy: { desk: 'asc' },
      },
      active: true,
      createdAt: true,
    },
  });
}

export async function createUser({
  name,
  email,
  roles,
  password,
}: {
  name: string;
  email: string;
  roles: UserRole[];
  password: string;
}) {
  const actor = await getUserManagementActor();
  if (!actor) return { success: false, error: 'Not authorized.' };

  const trimmedName = name.trim();
  const trimmedEmail = normalizeEmail(email);
  const trimmedPassword = password.trim();

  if (!trimmedName || !trimmedEmail || !trimmedPassword) {
    return { success: false, error: 'Name, email, and password are required.' };
  }

  const normalizedRoles = normalizeRoleList(roles);
  if (normalizedRoles.length === 0) {
    return { success: false, error: 'Select at least one valid role.' };
  }

  for (const r of normalizedRoles) {
    if (!canAssignRole(actor.roles, r)) {
      return {
        success: false,
        error: `You cannot create a user with role ${getRoleDisplayLabel(r)}.`,
      };
    }
  }

  const existing = await prisma.user.findUnique({
    where: { email: trimmedEmail },
    select: { id: true },
  });

  if (existing) {
    return { success: false, error: 'A user with this email already exists.' };
  }

  const passwordHash = await hash(trimmedPassword, 10);

  const user = await prisma.user.create({
    data: {
      name: trimmedName,
      email: trimmedEmail,
      role: normalizedRoles[0],
      roles: normalizedRoles,
      loDisclosureSubmissionEnabled: false,
      loQcSubmissionEnabled: true,
      processingAssignmentGroups: [],
      passwordHash,
      active: true,
    },
    select: { id: true, name: true },
  });
  await syncSeniorProcessorOwnGroup(user.id);
  await syncWebsiteProfileForRoles(user.id, user.name, normalizedRoles);

  revalidatePath('/admin/users');
  return { success: true };
}

export async function getPendingInvites() {
  const now = new Date();
  return prisma.inviteToken.findMany({
    where: {
      acceptedAt: null,
      expiresAt: { gt: now },
      role: { not: UserRole.ONBOARDING },
    },
    select: {
      id: true,
      email: true,
      role: true,
      createdAt: true,
      expiresAt: true,
    },
    orderBy: { createdAt: 'desc' },
  });
}

export async function inviteUser({
  name,
  email,
  role,
  createdById,
}: {
  name: string;
  email: string;
  role: UserRole;
  createdById: string;
}) {
  try {
    const actor = await getUserManagementActor();
    if (!actor) return { success: false, error: 'Not authorized.' };

    const trimmedName = name.trim();
    const trimmedEmail = normalizeEmail(email);

    if (!trimmedName || !trimmedEmail) {
      return { success: false, error: 'Name and email are required.' };
    }

    if (!ALLOWED_ROLES.includes(role)) {
      return { success: false, error: 'Invalid role selected.' };
    }

    if (!canAssignRole(actor.roles, role)) {
      return {
        success: false,
        error: `You cannot invite a user with role ${getRoleDisplayLabel(role)}.`,
      };
    }

    const existing = await prisma.user.findUnique({
      where: { email: trimmedEmail },
      select: { id: true, active: true },
    });

    if (existing?.active) {
      return { success: false, error: 'A user with this email already exists.' };
    }

    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + INVITE_TTL_HOURS * 60 * 60 * 1000);

    await prisma.inviteToken.create({
      data: {
        token,
        email: trimmedEmail,
        name: trimmedName,
        role,
        createdById,
        expiresAt,
      },
    });

    const inviteUrl = `${getBaseUrl()}/auth/invite/${token}`;
    const inviteEmail = buildAccountInviteEmail({
      recipientName: trimmedName,
      role,
      inviteUrl,
      baseUrl: getBaseUrl(),
    });
    await sendEmail({
      to: trimmedEmail,
      subject: inviteEmail.subject,
      text: inviteEmail.text,
      html: inviteEmail.html,
      senderCategory: 'noreply',
    });

    revalidatePath('/admin/users');
    return { success: true };
  } catch (error) {
    console.error('Failed to send invite email', error);
    const message =
      error instanceof Error && error.message
        ? error.message
        : 'Failed to send invite email.';
    return { success: false, error: message };
  }
}

export async function deleteInvite(inviteId: string) {
  const actor = await getUserManagementActor();
  if (!actor) return { success: false, error: 'Not authorized.' };

  if (!inviteId) {
    return { success: false, error: 'Missing invite ID.' };
  }

  // Don't let Admin II revoke an Admin III invite (or similar).
  const invite = await prisma.inviteToken.findUnique({
    where: { id: inviteId },
    select: { role: true },
  });
  if (!invite) {
    return { success: false, error: 'Invite not found.' };
  }
  if (!canManageRole(actor.roles, invite.role)) {
    return { success: false, error: 'You cannot manage invites for this role.' };
  }

  await prisma.inviteToken.delete({
    where: { id: inviteId },
  });

  revalidatePath('/admin/users');
  return { success: true };
}

export async function resendInvite(inviteId: string) {
  const actor = await getUserManagementActor();
  if (!actor) return { success: false, error: 'Not authorized.' };

  if (!inviteId) {
    return { success: false, error: 'Missing invite ID.' };
  }

  try {
    const existing = await prisma.inviteToken.findUnique({
      where: { id: inviteId },
    });

    if (!existing || existing.acceptedAt) {
      return { success: false, error: 'Invite is invalid or already accepted.' };
    }

    if (!canAssignRole(actor.roles, existing.role)) {
      return { success: false, error: 'You cannot manage invites for this role.' };
    }

    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + INVITE_TTL_HOURS * 60 * 60 * 1000);

    await prisma.$transaction([
      prisma.inviteToken.delete({ where: { id: inviteId } }),
      prisma.inviteToken.create({
        data: {
          token,
          email: existing.email,
          role: existing.role,
          createdById: existing.createdById,
          expiresAt,
        },
      }),
    ]);

    const inviteUrl = `${getBaseUrl()}/auth/invite/${token}`;
    const inviteEmail = buildAccountInviteEmail({
      recipientName: existing.name?.trim() || existing.email,
      role: existing.role,
      inviteUrl,
      baseUrl: getBaseUrl(),
    });
    await sendEmail({
      to: existing.email,
      subject: inviteEmail.subject,
      text: inviteEmail.text,
      html: inviteEmail.html,
      senderCategory: 'noreply',
    });

    revalidatePath('/admin/users');
    return { success: true };
  } catch (error) {
    console.error('Failed to resend invite email', error);
    const message =
      error instanceof Error && error.message
        ? error.message
        : 'Failed to resend invite email.';
    return { success: false, error: message };
  }
}

export async function acceptInvite({
  token,
  password,
  name,
}: {
  token: string;
  password: string;
  name?: string;
}) {
  try {
    const invite = await prisma.inviteToken.findUnique({
      where: { token },
      include: { onboardingCase: { select: { id: true, status: true } } },
    });

    if (!invite || invite.acceptedAt || invite.expiresAt < new Date()) {
      return { success: false, error: 'Invite is invalid or expired.' };
    }
    if (invite.role === UserRole.ONBOARDING && !isOnboardingEnabled()) {
      return { success: false, error: 'Employee onboarding is temporarily unavailable.' };
    }
    if (invite.role === UserRole.MEDIA && !mediaWorkspaceAvailable()) {
      return { success: false, error: 'Media invitations are temporarily unavailable.' };
    }
    if (
      invite.onboardingCase &&
      invite.onboardingCase.status !== OnboardingStatus.INVITED
    ) {
      return { success: false, error: 'This onboarding invitation is no longer active.' };
    }

    const trimmedName = invite.name?.trim() || name?.trim() || invite.email;
    const trimmedPassword = password.trim();
    if (!trimmedName || !trimmedPassword) {
      return { success: false, error: 'Name and password are required.' };
    }

    const passwordHash = await hash(trimmedPassword, 10);

    const user = await prisma.$transaction(async (tx) => {
      const inviteClaim = await tx.inviteToken.updateMany({
        where: {
          id: invite.id,
          acceptedAt: null,
          expiresAt: { gt: new Date() },
        },
        data: { acceptedAt: new Date() },
      });
      if (inviteClaim.count !== 1) {
        throw new Error('Invite is invalid or expired.');
      }
      const existingUser = await tx.user.findUnique({
        where: { email: invite.email },
        select: { id: true, active: true },
      });
      if (existingUser?.active) {
        throw new Error('An active portal account already uses this email.');
      }
      let acceptedUser: { id: string; name: string };
      if (existingUser) {
        const reactivated = await tx.user.updateMany({
          where: { id: existingUser.id, active: false },
          data: {
            name: trimmedName,
            role: invite.role,
            roles: [invite.role],
            loDisclosureSubmissionEnabled: false,
            loQcSubmissionEnabled: true,
            passwordHash,
            active: true,
          },
        });
        if (reactivated.count !== 1) {
          throw new Error('An active portal account already uses this email.');
        }
        acceptedUser = { id: existingUser.id, name: trimmedName };
      } else {
        acceptedUser = await tx.user.create({
          data: {
            email: invite.email,
            name: trimmedName,
            role: invite.role,
            roles: [invite.role],
            loDisclosureSubmissionEnabled: false,
            loQcSubmissionEnabled: true,
            passwordHash,
            active: true,
          },
          select: { id: true, name: true },
        });
      }
      if (invite.onboardingCase) {
        const caseClaim = await tx.onboardingCase.updateMany({
          where: {
            id: invite.onboardingCase.id,
            status: OnboardingStatus.INVITED,
          },
          data: {
            userId: acceptedUser.id,
            status: OnboardingStatus.IN_PROGRESS,
          },
        });
        if (caseClaim.count !== 1) {
          throw new Error('This onboarding invitation is no longer active.');
        }
        await tx.onboardingEvent.create({
          data: {
            caseId: invite.onboardingCase.id,
            actorId: acceptedUser.id,
            action: 'INVITE_ACCEPTED',
          },
        });
      }
      return acceptedUser;
    });
    await syncSeniorProcessorOwnGroup(user.id);
    await syncWebsiteProfileForRoles(user.id, user.name, [invite.role]);
    return {
      success: true,
      email: invite.email,
      callbackUrl: invite.role === UserRole.ONBOARDING ? '/onboarding' : '/',
    };
  } catch (error) {
    console.error('Failed to accept invite', error);
    const message =
      error instanceof Error && error.message
        ? error.message
        : 'Invite failed. Please try again.';
    return { success: false, error: message };
  }
}

export async function requestPasswordReset(email: string) {
  try {
    const trimmedEmail = normalizeEmail(email);
    if (!trimmedEmail) {
      return { success: false, error: 'Email is required.' };
    }

    const user = await prisma.user.findUnique({
      where: { email: trimmedEmail },
      select: { id: true, name: true, active: true },
    });

    // Prevent account enumeration and keep UX predictable.
    if (!user || !user.active) {
      return { success: true };
    }

    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + RESET_TTL_HOURS * 60 * 60 * 1000);

    await prisma.$transaction([
      prisma.passwordResetToken.deleteMany({
        where: {
          userId: user.id,
          usedAt: null,
        },
      }),
      prisma.passwordResetToken.create({
        data: {
          token,
          userId: user.id,
          expiresAt,
        },
      }),
    ]);

    const resetUrl = `${getBaseUrl()}/auth/reset/${token}`;
    const resetEmail = buildPasswordResetEmail({
      recipientName: user.name?.trim() || trimmedEmail,
      resetUrl,
      baseUrl: getBaseUrl(),
    });
    await sendEmail({
      to: trimmedEmail,
      subject: resetEmail.subject,
      text: resetEmail.text,
      html: resetEmail.html,
      senderCategory: 'noreply',
    });

    return { success: true };
  } catch (error) {
    console.error('Failed to send password reset email', error);
    const message =
      error instanceof Error && error.message
        ? error.message
        : 'Failed to send password reset email.';
    return { success: false, error: message };
  }
}

export async function resetPasswordWithToken(token: string, password: string) {
  try {
    const trimmedToken = token.trim();
    const trimmedPassword = password.trim();

    if (!trimmedToken) {
      return { success: false, error: 'Reset token is required.' };
    }
    if (trimmedPassword.length < 8) {
      return { success: false, error: 'Password must be at least 8 characters.' };
    }

    const reset = await prisma.passwordResetToken.findUnique({
      where: { token: trimmedToken },
    });

    if (!reset || reset.usedAt || reset.expiresAt < new Date()) {
      return { success: false, error: 'Reset link is invalid or expired.' };
    }

    const passwordHash = await hash(trimmedPassword, 10);
    await prisma.$transaction([
      prisma.user.update({
        where: { id: reset.userId },
        data: { passwordHash },
      }),
      prisma.passwordResetToken.updateMany({
        where: {
          userId: reset.userId,
          usedAt: null,
        },
        data: { usedAt: new Date() },
      }),
    ]);

    return { success: true };
  } catch (error) {
    console.error('Failed to reset password with token', error);
    const message =
      error instanceof Error && error.message
        ? error.message
        : 'Unable to reset password right now.';
    return { success: false, error: message };
  }
}

export async function updateUserRoles(userId: string, roles: UserRole[]) {
  const actor = await getUserManagementActor();
  if (!actor) return { success: false, error: 'Not authorized.' };

  const normalizedRoles = normalizeRoleList(roles);
  if (normalizedRoles.length === 0) {
    return { success: false, error: 'Select at least one valid role.' };
  }

  const targetRoles = await loadTargetUserRoles(userId);
  if (!targetRoles) {
    return { success: false, error: 'User not found.' };
  }
  if (!canManageUser(actor.roles, targetRoles)) {
    return {
      success: false,
      error: 'You cannot manage users at or above your own admin tier.',
    };
  }
  for (const r of normalizedRoles) {
    if (r === UserRole.MEDIA && targetRoles.includes(r)) continue;
    if (!canAssignRole(actor.roles, r)) {
      return {
        success: false,
        error: `You cannot assign role ${getRoleDisplayLabel(r)}.`,
      };
    }
  }

  const includesLoaRole = normalizedRoles.includes(UserRole.LOA);

  const applyRoleUpdate = async () =>
    prisma.user.update({
      where: { id: userId },
      data: {
        role: normalizedRoles[0],
        roles: normalizedRoles,
      },
    });

  try {
    const updated = await applyRoleUpdate();
    await syncSeniorProcessorOwnGroup(updated.id, targetRoles);
    await syncWebsiteProfileForRoles(updated.id, updated.name, normalizedRoles);

    revalidatePath('/admin/users');
    return { success: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to update user roles.';
    const migrationHint =
      message.toLowerCase().includes('invalid input value for enum') &&
      message.toLowerCase().includes('loa');
    if (migrationHint) {
      if (!includesLoaRole) {
        return {
          success: false,
          error:
            "LOA role is not available in the database yet. Please run the latest Prisma migration, then try again.",
        };
      }
      try {
        await prisma.$executeRawUnsafe(`ALTER TYPE "UserRole" ADD VALUE IF NOT EXISTS 'LOA'`);
        const updated = await applyRoleUpdate();
        await syncSeniorProcessorOwnGroup(updated.id, targetRoles);
        await syncWebsiteProfileForRoles(updated.id, updated.name, normalizedRoles);
        revalidatePath('/admin/users');
        return { success: true };
      } catch (retryError) {
        const retryMessage =
          retryError instanceof Error ? retryError.message : 'Failed to add LOA role in database.';
        return {
          success: false,
          error:
            `LOA exists in app code but not in the database this app is connected to, and auto-fix failed. ${retryMessage}`,
        };
      }
    }
    return { success: false, error: `Failed to update user roles. ${message}` };
  }
}

export async function updateUserStatus(userId: string, active: boolean) {
  const actor = await getUserManagementActor();
  if (!actor) return { success: false, error: 'Not authorized.' };

  const targetRoles = await loadTargetUserRoles(userId);
  if (!targetRoles) return { success: false, error: 'User not found.' };
  if (!canManageUser(actor.roles, targetRoles)) {
    return {
      success: false,
      error: 'You cannot manage users at or above your own admin tier.',
    };
  }

  await prisma.user.update({
    where: { id: userId },
    data: { active },
  });

  revalidatePath('/admin/users');
  return { success: true };
}

export async function updateUserEmailNotifications(
  userId: string,
  emailNotificationsEnabled: boolean
) {
  const actor = await getUserManagementActor();
  if (!actor) return { success: false, error: 'Not authorized.' };

  const targetRoles = await loadTargetUserRoles(userId);
  if (!targetRoles) return { success: false, error: 'User not found.' };
  if (!canManageUser(actor.roles, targetRoles)) {
    return {
      success: false,
      error: 'You cannot manage users at or above your own admin tier.',
    };
  }

  await prisma.user.update({
    where: { id: userId },
    data: { emailNotificationsEnabled },
  });

  revalidatePath('/admin/users');
  return { success: true };
}

export async function updateUserDeskPermissions(input: {
  userId: string;
  loDisclosureSubmissionEnabled: boolean;
  loQcSubmissionEnabled: boolean;
}) {
  const actor = await getUserManagementActor();
  if (!actor) return { success: false, error: 'Not authorized.' };

  if (!input.userId) {
    return { success: false, error: 'Missing user ID.' };
  }

  const targetRoles = await loadTargetUserRoles(input.userId);
  if (!targetRoles) return { success: false, error: 'User not found.' };
  if (!canManageUser(actor.roles, targetRoles)) {
    return {
      success: false,
      error: 'You cannot manage users at or above your own admin tier.',
    };
  }

  await prisma.user.update({
    where: { id: input.userId },
    data: {
      loDisclosureSubmissionEnabled: Boolean(input.loDisclosureSubmissionEnabled),
      loQcSubmissionEnabled: Boolean(input.loQcSubmissionEnabled),
    },
  });

  revalidatePath('/admin/users');
  return { success: true };
}

export async function updateUserProcessingAssignments(input: {
  userId: string;
  processingAssignmentGroups: string[];
}) {
  const actor = await getUserManagementActor();
  if (!actor) return { success: false, error: 'Not authorized.' };

  if (!input.userId) {
    return { success: false, error: 'Missing user ID.' };
  }

  const targetRoles = await loadTargetUserRoles(input.userId);
  if (!targetRoles) return { success: false, error: 'User not found.' };
  if (!canManageUser(actor.roles, targetRoles)) {
    return {
      success: false,
      error: 'You cannot manage users at or above your own admin tier.',
    };
  }
  const isJrProcessor = targetRoles.includes(UserRole.PROCESSOR_JR);
  const isSrProcessor = targetRoles.includes(UserRole.PROCESSOR_SR);
  if (!isJrProcessor && !isSrProcessor) {
    return {
      success: false,
      error: 'Processing routing groups can only be assigned to Jr or Sr Processors.',
    };
  }
  const ownsSeniorGroups = isSrProcessor && !isJrProcessor;

  const target = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { processingAssignmentGroups: true },
  });
  const selectableGroups = new Set<string>([
    ...PROCESSING_ASSIGNMENT_OPTIONS.map((option) => option.value),
    ...(await listProcessingAssignmentOptions()).map((option) => option.value),
    ...(target?.processingAssignmentGroups ?? []),
  ]);
  const groups = normalizeProcessingAssignmentGroups(input.processingAssignmentGroups);
  if (groups.some((group) => !selectableGroups.has(group))) {
    return { success: false, error: 'One of the selected Processing groups is no longer available.' };
  }
  await prisma.$transaction(async (tx) => {
    if (ownsSeniorGroups && groups.length > 0) {
      const otherSeniorProcessors = await tx.user.findMany({
        where: {
          id: { not: input.userId },
          active: true,
          OR: [
            { role: UserRole.PROCESSOR_SR },
            { roles: { has: UserRole.PROCESSOR_SR } },
          ],
          NOT: [
            { role: UserRole.PROCESSOR_JR },
            { roles: { has: UserRole.PROCESSOR_JR } },
          ],
          processingAssignmentGroups: { hasSome: groups },
        },
        select: { id: true, processingAssignmentGroups: true },
      });
      for (const senior of otherSeniorProcessors) {
        await tx.user.update({
          where: { id: senior.id },
          data: {
            processingAssignmentGroups: senior.processingAssignmentGroups.filter(
              (group) => !groups.includes(group as (typeof groups)[number])
            ),
          },
        });
      }
    }

    await tx.user.update({
      where: { id: input.userId },
      data: { processingAssignmentGroups: groups },
    });

    if (ownsSeniorGroups) {
      await tx.processingPipelineLoan.updateMany({
        where: {
          sheet: {
            in: [
              ProcessingPipelineSheet.PIPELINE,
              ProcessingPipelineSheet.RESTRUCTURE,
            ],
          },
          assignmentGroup: { in: groups },
        },
        data: { seniorProcessorId: input.userId },
      });
    }
  });

  revalidatePath('/admin/users');
  revalidatePath('/tasks');
  revalidatePath('/pipeline');
  return { success: true };
}

export async function updateUserName(userId: string, name: string) {
  const actor = await getUserManagementActor();
  if (!actor) return { success: false, error: 'Not authorized.' };

  const trimmedName = name.trim();
  if (!userId) {
    return { success: false, error: 'Missing user ID.' };
  }
  if (!trimmedName) {
    return { success: false, error: 'Name cannot be empty.' };
  }

  // Actors can always edit their own name even if the tier check is a no-op.
  if (userId !== actor.userId) {
    const targetRoles = await loadTargetUserRoles(userId);
    if (!targetRoles) return { success: false, error: 'User not found.' };
    if (!canManageUser(actor.roles, targetRoles)) {
      return {
        success: false,
        error: 'You cannot manage users at or above your own admin tier.',
      };
    }
  }

  await prisma.user.update({
    where: { id: userId },
    data: { name: trimmedName },
  });

  revalidatePath('/admin/users');
  return { success: true };
}

export async function updateUserEmail(userId: string, email: string) {
  const actor = await getUserManagementActor();
  if (!actor) return { success: false, error: 'Not authorized.' };

  const nextEmail = normalizeEmail(email);
  if (!userId) {
    return { success: false, error: 'Missing user ID.' };
  }
  if (!isValidEmail(nextEmail)) {
    return { success: false, error: 'Enter a valid email address.' };
  }

  const target = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, name: true, role: true, roles: true },
  });
  if (!target) return { success: false, error: 'User not found.' };

  const targetRoles = Array.from(new Set([target.role, ...(target.roles ?? [])]));
  if (userId !== actor.userId && !canManageUser(actor.roles, targetRoles)) {
    return {
      success: false,
      error: 'You cannot manage users at or above your own admin tier.',
    };
  }

  const previousEmail = normalizeEmail(target.email);
  if (previousEmail === nextEmail) return { success: true };

  const existing = await prisma.user.findUnique({
    where: { email: nextEmail },
    select: { id: true },
  });
  if (existing && existing.id !== userId) {
    return { success: false, error: 'A user with this email already exists.' };
  }

  await prisma.$transaction([
    prisma.user.update({
      where: { id: userId },
      data: { email: nextEmail },
    }),
    prisma.auditLog.create({
      data: {
        userId: actor.userId,
        action: 'USER_EMAIL_UPDATED',
        details: JSON.stringify({
          targetUserId: userId,
          previousEmail,
          newEmail: nextEmail,
        }),
      },
    }),
  ]);

  const message = buildEmailUpdatedEmail({
    recipientName: target.name?.trim() || nextEmail,
    newEmail: nextEmail,
    baseUrl: getBaseUrl(),
  });

  try {
    await sendEmail({
      to: nextEmail,
      subject: message.subject,
      html: message.html,
      text: message.text,
      senderCategory: 'noreply',
      label: 'user email update',
    });
  } catch (error) {
    console.error('User email updated but notification failed', {
      userId,
      nextEmail,
      error,
    });
    revalidatePath('/admin/users');
    return {
      success: true,
      warning: `Email updated to ${nextEmail}, but the notification could not be sent.`,
    };
  }

  revalidatePath('/admin/users');
  return { success: true };
}

export async function migrateActiveUserEmailsToBisuDomain() {
  const actor = await getUserManagementActor();
  if (!actor || highestAdminTier(actor.roles) !== 3) {
    return { success: false, error: 'Only an Admin III can run this migration.' };
  }

  const activeUsers = await prisma.user.findMany({
    where: { active: true },
    select: { id: true, name: true, email: true },
    orderBy: { name: 'asc' },
  });
  const changes = activeUsers
    .map((user) => ({
      ...user,
      previousEmail: normalizeEmail(user.email),
      newEmail: toBisuEmail(user.email),
    }))
    .filter((user) => user.newEmail && user.newEmail !== user.previousEmail);

  if (changes.length === 0) {
    return {
      success: true,
      migratedCount: 0,
      notificationFailures: [] as string[],
    };
  }

  const targetOwners = new Map<string, string[]>();
  for (const change of changes) {
    const owners = targetOwners.get(change.newEmail) ?? [];
    owners.push(change.name);
    targetOwners.set(change.newEmail, owners);
  }
  const duplicateTargets = Array.from(targetOwners.entries()).filter(
    ([, owners]) => owners.length > 1
  );
  if (duplicateTargets.length > 0) {
    return {
      success: false,
      error: `Migration stopped because multiple active users would share: ${duplicateTargets
        .map(([email]) => email)
        .join(', ')}.`,
    };
  }

  const occupiedTargets = await prisma.user.findMany({
    where: { email: { in: changes.map((change) => change.newEmail) } },
    select: { email: true },
  });
  if (occupiedTargets.length > 0) {
    return {
      success: false,
      error: `Migration stopped because these addresses already exist: ${occupiedTargets
        .map((user) => user.email)
        .join(', ')}.`,
    };
  }

  await prisma.$transaction([
    ...changes.map((change) =>
      prisma.user.update({
        where: { id: change.id },
        data: { email: change.newEmail },
      })
    ),
    ...changes.map((change) =>
      prisma.auditLog.create({
        data: {
          userId: actor.userId,
          action: 'USER_EMAIL_UPDATED',
          details: JSON.stringify({
            targetUserId: change.id,
            previousEmail: change.previousEmail,
            newEmail: change.newEmail,
            source: 'BISU_DOMAIN_MIGRATION',
          }),
        },
      })
    ),
  ]);

  const notificationFailures: string[] = [];
  const batchSize = 5;
  for (let index = 0; index < changes.length; index += batchSize) {
    const batch = changes.slice(index, index + batchSize);
    const results = await Promise.allSettled(
      batch.map((change) => {
        const message = buildEmailUpdatedEmail({
          recipientName: change.name?.trim() || change.newEmail,
          newEmail: change.newEmail,
          baseUrl: getBaseUrl(),
        });
        return sendEmail({
          to: change.newEmail,
          subject: message.subject,
          html: message.html,
          text: message.text,
          senderCategory: 'noreply',
          label: 'BISU domain migration',
        });
      })
    );
    results.forEach((result, resultIndex) => {
      if (result.status === 'rejected') {
        notificationFailures.push(batch[resultIndex].newEmail);
        console.error('BISU domain migration notification failed', {
          email: batch[resultIndex].newEmail,
          error: result.reason,
        });
      }
    });
  }

  revalidatePath('/admin/users');
  return {
    success: true,
    migratedCount: changes.length,
    notificationFailures,
  };
}

export async function deleteUser(userId: string, currentUserId?: string) {
  try {
    const actor = await getUserManagementActor();
    if (!actor) return { success: false, error: 'Not authorized.' };

    if (!userId) {
      return { success: false, error: 'Missing user ID.' };
    }
    if (currentUserId && userId === currentUserId) {
      return { success: false, error: 'You cannot delete your own account.' };
    }
    if (userId === actor.userId) {
      return { success: false, error: 'You cannot delete your own account.' };
    }

    const targetRoles = await loadTargetUserRoles(userId);
    if (!targetRoles) return { success: false, error: 'User not found.' };
    if (!canManageUser(actor.roles, targetRoles)) {
      return {
        success: false,
        error: 'You cannot delete users at or above your own admin tier.',
      };
    }

    const [
      activeLoanCount,
      activeProcessorCount,
      uploadedTaskAttachmentCount,
      uploadedClientDocumentCount,
    ] = await Promise.all([
      prisma.loan.count({
        where: {
          loanOfficerId: userId,
          stage: { not: 'INTAKE' },
        },
      }),
      prisma.loan.count({
        where: {
          processorId: userId,
          stage: { not: 'INTAKE' },
        },
      }),
      prisma.taskAttachment.count({
        where: { uploadedById: userId },
      }),
      prisma.clientDocument.count({
        where: { uploadedById: userId },
      }),
    ]);

    if (activeLoanCount > 0 || activeProcessorCount > 0) {
      return {
        success: false,
        error:
          'User has active loans (in progress). Reassign loans or deactivate the account instead.',
      };
    }
    if (uploadedTaskAttachmentCount > 0 || uploadedClientDocumentCount > 0) {
      return {
        success: false,
        error:
          'User has uploaded documents/attachments in the system. Deactivate this account instead of deleting it.',
      };
    }

    // Delete leads (INTAKE loans) associated with this user before deleting the user.
    await prisma.loan.deleteMany({
      where: {
        loanOfficerId: userId,
        stage: 'INTAKE',
      },
    });

    await prisma.$transaction([
      prisma.task.updateMany({
        where: { assignedUserId: userId },
        data: { assignedUserId: null },
      }),
      prisma.loan.updateMany({
        where: { processorId: userId },
        data: { processorId: null },
      }),
      prisma.loan.updateMany({
        where: { pipelineStage: { userId } },
        data: { pipelineStageId: null },
      }),
      prisma.pipelineStage.deleteMany({ where: { userId } }),
      prisma.pipelineNote.deleteMany({ where: { userId } }),
      prisma.externalUser.deleteMany({ where: { userId } }),
      prisma.leadMailboxLead.deleteMany({ where: { userId } }),
      prisma.inviteToken.deleteMany({ where: { createdById: userId } }),
      prisma.passwordResetToken.deleteMany({ where: { userId } }),
      prisma.auditLog.deleteMany({ where: { userId } }),
      prisma.user.delete({ where: { id: userId } }),
    ]);

    revalidatePath('/admin/users');
    return { success: true };
  } catch (error) {
    console.error('Failed to delete user:', error);
    const message =
      error instanceof Error && error.message
        ? error.message
        : 'Failed to delete user.';
    return { success: false, error: message };
  }
}

export async function resetUserPassword(userId: string, password: string) {
  const actor = await getUserManagementActor();
  if (!actor) return { success: false, error: 'Not authorized.' };

  const trimmedPassword = password.trim();
  if (!trimmedPassword) {
    return { success: false, error: 'Password cannot be empty.' };
  }

  const targetRoles = await loadTargetUserRoles(userId);
  if (!targetRoles) return { success: false, error: 'User not found.' };
  if (!canManageUser(actor.roles, targetRoles)) {
    return {
      success: false,
      error: 'You cannot reset passwords for users at or above your own admin tier.',
    };
  }

  const passwordHash = await hash(trimmedPassword, 10);
  await prisma.user.update({
    where: { id: userId },
    data: { passwordHash },
  });

  revalidatePath('/admin/users');
  return { success: true };
}
