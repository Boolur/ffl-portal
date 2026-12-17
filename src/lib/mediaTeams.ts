import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { isTeamsJoinLink } from './media';
import { prisma } from './prisma';

// The email app's client credentials do not confer Teams access. The organizer
// signs in separately and can revoke the delegated grant in Microsoft 365.
export const organizer = 'noreply@bisuhomeloans.com';
export const portalOrigin = 'https://bisuportal.com';
const callback = portalOrigin + '/api/media/teams/callback';
const scopes = 'offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/OnlineMeetings.ReadWrite';
const graphMe = 'https://graph.microsoft.com/v1.0/me';
const reconnect = 'Connect the BISU no-reply account to Microsoft Teams before publishing.';
const unavailable = 'Microsoft could not create the Teams link. Try again or use an existing Teams link.';
export class MediaTeamsError extends Error {}

function settings() {
  const { MS_CLIENT_ID: clientId, MS_TENANT_ID: tenant, MS_CLIENT_SECRET: secret, NEXTAUTH_SECRET: key } = process.env;
  if (process.env.VERCEL_ENV !== 'production' || !key || !clientId || !secret || !tenant ||
      !/^[a-z0-9.-]+$/i.test(tenant) || /^(common|organizations|consumers)$/i.test(tenant)) return null;
  return {
    id: [tenant, clientId, organizer].join('/'),
    authority: 'https://login.microsoftonline.com/' + tenant + '/oauth2/v2.0/',
    key, clientId, secret,
  };
}
type Config = NonNullable<ReturnType<typeof settings>>;

function configuration() {
  const config = settings();
  if (!config) throw new MediaTeamsError('Teams is unavailable. Save a draft or use an existing link.');
  return config;
}

// Independent keys for browser state and the server-only grant. Bind both to
// this tenant, client and organizer. Never expose an access token to the browser.
type Purpose = 'login' | 'grant';
function encryptionKey(config: Config, purpose: Purpose) {
  return Buffer.from(hkdfSync('sha256', config.key, config.id, 'bisu-media-teams-v1/' + purpose, 32));
}
function seal(config: Config, purpose: Purpose, value: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(config, purpose), nonce);
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64url');
}
function open(config: Config, purpose: Purpose, value: string) {
  const bytes = Buffer.from(value, 'base64url');
  const cipher = createDecipheriv('aes-256-gcm', encryptionKey(config, purpose), bytes.subarray(0, 12));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
}

async function readGrant(config: Config) {
  const row = await prisma.mediaTeamsConnection.findUnique({
    where: { id: config.id }, select: { encryptedGrant: true },
  });
  if (!row) return null;
  try {
    return { encryptedGrant: row.encryptedGrant, refreshToken: open(config, 'grant', row.encryptedGrant) };
  } catch {
    return null; // A rotated encryption key requires a new sign-in.
  }
}

export async function teamsStatus() {
  const config = settings();
  return { configured: !!config, connected: !!config && !!await readGrant(config), organizer };
}

export const signInSeconds = 600;
export function beginTeamsSignIn(viewerId: string) {
  const config = configuration();
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const url = new URL(config.authority + 'authorize');
  url.search = new URLSearchParams({
    client_id: config.clientId, redirect_uri: callback, response_type: 'code',
    response_mode: 'query', scope: scopes, login_hint: organizer, state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();
  const cookie = seal(config, 'login', JSON.stringify({
    viewerId, state, verifier, expires: Date.now() + signInSeconds * 1000,
  }));
  return { url, cookie };
}

async function exchange(config: Config, params: Record<string, string>) {
  const response = await fetch(config.authority + 'token', {
    method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({
      client_id: config.clientId, client_secret: config.secret, scope: scopes, ...params,
    }),
  });
  const result = await response.json();
  if (!response.ok) {
    if (result?.error === 'invalid_grant' || result?.error === 'interaction_required') return null;
    throw new MediaTeamsError(unavailable);
  }
  if (typeof result?.access_token !== 'string' || !result.access_token) throw new MediaTeamsError(unavailable);
  return {
    accessToken: result.access_token as string,
    refreshToken: typeof result.refresh_token === 'string' ? result.refresh_token as string : undefined,
  };
}

function microsoft(path: string, token: string, init: RequestInit = {}) {
  return fetch(graphMe + path, {
    ...init, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12_000),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
  });
}

export async function finishTeamsSignIn(viewerId: string, cookie: string, params: URLSearchParams) {
  const config = configuration();
  const login = JSON.parse(open(config, 'login', cookie));
  if (login.viewerId !== viewerId || login.expires <= Date.now() || params.getAll('state').length !== 1 ||
      login.state !== params.get('state')) return 'expired';
  const code = params.get('code');
  if (params.has('error') || !code || params.getAll('code').length !== 1) return 'denied';
  const tokens = await exchange(config, {
    grant_type: 'authorization_code', code, redirect_uri: callback, code_verifier: login.verifier,
  });
  if (!tokens?.refreshToken) return 'denied';
  const profile = await microsoft('?$select=userPrincipalName', tokens.accessToken);
  if (!profile.ok) return 'denied';
  const user = await profile.json();
  // Never bind an editor's cached Microsoft login as the company organizer.
  if (user?.userPrincipalName?.toLowerCase() !== organizer) return 'account';
  const data = { encryptedGrant: seal(config, 'grant', tokens.refreshToken), connectedById: viewerId };
  await prisma.mediaTeamsConnection.upsert({ where: { id: config.id }, create: { id: config.id, ...data }, update: data });
  return 'connected';
}

async function organizerToken() {
  const config = configuration();
  const grant = await readGrant(config);
  if (!grant) throw new MediaTeamsError(reconnect);
  const tokens = await exchange(config, { grant_type: 'refresh_token', refresh_token: grant.refreshToken });
  // A concurrent reconnect or refresh must never be overwritten by an older request.
  const where = { id: config.id, encryptedGrant: grant.encryptedGrant };
  if (!tokens) {
    await prisma.mediaTeamsConnection.deleteMany({ where });
    throw new MediaTeamsError(reconnect);
  }
  if (tokens.refreshToken && tokens.refreshToken !== grant.refreshToken) {
    await prisma.mediaTeamsConnection.updateMany({
      where, data: { encryptedGrant: seal(config, 'grant', tokens.refreshToken) },
    });
  }
  return tokens.accessToken;
}

type Meeting = { subject: string; externalId: string; startDateTime: string; endDateTime: string };
export async function createTeamsLink(meeting: Meeting) {
  // Standalone rooms have no attendees. The portal's invitation outbox owns
  // all send, update and cancellation messages, including on a retried publish.
  try {
    const token = await organizerToken();
    const result = await microsoft('/onlineMeetings/createOrGet', token, {
      method: 'POST', body: JSON.stringify(meeting),
    });
    if (!result.ok) throw new MediaTeamsError(unavailable);
    const room = await result.json();
    if (typeof room?.joinWebUrl !== 'string' || !isTeamsJoinLink(room.joinWebUrl)) throw new MediaTeamsError(unavailable);
    return room.joinWebUrl as string;
  } catch (error) {
    if (error instanceof MediaTeamsError) throw error;
    throw new MediaTeamsError(unavailable);
  }
}
