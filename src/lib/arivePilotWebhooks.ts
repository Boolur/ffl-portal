import 'server-only';
import { prisma } from './prisma';
import { sharedAriveSessionIfEnabled } from './ariveTransportPrisma';
import { hookSecret, pilotHookEvents, pilotHookUrl, type PilotHookEvent } from './arivePilotWebhookReceiver';

type Hook = { event: string; url: string; status?: string };
type Outcome = { state: string; http?: number };
type Snapshot = { status: string; connection: string; events: Partial<Record<PilotHookEvent, Outcome>>; http?: number };
type Claim = { checked: Date; generation: number; connection: Date; prior: Partial<Snapshot> };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ARIVE documents no response schema for GET /hooks. Accept only a complete list
// with an unambiguous event and destination for each subscription. Never store it.
export function decodeSubscriptions(input: unknown): Hook[] | null {
  let rows = input;
  const counts: unknown[] = [];
  for (let i = 0; i < 2 && record(rows); i++) {
    const normalized = Object.fromEntries(Object.entries(rows).map(([k, v]) => [k.toLowerCase(), v]));
    if (normalized.next || normalized.nextpage || normalized.hasmore || normalized.nexttoken || normalized.pagination
      || normalized.error || normalized.success === false || normalized.totalpages && normalized.totalpages !== 1) return null;
    for (const k of ['count', 'total', 'totalcount']) if (k in normalized) counts.push(normalized[k]);
    const sources = ['data', 'rows', 'hooks', 'subscriptions', 'items', 'results'].filter(k => k in normalized);
    if (sources.length !== 1) return null;
    rows = normalized[sources[0]];
  }
  if (!Array.isArray(rows) || counts.some(count => count !== rows.length)) return null;
  const result: Hook[] = [];
  for (const row of rows) {
    if (!record(row)) return null;
    const fields = Object.fromEntries(Object.entries(row).map(([k, v]) => [k.toLowerCase(), v]));
    const event = fields.event ?? fields.eventtype;
    const url = fields.webhookurl ?? fields.url;
    if (typeof event !== 'string' || !/^[A-Z][A-Z_]+$/.test(event) || typeof url !== 'string' || !url.trim()) return null;
    const status = fields.status ?? fields.active ?? fields.enabled;
    result.push({ event, url, status: status === undefined ? undefined : String(status).toUpperCase() });
  }
  return result;
}

class HookStatus extends Error {
  constructor(readonly http: number) { super('Unexpected hook response'); }
}

async function parseHookResponse(response: Response, operation?: string) {
  if (operation === 'authentication' && response.ok) return response.json();
  if (response.status === 200) return response.json();
  await response.body?.cancel().catch(() => {});
  if (response.status !== 201) throw new HookStatus(response.status);
  return { created: true };
}

function inspect(hooks: Hook[], event: PilotHookEvent, destination: string): Outcome | undefined {
  const existing = hooks.filter(hook => hook.event === event);
  if (!existing.length) return;
  if (existing.length > 1 || existing[0].url !== destination) return { state: 'CONFLICT' };
  const status = existing[0].status;
  return { state: !status || ['ACTIVE', 'ENABLED', 'TRUE', 'SUBSCRIBED'].includes(status) ? 'CONFIRMED' : 'CHECK_STATUS' };
}

// The claim is durable, but never holds a connection open across an ARIVE call.
// A crash after SENDING is deliberately resolved with GETs only, including after
// credential rotation. A new attempt then requires an explicit operator reset.
export async function coordinatePilotWebhooks(db = prisma) {
  const secret = hookSecret();
  if (!secret) return;
  const [claim] = await db.$queryRaw<Claim[]>`
    UPDATE "PilotAriveControl" c SET "webhookCheckedAt"=CURRENT_TIMESTAMP
    FROM "AriveIntegrationConfig" a
    WHERE c.id='company' AND a.id=c.id AND c.enabled AND c."webhookEnabled"
      AND (c."webhookCheckedAt" IS NULL OR c."webhookCheckedAt" < CURRENT_TIMESTAMP -
        CASE WHEN c."webhookState"->>'status'='READY' THEN INTERVAL '6 hours' ELSE INTERVAL '3 minutes' END)
    RETURNING c.generation, c."webhookCheckedAt" AS checked, a."updatedAt" AS connection, c."webhookState" AS prior
  `;
  if (!claim) return;
  const connection = claim.connection.toISOString();
  const state: Snapshot = { connection, status: 'CHECKING', events: { ...claim.prior.events } };
  const current = async () => {
    const [row] = await db.$queryRaw<{ok: boolean}[]>`
      SELECT true AS ok FROM "PilotAriveControl" c JOIN "AriveIntegrationConfig" a ON a.id=c.id
      WHERE c.id='company' AND c.enabled AND c."webhookEnabled" AND c.generation=${claim.generation}
        AND c."webhookCheckedAt"=${claim.checked} AND a."updatedAt"=${claim.connection}
    `;
    if (!row?.ok) throw new Error('Pilot subscription claim changed');
  };
  const save = () => db.$executeRaw`
    UPDATE "PilotAriveControl" c SET "webhookState"=${JSON.stringify(state)}::jsonb
    FROM "AriveIntegrationConfig" a
    WHERE c.id='company' AND c.enabled AND c."webhookEnabled" AND c.generation=${claim.generation}
      AND c."webhookCheckedAt"=${claim.checked} AND a.id=c.id AND a."updatedAt"=${claim.connection}
  `;
  if (claim.prior.connection && claim.prior.connection !== connection) {
    state.connection = claim.prior.connection;
    state.status = 'CONNECTION_CHANGED';
    await save();
    return;
  }
  try {
    const session = await sharedAriveSessionIfEnabled(parseHookResponse, { required: true, beforeSend: current });
    if (!session) return;
    const getList = async () => decodeSubscriptions(await session('/hooks'));
    let list = await getList();
    if (!list) { state.status = 'UNRECOGNIZED_LIST'; await save(); return; }
    let created = false;
    for (const event of pilotHookEvents) {
      const url = pilotHookUrl(event, claim.connection, secret);
      const match = inspect(list, event, url);
      if (match) { state.events[event] = match; continue; }
      if (state.events[event]) {
        if (['CONFIRMED', 'SENDING'].includes(state.events[event]!.state)) state.events[event] = { state: 'UNCONFIRMED' };
        continue;
      }
      state.events[event] = { state: 'SENDING' };
      if (await save() !== 1) return;
      try {
        const result = await session('/hooks/subscribe', { WebhookUrl: url, Event: event });
        state.events[event] = { state: result?.created === true ? 'ACCEPTED' : 'UNCONFIRMED' };
        created = true;
      } catch (error) {
        state.events[event] = error instanceof HookStatus ? { state: 'FAILED', http: error.http } : { state: 'UNCONFIRMED' };
        throw error;
      }
      if (await save() !== 1) return;
    }
    if (created) {
      list = await getList();
      if (!list) { state.status = 'UNRECOGNIZED_LIST'; await save(); return; }
      for (const event of pilotHookEvents) {
        const match = inspect(list, event, pilotHookUrl(event, claim.connection, secret));
        if (match) state.events[event] = match;
        else if (state.events[event]?.state === 'CONFIRMED') state.events[event] = { state: 'UNCONFIRMED' };
      }
    }
    state.status = pilotHookEvents.every(event => state.events[event]?.state === 'CONFIRMED') ? 'READY' : 'REVIEW';
  } catch (error) {
    state.status = 'CHECK_FAILED';
    if (error instanceof HookStatus) state.http = error.http;
  }
  await save();
}
