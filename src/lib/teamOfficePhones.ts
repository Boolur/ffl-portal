import 'server-only';
import { getSupabaseAdmin } from './supabaseAdmin';

const bucket = 'bisu-team-portraits';
const object = 'office-phones-v1.json';
const workEmail = /^[a-z0-9._+-]{1,64}@bisuhomeloans\.com$/;
const normalize = (email: string) => email.trim().toLowerCase();

async function privateFolder() {
  const storage = getSupabaseAdmin().storage;
  const result = await storage.getBucket(bucket);
  if (result.error || result.data?.public !== false) throw Error('Private storage required');
  return storage.from(bucket);
}

function parseRows(input: unknown) {
  if (!Array.isArray(input) || !input.length || input.length > 500) return;
  const rows = new Map<string, string>();
  const phones = new Set<string>();
  for (const row of input) {
    if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string' || typeof row[1] !== 'string') return;
    const email = normalize(row[0]);
    const phone = row[1];
    if (!workEmail.test(email) || !/^[2-9]\d{2}[2-9]\d{6}$/.test(phone) || rows.has(email) || phones.has(phone)) return;
    rows.set(email, phone);
    phones.add(phone);
  }
  return rows;
}

export async function importTeamOfficePhones(input: string, members: { email: string }[]) {
  const rows = parseRows(input.split(/\r?\n/).filter(line => line.trim()).map(line => line.split('\t')));
  if (!rows) return { error: 'Use a unique BISU email and a unique 10-digit US number on each line, separated by a tab.' };
  const emails = members.map(member => normalize(member.email));
  const unmatched = [...rows.keys()].filter(email => emails.filter(value => value === email).length !== 1);
  if (unmatched.length) return { error: unmatched.length + ' addresses did not match exactly one active Team member. Nothing was saved.' };
  const folder = await privateFolder();
  const { error } = await folder.upload(object, Buffer.from(JSON.stringify([...rows])), {
    contentType: 'application/json', cacheControl: '0', upsert: false,
  });
  if (error) throw Error('Could not create office directory');
  return { count: rows.size };
}

export async function hasTeamOfficePhones(): Promise<boolean> {
  try {
    return (await (await privateFolder()).exists(object)).data === true;
  } catch { return false; }
}

// Called server-side after the Team action has authorized the selected member.
export async function getTeamOfficePhone(email: string): Promise<string | undefined> {
  const key = normalize(email);
  if (!workEmail.test(key)) return;
  try {
    const { data, error } = await (await privateFolder()).download(object);
    if (!error && data && data.size <= 64_000) return parseRows(JSON.parse(await data.text()))?.get(key);
  } catch { /* Continue with the published profile when storage is unavailable. */ }
}
