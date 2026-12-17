import 'server-only';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { Pool, types, type PoolClient, type PoolConfig } from 'pg';
import { prisma } from './prisma';

// Public trust anchor used by Supabase's own Database Settings download.
// https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt
// Pin only for the validated pooler hostname. Rotate before April 2031.
const poolerCertificate = `-----BEGIN CERTIFICATE-----
MIIDxDCCAqygAwIBAgIUbLxMod62P2ktCiAkxnKJwtE9VPYwDQYJKoZIhvcNAQEL
BQAwazELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5l
dyBDYXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJh
c2UgUm9vdCAyMDIxIENBMB4XDTIxMDQyODEwNTY1M1oXDTMxMDQyNjEwNTY1M1ow
azELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5ldyBD
YXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJhc2Ug
Um9vdCAyMDIxIENBMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqQXW
QyHOB+qR2GJobCq/CBmQ40G0oDmCC3mzVnn8sv4XNeWtE5XcEL0uVih7Jo4Dkx1Q
DmGHBH1zDfgs2qXiLb6xpw/CKQPypZW1JssOTMIfQppNQ87K75Ya0p25Y3ePS2t2
GtvHxNjUV6kjOZjEn2yWEcBdpOVCUYBVFBNMB4YBHkNRDa/+S4uywAoaTWnCJLUi
cvTlHmMw6xSQQn1UfRQHk50DMCEJ7Cy1RxrZJrkXXRP3LqQL2ijJ6F4yMfh+Gyb4
O4XajoVj/+R4GwywKYrrS8PrSNtwxr5StlQO8zIQUSMiq26wM8mgELFlS/32Uclt
NaQ1xBRizkzpZct9DwIDAQABo2AwXjALBgNVHQ8EBAMCAQYwHQYDVR0OBBYEFKjX
uXY32CztkhImng4yJNUtaUYsMB8GA1UdIwQYMBaAFKjXuXY32CztkhImng4yJNUt
aUYsMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBAB8spzNn+4VU
tVxbdMaX+39Z50sc7uATmus16jmmHjhIHz+l/9GlJ5KqAMOx26mPZgfzG7oneL2b
VW+WgYUkTT3XEPFWnTp2RJwQao8/tYPXWEJDc0WVQHrpmnWOFKU/d3MqBgBm5y+6
jB81TU/RG2rVerPDWP+1MMcNNy0491CTL5XQZ7JfDJJ9CCmXSdtTl4uUQnSuv/Qx
Cea13BX2ZgJc7Au30vihLhub52De4P/4gonKsNHYdbWjg7OWKwNv/zitGDVDB9Y2
CMTyZKG3XEu5Ghl1LEnI3QmEKsqaCLv12BnVjbkSeZsMnevJPs1Ye6TjjJwdik5P
o/bKiIz+Fq8=
-----END CERTIFICATE-----`;

// Only standalone Pilot statements can take this path. A Prisma transaction
// client must keep its original connection, locks and transaction snapshot.
type QueryClient = Pick<Prisma.TransactionClient, '$queryRaw'>;
type ExecuteClient = Pick<Prisma.TransactionClient, '$executeRaw'>;
type State = { pool: Pool; key: string; retryAt: number };
const globalPool = globalThis as typeof globalThis & { bisuPilotPg?: State };
let desiredConnections = 2;
const checkoutTimeout = () => desiredConnections > 2 ? 6000 : 1500;

// Only the scheduled collector sets this, from the saved operator control.
// Resize the existing Pilot pool so overlapping runs never stack new pools.
// A reduction stops new connections immediately, then drains idle clients.
export function setPilotPoolCapacity(level: number) {
  desiredConnections = level === 3 ? 8 : level === 2 ? 5 : level === 1 ? 4 : 2;
  const options = globalPool.bisuPilotPg?.pool.options;
  if (options) {
    options.max = desiredConnections;
    options.connectionTimeoutMillis = checkoutTimeout();
  }
}

function connectionConfig(raw: string): PoolConfig | null {
  const url = new URL(raw);
  // Use only the deployment's own Supabase transaction-pooler endpoint.
  // Do not forward URL options to pg, where they can override TLS or routing.
  if (!['postgresql:', 'postgres:'].includes(url.protocol) || !/^[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname)
    || url.port !== '6543' || url.pathname !== '/postgres' || url.hash
    || url.searchParams.get('pgbouncer') !== 'true' || (url.searchParams.get('schema') ?? 'public') !== 'public'
    || !url.password || !/^postgres\.[a-z0-9]{20}$/.test(decodeURIComponent(url.username))) return null;
  return {
    host: url.hostname, port: 6543, database: 'postgres',
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
    ssl: { ca: poolerCertificate, rejectUnauthorized: true, servername: url.hostname },
    application_name: 'bisu_pilot', max: desiredConnections, idleTimeoutMillis: 5000,
    connectionTimeoutMillis: checkoutTimeout(), query_timeout: 10000, allowExitOnIdle: true,
    // Match Prisma raw-query values without changing global pg parsers.
    // pg preserves nulls without invoking a parser. Do not use Number for
    // bigint revisions, which can exceed JS's safe integer range.
    types: { getTypeParser: (oid, format) => {
      if (format !== 'binary') {
        if (oid === types.builtins.TIMESTAMP) return (value: string) => new Date(value.replace(' ', 'T') + 'Z');
        if (oid === types.builtins.DATE) return (value: string) => new Date(value + 'T00:00:00.000Z');
        if (oid === types.builtins.INT8) return (value: string) => BigInt(value);
      }
      return types.getTypeParser(oid, format);
    } },
  };
}

async function checkout(db: QueryClient | ExecuteClient, retryBusy = true): Promise<PoolClient | null> {
  if (db !== prisma || process.env.VERCEL_ENV !== 'production' || process.env.ARIVE_SHARED_TRANSPORT_ENABLED !== 'true') return null;
  const raw = process.env.DATABASE_URL;
  if (!raw) return null;
  const key = createHash('sha256').update(raw).digest('hex');
  let state = globalPool.bisuPilotPg;
  try {
    if (!state) {
      const options = connectionConfig(raw);
      if (!options) return null;
      const pool = new Pool(options);
      // pg removes failed idle clients. Avoid logging connection strings or
      // server diagnostics, which may contain private query parameters.
      pool.on('error', () => {});
      state = globalPool.bisuPilotPg = { pool, key, retryAt: 0 };
    }
    if (state.key !== key || Date.now() < state.retryAt) return null;
    return await state.pool.connect();
  } catch (error) {
    // pg-pool reports a queue timeout separately from a failed connection.
    // A long Pilot lock must not divert all workers to the staff pool for
    // 30 seconds. Rejoin the Pilot queue once, only before sending any SQL.
    if (desiredConnections > 2 && error instanceof Error && error.message === 'timeout exceeded when trying to connect') {
      if (retryBusy) return checkout(db, false);
      throw new Error('Pilot database pool is busy. Retry on the next pass.');
    }
    // No SQL has been sent. Use the existing Prisma connection until the next
    // connection probe instead of making every lane wait on the same failure.
    if (state) state.retryAt = Date.now() + 30_000;
    return null;
  }
}

async function run(client: PoolClient, strings: TemplateStringsArray, values: unknown[]) {
  let discard = false;
  try {
    const sql = Prisma.sql(strings, ...values as Prisma.Sql['values']);
    // No statement name. The transaction pooler can route the next request to
    // another backend. The query remains parameterized, including nested SQL.
    return await client.query({ text: sql.text, values: sql.values.map(v => v instanceof Date ? v.toISOString() : v) });
  } catch {
    // The server may already have applied an update. Never replay through
    // Prisma after submitting a statement, even if the response was lost.
    discard = true;
    throw new Error('Pilot database statement could not be confirmed.');
  } finally {
    client.release(discard);
  }
}

export function pilotQuery<Row>(db: QueryClient) {
  return async (strings: TemplateStringsArray, ...values: unknown[]): Promise<Row[]> => {
    const client = await checkout(db);
    if (!client) return db.$queryRaw<Row[]>(strings, ...values);
    return (await run(client, strings, values)).rows as Row[];
  };
}

export function pilotExecute(db: ExecuteClient) {
  return async (strings: TemplateStringsArray, ...values: unknown[]): Promise<number> => {
    const client = await checkout(db);
    if (!client) return db.$executeRaw(strings, ...values);
    return (await run(client, strings, values)).rowCount ?? 0;
  };
}
