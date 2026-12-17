import 'server-only';
import { pilotQuery } from './arivePilotDatabase';
import { prisma } from './prisma';

// Use the existing private Pilot connection. Never run this on a user's read,
// on an Arive request's critical path, or inside an admission transaction.
export async function compactPilotRequestLogs() {
  const compact = pilotQuery<{ moved: number }>(prisma);
  // One full batch can occur after a missed cron tick. A second, independent
  // transaction catches up without an unbounded loop competing with reads.
  for (let i = 0; i < 2; i++) {
    const [row] = await compact`SELECT moved FROM bisu_pilot_private.compact_requests()`;
    if (row?.moved !== 4000) break;
  }
}
