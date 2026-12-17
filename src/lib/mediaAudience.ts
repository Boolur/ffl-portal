import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { staffRoles } from './mediaStaff';
import { eligibleMediaStaff, mediaMailboxes, mediaMailboxFields } from './mediaMailboxes';
import type { MediaAudience } from './media';
import {
  branchCodes, hasMediaAudience, previewMediaAudience, validMediaAudience, type AudiencePerson,
} from './mediaAudienceRules';

type AudienceDB = Pick<Prisma.TransactionClient, 'user' | 'mediaBranchMember'>;
const teamSelection = {
  where: { team: { active: true } },
  select: { team: { select: { id: true, name: true } } },
} as const;

// Only previews require an external lookup. Keep it outside save transactions.
export async function loadMediaAudience(db: AudienceDB = prisma, preview = false): Promise<AudiencePerson[]> {
  const [users, branches] = await Promise.all([
    db.user.findMany({
      where: { active: true },
      select: {
        ...mediaMailboxFields,
        leadTeams: teamSelection, managedLeadTeams: teamSelection,
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    }),
    db.mediaBranchMember.findMany({ select: { userId: true, branch: true } }),
  ]);
  const assigned = new Map(branches.filter(b => branchCodes.includes(b.branch)).map(b => [b.userId, b.branch]));
  const mailboxes = preview ? await mediaMailboxes(users) : null;
  return eligibleMediaStaff(users).map(user => {
    const memberships = [...user.leadTeams, ...user.managedLeadTeams];
    const teams = new Map(memberships.map(({ team }) => [team.id, { id: team.id, name: team.name }]));
    return {
      id: user.id, name: user.name.trim(), roles: staffRoles(user),
      teams: [...teams.values()], branch: assigned.get(user.id) ?? null, canEmail: !!mailboxes?.has(user.id),
    };
  });
}

export class MediaAudienceError extends Error {}

export async function resolveMediaAudience(value: MediaAudience, db: AudienceDB = prisma): Promise<string[]> {
  if (!validMediaAudience(value)) throw new MediaAudienceError('Check the audience selection.');
  if (!hasMediaAudience(value)) return [];
  const { recipients, stale } = previewMediaAudience(value, await loadMediaAudience(db));
  if (stale || !recipients.length) throw new MediaAudienceError('The audience changed. Review the recipients again.');
  return recipients.map(person => person.id).sort();
}
