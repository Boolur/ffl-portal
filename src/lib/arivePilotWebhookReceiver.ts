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

const containers = new Set(['data', 'loan', 'body', 'payload', 'eventdata', 'details', 'notification', 'resource', 'message', 'entity', 'loaninfo', 'loandetails']);
const idKeys = new Set(['loanid', 'ariveloanid', 'loannumber', 'ariveloannumber']);
const guidKeys = new Set(['sysguid', 'loanguid', 'ariveloanguid', 'loansysguid']);
const contextKeys = new Set(['id', 'number', 'guid', 'type', 'event', 'eventname', 'eventtype', 'resourceid', 'entityid', 'objectid']);
// Only standard UUID spellings are interchangeable. Opaque vendor identifiers
// remain exact, and the collection worker still verifies its original identity.
function canonicalUuid(id: string) {
  if (!/^(?:[a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.test(id)) return null;
  const digits = id.replaceAll('-', '').toLowerCase();
  return [digits.slice(0,8),digits.slice(8,12),digits.slice(12,16),digits.slice(16,20),digits.slice(20)].join('-');
}

// The subscription docs don't define an envelope. Traverse only known wrappers;
// in particular, a generic delivery "id" outside a loan object isn't a loan ID.
function inspectSignal(data: unknown, event: PilotHookEvent) {
  const numbers = new Set<string>(), guids = new Set<string>(), fields = new Set<string>();
  const shape = { object: false, nested: false, array: false, encoded: false, unknown: false,
    numeric: false, guid: false, fields: [] as string[] };
  let invalid = false, mismatch = false;
  function visit(value: unknown, depth: number, container: string) {
    if (depth > 5) { invalid = true; return; }
    if (typeof value === 'string' && /^[\[{]/.test(value.trim())) {
      shape.encoded = true;
      try { value = JSON.parse(value); } catch { invalid = true; return; }
    }
    if (Array.isArray(value)) {
      shape.array = true;
      if (value.length === 1) visit(value[0], depth + 1, container);
      else invalid = true;
      return;
    }
    if (!object(value)) return;
    shape.object = true;
    if (depth) shape.nested = true;
    for (const [key, raw] of Object.entries(value)) {
      const name = key.toLowerCase().replace(/[_-]/g, '');
      if (containers.has(name) || idKeys.has(name) || guidKeys.has(name) || contextKeys.has(name)) fields.add(name);
      else { shape.unknown = true; continue; }
      if (containers.has(name) || (name === 'event' && object(raw))) {
        visit(raw, depth + 1, name);
        continue;
      }
      if (['event', 'eventtype', 'eventname'].includes(name) || (container === 'event' && name === 'type')) {
        if (typeof raw !== 'string' || raw.trim().toUpperCase() !== event) mismatch = true;
        continue;
      }
      const loan = ['loan', 'loaninfo', 'loandetails'].includes(container);
      const guid = guidKeys.has(name) || (loan && name === 'guid');
      if (!guid && !idKeys.has(name) && !(loan && (name === 'id' || name === 'number'))) continue;
      if (typeof raw !== 'string' && !Number.isSafeInteger(raw)) { invalid = true; continue; }
      const id = String(raw).trim();
      // The tracker webhook can put the numeric display ID in sysGUID.
      // Treat it solely as a queue hint. A conflicting loan number is
      // ambiguous, and the worker still pins the stored UUID on the GET.
      if ((!guid || name === 'sysguid') && /^[1-9]\d{0,14}$/.test(id)) numbers.add(id);
      else if ((guid || name.endsWith('id')) && /^[a-zA-Z0-9-]{1,100}$/.test(id) && (guid || /[a-zA-Z-]/.test(id)))
        guids.add(canonicalUuid(id) ?? id);
      else invalid = true;
    }
  }
  visit(data, 0, '');
  shape.numeric = numbers.size > 0;
  shape.guid = guids.size > 0;
  shape.fields = [...fields].sort();
  const issue = mismatch ? 'WRONG_EVENT' : !shape.object ? 'INVALID_PAYLOAD' : invalid ? 'INVALID_REFERENCE'
    : numbers.size > 1 || guids.size > 1 ? 'AMBIGUOUS_REFERENCE' : !(numbers.size || guids.size) ? 'MISSING_REFERENCE' : null;
  return { shape, issue, signal: issue ? null : { number: [...numbers][0] ?? null, guid: [...guids][0] ?? null } };
}

export function parsePilotSignal(data: unknown, event: PilotHookEvent) {
  return inspectSignal(data, event).signal;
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
  const { signal, shape, issue } = inspectSignal(await readPayload(request), event);
  const number = signal?.number ?? null, guid = signal?.guid ?? null;
  const uuid = guid && canonicalUuid(guid);
  const format = !guid ? (number ? 'DISPLAY_ID' : 'NONE') : uuid ? 'UUID' : /^[0-9]+$/.test(guid) ? 'NUMERIC' : 'OPAQUE';
  // Never perform a provider read here. Keep one pending hint even if a current
  // read is in flight. Replays cannot accumulate work or override backoff.
  try {
    await db.$executeRaw`
      WITH allowed AS MATERIALIZED (
        SELECT a."updatedAt" AS revision, c.id, ${event}::text AS topic,
          COALESCE(c."webhookDelivery"->(${event}::text),'{}'::jsonb) AS counters
        FROM "PilotAriveControl" c JOIN "AriveIntegrationConfig" a ON a.id=c.id
        WHERE c.id='company' AND c.enabled AND c."webhookEnabled" AND a."updatedAt"=${revision}
          AND c."webhookState"->>'connection'=${revision.toISOString()}
          AND c."webhookState"->'events'->${event}::text->>'state' IN ('SENDING','ACCEPTED','CONFIRMED','UNCONFIRMED')
        FOR NO KEY UPDATE OF c FOR SHARE OF a
      ), candidates AS (
        SELECT p."pipelineId", p."failureCount", p."ariveLoanId", p."ariveGuid" FROM "PilotAriveProjection" p
        JOIN "ProcessingPipelineLoan" l ON l.id=p."pipelineId"
        JOIN allowed ON allowed.revision=p."connectionRevision"
        WHERE ${Boolean(signal)}::boolean AND p."enrollmentStatus"='VERIFIED' AND p."ariveGuid" IS NOT NULL AND p."collectedAt" IS NOT NULL
          AND (${number}::text IS NULL OR p."ariveLoanId"=${number})
          AND (${guid}::text IS NULL OR p."ariveGuid"=${guid} OR
            (${uuid}::text IS NOT NULL AND lower(p."ariveGuid") IN (${uuid}, ${uuid?.replaceAll('-', '') ?? null})))
          AND l."archivedAt" IS NULL AND (l.sheet<>'FUNDING' OR l."fundedAt">=CURRENT_TIMESTAMP - INTERVAL '90 days')
        LIMIT 2
      ), queued AS (
        UPDATE "PilotAriveProjection" p SET "lastWebhookAt"=CURRENT_TIMESTAMP,
          "hintRequestedAt"=COALESCE(p."hintRequestedAt",CURRENT_TIMESTAMP),
          "nextAttemptAt"=LEAST(p."nextAttemptAt",CURRENT_TIMESTAMP)
        WHERE p."pipelineId"=(SELECT min("pipelineId") FROM candidates HAVING count(*)=1)
          AND p."connectionRevision"=${revision} AND p."enrollmentStatus"='VERIFIED' AND p."failureCount"=0
          AND (p."ariveLoanId",p."ariveGuid") IN (SELECT "ariveLoanId","ariveGuid" FROM candidates)
          AND (p."lastWebhookAt" IS NULL OR p."lastWebhookAt"<=CURRENT_TIMESTAMP - INTERVAL '5 seconds')
        RETURNING 1
      ), delivery AS (
        SELECT id, topic, counters, COALESCE(${issue}::text, CASE
          WHEN EXISTS (SELECT 1 FROM queued) THEN 'QUEUED'
          WHEN NOT EXISTS (SELECT 1 FROM candidates) THEN 'NO_MATCH'
          WHEN (SELECT count(*) FROM candidates)>1 THEN 'MULTIPLE_MATCHES'
          WHEN EXISTS (SELECT 1 FROM candidates WHERE "failureCount">0) THEN 'BACKOFF'
          ELSE 'COALESCED' END) AS outcome
        FROM allowed
      )
      UPDATE "PilotAriveControl" c SET "webhookDelivery"=jsonb_set(
        c."webhookDelivery", ARRAY[d.topic], d.counters || jsonb_build_object(
          d.outcome, COALESCE((d.counters->>d.outcome)::bigint,0)+1,
          'lastAt', CURRENT_TIMESTAMP, 'lastOutcome', d.outcome, 'lastShape', ${JSON.stringify({...shape, format})}::jsonb
        ), true)
      FROM delivery d WHERE c.id=d.id
    `;
  } catch { return new Response(null, { status: 503 }); }
  // Identical acknowledgment for unknown, paused, replayed and queued signals.
  return new Response(null, { status: signal ? 200 : 400 });
}
