import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { prisma } from './prisma';

export const pilotHookEvents = ['LOAN_STAGE_CHANGED', 'LOAN_TRACKERS_UPDATED'] as const;
export type PilotHookEvent = typeof pilotHookEvents[number];
const endpoint = 'https://bisuportal.com/api/webhooks/arive-pilot';
const maxBody = 16_384;

export function hookSecret() {
  const secret = process.env.NEXTAUTH_SECRET;
  return process.env.VERCEL_ENV === 'production' && secret && secret.length >= 32 ? secret : null;
}

// The documented subscription API accepts a URL and event, without a documented
// delivery signature. This event-specific capability authenticates the destination,
// not the content. Never trust a body for a status, time, branch or borrower.
export function pilotHookUrl(event: PilotHookEvent, revision: Date, secret: string) {
  const rev = String(+revision);
  const proof = createHmac('sha256', secret).update(JSON.stringify(['arive-pilot-callback-v1', endpoint, event, rev])).digest('hex');
  return endpoint + '?' + new URLSearchParams({ event, rev, proof }).toString();
}

function validateCallback(url: URL, secret: string) {
  const params = url.searchParams;
  const event = pilotHookEvents.find(e => e === params.get('event'));
  const rev = params.get('rev') ?? '';
  const proof = params.get('proof') ?? '';
  if (!event || !/^\d{13}$/.test(rev) || !/^[0-9a-f]{64}$/.test(proof) || params.size !== 3) return null;
  const revision = new Date(Number(rev));
  const expected = new URL(pilotHookUrl(event, revision, secret)).searchParams.get('proof')!;
  return timingSafeEqual(Buffer.from(proof), Buffer.from(expected)) ? { event, revision } : null;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parsePilotSignal(data: unknown, event: PilotHookEvent) {
  if (!object(data)) return null;
  const numbers = new Set<string>(), guids = new Set<string>();
  for (const part of [data, data.data, data.Data, data.loan, data.Loan, data.payload, data.Payload]) {
    if (!object(part)) continue;
    for (const [key, value] of Object.entries(part)) {
      const name = key.toLowerCase().replaceAll('_', '');
      if (name === 'event' || name === 'eventtype') {
        if (value !== event) return null;
        continue;
      }
      const guid = ['sysguid', 'loanguid', 'ariveloanguid'].includes(name);
      if (!guid && !['loanid', 'ariveloanid', 'loannumber', 'ariveloannumber'].includes(name)) continue;
      if (typeof value !== 'string' && !Number.isSafeInteger(value)) return null;
      const id = String(value);
      if (!guid && /^[1-9]\d{0,14}$/.test(id)) numbers.add(id);
      else if ((guid || name === 'loanid') && /^[a-zA-Z0-9-]{1,100}$/.test(id)) guids.add(id);
      else return null;
    }
  }
  if (!(numbers.size || guids.size) || numbers.size > 1 || guids.size > 1) return null;
  return { number: [...numbers][0] ?? null, guid: [...guids][0] ?? null };
}

async function readPayload(request: Request) {
  if (!request.body || Number(request.headers.get('content-length')) > maxBody) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0, text = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return JSON.parse(text + decoder.decode()) as unknown;
      size += chunk.value.byteLength;
      if (size > maxBody) { await reader.cancel(); return null; }
      text += decoder.decode(chunk.value, { stream: true });
    }
  } catch { return null; } finally { reader.releaseLock(); }
}

export async function receivePilotWebhook(request: Request, db = prisma) {
  const secret = hookSecret();
  const signed = secret && validateCallback(new URL(request.url), secret);
  if (!signed) return new Response(null, { status: 404 });
  const { event, revision } = signed;
  const signal = parsePilotSignal(await readPayload(request), event);
  if (!signal) return new Response(null, { status: 400 });
  // Never perform a provider read here. Keep one pending hint even if a current
  // read is in flight. Replays cannot accumulate work or override backoff.
  try {
    await db.$executeRaw`
      WITH allowed AS MATERIALIZED (
        SELECT a."updatedAt" AS revision
        FROM "PilotAriveControl" c JOIN "AriveIntegrationConfig" a ON a.id=c.id
        WHERE c.id='company' AND c.enabled AND c."webhookEnabled" AND a."updatedAt"=${revision}
          AND c."webhookState"->>'connection'=${revision.toISOString()}
          AND c."webhookState"->'events'->${event}::text->>'state' IN ('SENDING','ACCEPTED','CONFIRMED','UNCONFIRMED')
        FOR SHARE OF a,c
      ), candidates AS (
        SELECT p."pipelineId" FROM "PilotAriveProjection" p
        JOIN "ProcessingPipelineLoan" l ON l.id=p."pipelineId"
        JOIN allowed ON allowed.revision=p."connectionRevision"
        WHERE p."enrollmentStatus"='VERIFIED' AND p."ariveGuid" IS NOT NULL AND p."collectedAt" IS NOT NULL
          AND (${signal.number}::text IS NULL OR p."ariveLoanId"=${signal.number})
          AND (${signal.guid}::text IS NULL OR p."ariveGuid"=${signal.guid})
          AND l."archivedAt" IS NULL AND (l.sheet<>'FUNDING' OR l."fundedAt">=CURRENT_TIMESTAMP - INTERVAL '90 days')
        LIMIT 2
      )
      UPDATE "PilotAriveProjection" p SET "lastWebhookAt"=CURRENT_TIMESTAMP,
        "hintRequestedAt"=COALESCE(p."hintRequestedAt",CURRENT_TIMESTAMP),
        "nextAttemptAt"=LEAST(p."nextAttemptAt",CURRENT_TIMESTAMP)
      WHERE p."pipelineId"=(SELECT min("pipelineId") FROM candidates HAVING count(*)=1)
        AND p."connectionRevision"=${revision} AND p."enrollmentStatus"='VERIFIED' AND p."failureCount"=0
        AND (${signal.number}::text IS NULL OR p."ariveLoanId"=${signal.number})
        AND (${signal.guid}::text IS NULL OR p."ariveGuid"=${signal.guid})
        AND (p."lastWebhookAt" IS NULL OR p."lastWebhookAt"<=CURRENT_TIMESTAMP - INTERVAL '5 seconds')
    `;
  } catch { return new Response(null, { status: 503 }); }
  // Identical acknowledgment for unknown, paused, replayed and queued signals.
  return new Response(null, { status: 200 });
}
