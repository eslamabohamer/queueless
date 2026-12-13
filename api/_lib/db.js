/**
 * PostgreSQL access layer (Neon via DATABASE_URL on Vercel).
 * Everything lives in the dedicated `queueless` schema so the
 * database can be shared with other projects. The schema is
 * created idempotently on the first request and seeded exactly
 * once (guarded by queueless.meta), so cold starts and concurrent
 * first requests are safe.
 */
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { hashPassword } from './auth.js';
import { DEMO_CLIENT, DEMO_PROVIDER, SEED_PROVIDERS, seedBookings } from './seed-data.js';

const { Pool } = pg;

let pool = null;
let readyPromise = null;

export function databaseConfigured() {
  return Boolean(process.env.DATABASE_URL) || pool !== null;
}

function getPool() {
  if (pool) return pool;
  const url = process.env.DATABASE_URL;
  if (!url) return null;
  pool = new Pool({
    connectionString: url,
    ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false },
    max: 5,
  });
  return pool;
}

/** Test hook: inject an in-memory pg-mem pool (never used in production). */
export function setPoolForTests(testPool) {
  pool = testPool;
  readyPromise = null;
}

const DDL = `
CREATE SCHEMA IF NOT EXISTS queueless;
CREATE TABLE IF NOT EXISTS queueless.meta (
  key text PRIMARY KEY,
  value text NOT NULL
);
CREATE TABLE IF NOT EXISTS queueless.providers (
  id text PRIMARY KEY,
  name_ar text NOT NULL, name_en text NOT NULL,
  kind_ar text NOT NULL, kind_en text NOT NULL,
  area_ar text NOT NULL, area_en text NOT NULL,
  rating numeric NOT NULL DEFAULT 0,
  settings jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS queueless.services (
  provider_id text NOT NULL REFERENCES queueless.providers(id) ON DELETE CASCADE,
  id text NOT NULL,
  name_ar text NOT NULL, name_en text NOT NULL,
  duration_min int NOT NULL CHECK (duration_min BETWEEN 5 AND 480),
  price int NOT NULL CHECK (price >= 0),
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (provider_id, id)
);
CREATE TABLE IF NOT EXISTS queueless.users (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  name text NOT NULL,
  phone text NOT NULL DEFAULT '',
  role text NOT NULL CHECK (role IN ('provider','client')),
  provider_id text REFERENCES queueless.providers(id),
  email_verified_at bigint,
  token_version int NOT NULL DEFAULT 0,
  created_at bigint NOT NULL
);
-- Idempotent migration for databases created before email
-- verification / session revocation existed.
ALTER TABLE queueless.users ADD COLUMN IF NOT EXISTS email_verified_at bigint;
ALTER TABLE queueless.users ADD COLUMN IF NOT EXISTS token_version int NOT NULL DEFAULT 0;
-- Idempotent migration for databases created before provider service
-- catalog management: existing services stay bookable (active=true).
-- Deactivation is a soft delete so bookings/history keep resolving
-- the service name and price.
ALTER TABLE queueless.services ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true;
-- One-time email tokens: only the SHA-256 hash is stored.
CREATE TABLE IF NOT EXISTS queueless.auth_tokens (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES queueless.users(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('verify','reset')),
  token_hash text NOT NULL UNIQUE,
  expires_at bigint NOT NULL,
  used_at bigint,
  created_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_tokens_user_purpose_idx
  ON queueless.auth_tokens (user_id, purpose);
-- Messages that could not be delivered (no mail provider configured,
-- or provider error) are queued here instead of being silently lost.
CREATE TABLE IF NOT EXISTS queueless.email_outbox (
  id text PRIMARY KEY,
  to_email text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  status text NOT NULL,
  created_at bigint NOT NULL
);
CREATE TABLE IF NOT EXISTS queueless.bookings (
  id text PRIMARY KEY,
  provider_id text NOT NULL REFERENCES queueless.providers(id),
  service_id text NOT NULL,
  user_id text REFERENCES queueless.users(id),
  customer_name text NOT NULL,
  phone text NOT NULL,
  date text NOT NULL,
  time text NOT NULL,
  duration_min int NOT NULL,
  ticket text NOT NULL,
  status text NOT NULL CHECK (status IN ('confirmed','waiting','in-service','completed','cancelled','no-show')),
  reminder boolean NOT NULL DEFAULT true,
  rating int,
  created_at bigint NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS bookings_active_slot_uq
  ON queueless.bookings (provider_id, date, time)
  WHERE status IN ('confirmed','waiting','in-service');
CREATE INDEX IF NOT EXISTS bookings_provider_date_idx ON queueless.bookings (provider_id, date);
CREATE INDEX IF NOT EXISTS bookings_user_idx ON queueless.bookings (user_id);
CREATE TABLE IF NOT EXISTS queueless.waitlist (
  id text PRIMARY KEY,
  provider_id text NOT NULL REFERENCES queueless.providers(id),
  service_id text NOT NULL,
  user_id text REFERENCES queueless.users(id),
  customer_name text NOT NULL,
  phone text NOT NULL,
  date text NOT NULL,
  time text NOT NULL,
  created_at bigint NOT NULL
);
CREATE TABLE IF NOT EXISTS queueless.notifications (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES queueless.users(id) ON DELETE CASCADE,
  kind text NOT NULL,
  text_ar text NOT NULL,
  text_en text NOT NULL,
  ref_id text,
  read boolean NOT NULL DEFAULT false,
  created_at bigint NOT NULL
);
CREATE TABLE IF NOT EXISTS queueless.ticket_seq (
  provider_id text NOT NULL,
  date text NOT NULL,
  last_n int NOT NULL,
  PRIMARY KEY (provider_id, date)
);
`;

async function seed(client) {
  const now = new Date();
  for (const p of SEED_PROVIDERS) {
    await client.query(
      `INSERT INTO queueless.providers (id,name_ar,name_en,kind_ar,kind_en,area_ar,area_en,rating,settings)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING`,
      [p.id, p.nameAr, p.nameEn, p.kindAr, p.kindEn, p.areaAr, p.areaEn, p.rating, JSON.stringify(p.settings)],
    );
    for (const s of p.services) {
      await client.query(
        `INSERT INTO queueless.services (provider_id,id,name_ar,name_en,duration_min,price)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (provider_id,id) DO NOTHING`,
        [p.id, s.id, s.nameAr, s.nameEn, s.durationMin, s.price],
      );
    }
  }
  const providerUserId = randomUUID();
  const clientUserId = randomUUID();
  // Seeded demo accounts are pre-verified so they never hit the
  // unverified-email banner.
  await client.query(
    `INSERT INTO queueless.users (id,email,password_hash,name,phone,role,provider_id,email_verified_at,created_at)
     VALUES ($1,$2,$3,$4,'','provider','clinic',$5,$5) ON CONFLICT (email) DO NOTHING`,
    [providerUserId, DEMO_PROVIDER.email, hashPassword(DEMO_PROVIDER.password), DEMO_PROVIDER.name, now.getTime()],
  );
  await client.query(
    `INSERT INTO queueless.users (id,email,password_hash,name,phone,role,provider_id,email_verified_at,created_at)
     VALUES ($1,$2,$3,$4,$5,'client',NULL,$6,$6) ON CONFLICT (email) DO NOTHING`,
    [clientUserId, DEMO_CLIENT.email, hashPassword(DEMO_CLIENT.password), DEMO_CLIENT.name, DEMO_CLIENT.phone, now.getTime()],
  );
  const { rows: clientRows } = await client.query('SELECT id FROM queueless.users WHERE email=$1', [DEMO_CLIENT.email]);
  const { rows, waitlist, ticketSeq } = seedBookings(clientRows[0].id, now);
  for (const b of rows) {
    await client.query(
      `INSERT INTO queueless.bookings (id,provider_id,service_id,user_id,customer_name,phone,date,time,duration_min,ticket,status,reminder,rating,created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [randomUUID(), b.providerId, b.serviceId, b.userId, b.customerName, b.phone, b.date, b.time,
       b.durationMin, b.ticket, b.status, b.reminder, b.rating, b.createdAt],
    );
  }
  for (const w of waitlist) {
    await client.query(
      `INSERT INTO queueless.waitlist (id,provider_id,service_id,user_id,customer_name,phone,date,time,created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [randomUUID(), w.providerId, w.serviceId, w.userId, w.customerName, w.phone, w.date, w.time, w.createdAt],
    );
  }
  for (const [providerId, date, lastN] of ticketSeq) {
    await client.query(
      `INSERT INTO queueless.ticket_seq (provider_id,date,last_n) VALUES ($1,$2,$3)
       ON CONFLICT (provider_id,date) DO UPDATE SET last_n=GREATEST(queueless.ticket_seq.last_n, EXCLUDED.last_n)`,
      [providerId, date, lastN],
    );
  }
}

/**
 * Ensure schema + seed exist. Returns the pool, or null when
 * DATABASE_URL is not configured yet. Idempotent and safe under
 * concurrent first requests (transaction + meta guard).
 */
export async function ensureDb() {
  const p = getPool();
  if (!p) return null;
  if (!readyPromise) {
    readyPromise = (async () => {
      const client = await p.connect();
      try {
        await client.query(DDL);
        await client.query('BEGIN');
        const { rows } = await client.query("SELECT value FROM queueless.meta WHERE key='seeded' FOR UPDATE");
        if (!rows.length) {
          await client.query("INSERT INTO queueless.meta (key,value) VALUES ('seeded','1') ON CONFLICT (key) DO NOTHING");
          const { rows: check } = await client.query("SELECT value FROM queueless.meta WHERE key='seeded'");
          // Only the transaction that inserted the flag seeds; a
          // concurrent winner's rows are already committed by the
          // time our INSERT unblocks, so check providers too.
          const { rows: existing } = await client.query('SELECT count(*)::int AS n FROM queueless.providers');
          if (check.length && existing[0].n === 0) await seed(client);
        }
        // One-time grandfathering: accounts that existed before email
        // verification shipped (including the seeded demo accounts on
        // older databases) are marked verified, so nobody is locked
        // out or nagged for a link they were never sent. Guarded by a
        // meta flag so later unverified registrations stay unverified.
        const { rows: migrated } = await client.query(
          "SELECT value FROM queueless.meta WHERE key='email-verification-v1'",
        );
        if (!migrated.length) {
          await client.query(
            'UPDATE queueless.users SET email_verified_at=$1 WHERE email_verified_at IS NULL',
            [Date.now()],
          );
          await client.query(
            "INSERT INTO queueless.meta (key,value) VALUES ('email-verification-v1','1') ON CONFLICT (key) DO NOTHING",
          );
        }
        await client.query('COMMIT');
      } catch (err) {
        try { await client.query('ROLLBACK'); } catch { /* already rolled back */ }
        readyPromise = null;
        throw err;
      } finally {
        client.release();
      }
      return p;
    })();
  }
  return readyPromise;
}

export async function query(text, params) {
  const p = await ensureDb();
  if (!p) throw Object.assign(new Error('database-not-configured'), { code: 'DB_NOT_CONFIGURED' });
  return p.query(text, params);
}

/** Run fn(client) inside a transaction. */
export async function withTx(fn) {
  const p = await ensureDb();
  if (!p) throw Object.assign(new Error('database-not-configured'), { code: 'DB_NOT_CONFIGURED' });
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  } finally {
    client.release();
  }
}

export async function dbHealth() {
  if (!databaseConfigured()) return { db: 'not-configured', seeded: false };
  try {
    const p = await ensureDb();
    if (!p) return { db: 'not-configured', seeded: false };
    const { rows } = await p.query("SELECT value FROM queueless.meta WHERE key='seeded'");
    const { rows: counts } = await p.query('SELECT count(*)::int AS n FROM queueless.providers');
    return { db: 'connected', seeded: rows.length > 0, providers: counts[0].n };
  } catch (err) {
    return { db: 'error', seeded: false, error: String(err?.code || err?.message || err).slice(0, 120) };
  }
}
