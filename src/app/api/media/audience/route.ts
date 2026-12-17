import { NextRequest, NextResponse } from 'next/server';
import { authorizeMedia } from '@/lib/mediaAuth';
import { prisma } from '@/lib/prisma';
import { loadMediaAudience } from '../../../../lib/mediaAudience';
import { branchCodes, type BranchChange } from '../../../../lib/mediaAudienceRules';

const headers = { 'Cache-Control': 'private, no-store' };
const fail = (status: number, error: string) => NextResponse.json({ error }, { status, headers });
const unavailable = () => fail(503, 'The staff directory is unavailable. Please try again.');

async function requireEditor(req: NextRequest) {
  const viewer = await authorizeMedia(req);
  if (viewer instanceof NextResponse) return viewer;
  if (!viewer.editor) return fail(403, 'Only Media can manage event audiences.');
}

export async function GET(req: NextRequest) {
  try {
    const denied = await requireEditor(req);
    if (denied) return denied;
    return NextResponse.json({ people: await loadMediaAudience(prisma, true) }, { headers });
  } catch {
    return unavailable();
  }
}

const validBranch = (value: unknown) => value === null || (typeof value === 'string' && branchCodes.includes(value));
function validChanges(value: unknown): value is BranchChange[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 500 &&
    value.every(row => row && typeof row.userId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(row.userId) &&
      validBranch(row.from) && validBranch(row.to) && row.from !== row.to) &&
    new Set(value.map(change => change.userId)).size === value.length;
}

class BranchConflict extends Error {}

export async function POST(req: NextRequest) {
  try {
    const denied = await requireEditor(req);
    if (denied) return denied;
    if (req.headers.get('origin') !== req.nextUrl.origin) return fail(403, 'Invalid request origin.');
    if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return fail(415, 'Expected JSON.');
    }
    if (Number(req.headers.get('content-length')) > 100_000) return fail(413, 'Choose fewer staff members.');
    const changes: unknown = (await req.json().catch(() => null))?.changes;
    if (!validChanges(changes)) return fail(400, 'Check your branch changes.');
    await prisma.$transaction(async tx => {
      const people = await loadMediaAudience(tx);
      const current = new Map(people.map(person => [person.id, person.branch]));
      if (changes.some(change => current.get(change.userId) !== change.from)) throw new BranchConflict();

      // Match the old branch during deletion and require an unused user ID
      // during creation. A concurrent move rolls back the entire edit.
      const old = changes.flatMap(({ userId, from }) => from ? [{ userId, branch: from }] : []);
      const next = changes.flatMap(({ userId, to }) => to ? [{ userId, branch: to }] : []);
      if (old.length) {
        const deleted = await tx.mediaBranchMember.deleteMany({ where: { OR: old } });
        if (deleted.count !== old.length) throw new BranchConflict();
      }
      if (next.length) {
        const inserted = await tx.mediaBranchMember.createMany({ data: next, skipDuplicates: true });
        if (inserted.count !== next.length) throw new BranchConflict();
      }
    });
    return NextResponse.json({ saved: changes.length }, { headers });
  } catch (error) {
    if (error instanceof BranchConflict) return fail(409, 'Staff or branches changed. Refresh and review your changes.');
    return unavailable();
  }
}
