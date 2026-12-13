/**
 * QueueLess API — real PostgreSQL-backed handlers.
 *
 * RBAC:
 *  - Anyone may browse providers, the live queue board and stats
 *    (other customers' names/phones are masked).
 *  - Booking / waitlist / cancel / reschedule / check-in / rating
 *    require a signed-in account; clients act only on their own rows.
 *  - Schedule management (settings, delay, call-next, complete,
 *    no-show, provider-side cancel/check-in) and service catalog
 *    management (add/edit/deactivate/reactivate) and the client
 *    no-show history require the provider role AND ownership of
 *    that provider (history is derived only from that provider's
 *    own bookings, so no other provider's clients ever leak). Deactivated
 *    services cannot be booked or waitlisted, but existing
 *    bookings keep working and still resolve name/price.
 * Double-booking is prevented inside a transaction that locks the
 * provider row, re-checks overlap, and is backstopped by a partial
 * unique index on active (provider, date, time) — conflicts get 409.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  authSecretConfigured, authUser, generateAuthToken, hashAuthToken, hashPassword,
  phoneToken, signToken, verifyPassword,
} from './auth.js';
import { databaseConfigured, dbHealth, ensureDb, query, withTx } from './db.js';
import { appLink, mailProviderConfigured, sendMail } from './mailer.js';
import { ACTIVE, REPEAT_NO_SHOW_THRESHOLD, STATUSES, generateSlots, isDate, isEmail, isTime, overlaps, todayStr, toMin, validateBookingInput } from './domain.js';

class HttpError extends Error {
  constructor(status, error, message) {
    super(message || error);
    this.status = status;
    this.error = error;
  }
}
const bad = (error, message) => new HttpError(400, error, message);
const unauthorized = () => new HttpError(401, 'unauthorized', 'Sign in required.');
const forbidden = () => new HttpError(403, 'forbidden', 'You do not have permission for this action.');
const notFound = (what = 'not-found') => new HttpError(404, what);
const conflict = (error, message) => new HttpError(409, error, message);

function body(req) {
  if (!req.body) return {};
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  return req.body;
}

/**
 * Resolve the session against the database: fresh role/provider,
 * email-verification state, and token_version so sessions revoked by
 * a password reset/change stop working immediately. Returns null for
 * guests, unknown users and revoked tokens.
 */
async function resolveUser(req) {
  const claims = authUser(req);
  if (!claims) return null;
  const { rows } = await query(
    `SELECT id,email,name,phone,role,provider_id,email_verified_at,token_version
     FROM queueless.users WHERE id=$1`,
    [claims.id],
  );
  const row = rows[0];
  if (!row || (row.token_version ?? 0) !== claims.tokenVersion) return null;
  return {
    id: row.id, email: row.email, name: row.name, phone: row.phone ?? '',
    role: row.role, providerId: row.provider_id ?? null,
    emailVerified: row.email_verified_at != null,
    tokenVersion: row.token_version ?? 0,
  };
}

async function requireUser(req) {
  const user = await resolveUser(req);
  if (!user) throw unauthorized();
  return user;
}

/* ---------- row mapping (with privacy masking) ---------- */

function mapProvider(row, services) {
  return {
    id: row.id, nameAr: row.name_ar, nameEn: row.name_en,
    kindAr: row.kind_ar, kindEn: row.kind_en,
    areaAr: row.area_ar, areaEn: row.area_en,
    rating: Number(row.rating),
    // Inactive services stay in the payload (flagged) so existing
    // bookings/history/tickets keep showing the real name and price;
    // customer-facing lists filter them out and the booking API
    // rejects them server-side.
    services: services.filter((s) => s.provider_id === row.id).map((s) => ({
      id: s.id, nameAr: s.name_ar, nameEn: s.name_en,
      durationMin: s.duration_min, price: s.price,
      active: s.active !== false,
    })),
    settings: typeof row.settings === 'string' ? JSON.parse(row.settings) : row.settings,
  };
}

function canSeeFull(user, row) {
  if (!user) return false;
  if (row.user_id && row.user_id === user.id) return true;
  return user.role === 'provider' && user.providerId === row.provider_id;
}

function mapBooking(row, user) {
  const full = canSeeFull(user, row);
  return {
    id: row.id, providerId: row.provider_id, serviceId: row.service_id,
    customerName: full ? row.customer_name : '•••',
    phone: full ? row.phone : phoneToken(row.phone),
    date: row.date, time: row.time, durationMin: row.duration_min,
    ticket: row.ticket, status: row.status,
    createdAt: Number(row.created_at), reminder: row.reminder,
    rating: row.rating ?? undefined,
    mine: Boolean(user && row.user_id === user.id),
  };
}

function mapWaitlist(row, user) {
  const full = canSeeFull(user, row);
  return {
    id: row.id, providerId: row.provider_id, serviceId: row.service_id,
    customerName: full ? row.customer_name : '•••',
    phone: full ? row.phone : phoneToken(row.phone),
    date: row.date, time: row.time, createdAt: Number(row.created_at),
    mine: Boolean(user && row.user_id === user.id),
  };
}

async function loadProviders(client, search = '') {
  const q = client ? client.query.bind(client) : query;
  const term = String(search ?? '').trim();
  const { rows: providers } = term
    ? await q(
        `SELECT * FROM queueless.providers
         WHERE name_ar ILIKE $1 OR name_en ILIKE $1 OR kind_ar ILIKE $1 OR kind_en ILIKE $1
            OR area_ar ILIKE $1 OR area_en ILIKE $1
         ORDER BY rating DESC, id`,
        [`%${term}%`],
      )
    : await q('SELECT * FROM queueless.providers ORDER BY id');
  const { rows: services } = await q('SELECT * FROM queueless.services ORDER BY provider_id, active DESC, duration_min, id');
  return providers.map((p) => mapProvider(p, services));
}

async function notify(client, userId, kind, textAr, textEn, refId = null) {
  if (!userId) return;
  await client.query(
    `INSERT INTO queueless.notifications (id,user_id,kind,text_ar,text_en,ref_id,read,created_at)
     VALUES ($1,$2,$3,$4,$5,$6,false,$7)`,
    [randomUUID(), userId, kind, textAr, textEn, refId, Date.now()],
  );
}

async function providerRow(client, providerId, { lock = false } = {}) {
  const { rows } = await client.query(
    `SELECT * FROM queueless.providers WHERE id=$1${lock ? ' FOR UPDATE' : ''}`, [providerId],
  );
  if (!rows.length) throw notFound('provider-not-found');
  const row = rows[0];
  if (typeof row.settings === 'string') row.settings = JSON.parse(row.settings);
  return row;
}

async function serviceRow(client, providerId, serviceId) {
  const { rows } = await client.query(
    'SELECT * FROM queueless.services WHERE provider_id=$1 AND id=$2', [providerId, serviceId],
  );
  if (!rows.length) throw bad('invalid-service');
  return rows[0];
}

/** Deactivated catalog entries are not bookable (existing bookings unaffected). */
function assertServiceBookable(service) {
  if (service.active === false) {
    throw bad('service-inactive', 'This service is no longer available for booking.');
  }
}

async function nextTicket(client, providerId, date) {
  const { rows } = await client.query(
    `INSERT INTO queueless.ticket_seq (provider_id,date,last_n) VALUES ($1,$2,101)
     ON CONFLICT (provider_id,date) DO UPDATE SET last_n=queueless.ticket_seq.last_n+1
     RETURNING last_n`,
    [providerId, date],
  );
  return `${providerId.charAt(0).toUpperCase()}-${rows[0].last_n}`;
}

/** Overlap check against active bookings; caller must hold the provider row lock. */
async function assertSlotFree(client, providerId, date, time, durationMin, ignoreId = null) {
  const { rows } = await client.query(
    `SELECT id,time,duration_min FROM queueless.bookings
     WHERE provider_id=$1 AND date=$2 AND status IN ('confirmed','waiting','in-service')`,
    [providerId, date],
  );
  const clash = rows.some((b) => b.id !== ignoreId && overlaps(
    { time: b.time, durationMin: b.duration_min }, { time, durationMin },
  ));
  if (clash) throw conflict('slot-taken', 'That slot overlaps an existing booking.');
}

function assertBookableSlot(provider, date, time) {
  if (!isDate(date) || !isTime(time)) throw bad('invalid-input', 'date (YYYY-MM-DD) and time (HH:MM) required.');
  if (date < todayStr()) throw bad('invalid-date', 'Cannot book in the past.');
  if (!generateSlots(provider.settings, date).includes(time)) {
    throw bad('invalid-slot', 'That time is outside working hours or on a day off.');
  }
}

/* ---------- auth ---------- */

/* Best-effort brute-force / mail-abuse guard (per serverless
   instance): sliding window per bucket+email+IP. */
const rateBuckets = new Map();
function rateLimit(req, bucket, email, limit, windowMs) {
  const ip = req.headers?.['x-forwarded-for']?.split(',')[0]?.trim() || 'local';
  const key = `${bucket}|${ip}|${email}`;
  const now = Date.now();
  const hits = (rateBuckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= limit) throw new HttpError(429, 'too-many-attempts', 'Too many attempts. Try again later.');
  hits.push(now);
  rateBuckets.set(key, hits);
}
/* max 10 login/register attempts per email+IP per 10 minutes */
const rateLimitAuth = (req, email) => rateLimit(req, 'auth', email, 10, 10 * 60_000);
/* max 5 verification/reset emails per email+IP per 15 minutes */
const rateLimitMail = (req, purpose, email) => rateLimit(req, `mail-${purpose}`, email, 5, 15 * 60_000);

/* ---------- email verification & password reset ---------- */

const TOKEN_TTL_MS = { verify: 24 * 3600_000, reset: 3600_000 };

/**
 * Issue a one-time token for `purpose`, invalidating every previous
 * unused token of the same purpose, and email the link (or queue it
 * in email_outbox when no mail provider is configured). Only the
 * SHA-256 hash is stored; the raw token exists solely in the email.
 * Runs on the caller's transaction client. Returns the mail result
 * ({ delivered, queued, status }) — never the token itself.
 */
async function issueAuthToken(client, req, user, purpose) {
  const now = Date.now();
  await client.query(
    `UPDATE queueless.auth_tokens SET used_at=$1
     WHERE user_id=$2 AND purpose=$3 AND used_at IS NULL`,
    [now, user.id, purpose],
  );
  const token = generateAuthToken();
  await client.query(
    `INSERT INTO queueless.auth_tokens (id,user_id,purpose,token_hash,expires_at,used_at,created_at)
     VALUES ($1,$2,$3,$4,$5,NULL,$6)`,
    [randomUUID(), user.id, purpose, hashAuthToken(token), now + TOKEN_TTL_MS[purpose], now],
  );
  const link = appLink(req, purpose === 'verify' ? 'verify_token' : 'reset_token', token);
  const message = purpose === 'verify'
    ? {
        subject: 'QueueLess — تأكيد بريدك الإلكتروني / Verify your email',
        body: [
          `أهلًا ${user.name}،`,
          'أكّد بريدك الإلكتروني في QueueLess من الرابط ده (صالح ٢٤ ساعة، ويُستخدم مرة واحدة):',
          link,
          'لو ما أنشأتش الحساب ده، تجاهل الرسالة.',
          '',
          `Hi ${user.name},`,
          'Verify your QueueLess email address with this link (valid 24 hours, single use):',
          link,
          "If you didn't create this account, ignore this message.",
        ].join('\n'),
      }
    : {
        subject: 'QueueLess — إعادة تعيين كلمة المرور / Reset your password',
        body: [
          `أهلًا ${user.name}،`,
          'طلبت إعادة تعيين كلمة مرور QueueLess. استخدم الرابط ده (صالح ساعة واحدة، ويُستخدم مرة واحدة):',
          link,
          'لو ما طلبتش ده، تجاهل الرسالة وكلمة مرورك هتفضل زي ما هي.',
          '',
          `Hi ${user.name},`,
          'You asked to reset your QueueLess password. Use this link (valid 1 hour, single use):',
          link,
          "If you didn't ask for this, ignore this message — your password stays unchanged.",
        ].join('\n'),
      };
  return sendMail({ to: user.email, ...message }, client);
}

/** Look up a live (unused, unexpired) token row by its raw value. */
async function findLiveToken(client, rawToken, purpose) {
  if (!rawToken || String(rawToken).length < 20) return null;
  const { rows } = await client.query(
    `SELECT t.*, u.email, u.name FROM queueless.auth_tokens t
     JOIN queueless.users u ON u.id = t.user_id
     WHERE t.token_hash=$1 AND t.purpose=$2`,
    [hashAuthToken(rawToken), purpose],
  );
  const row = rows[0];
  if (!row || row.used_at != null || Number(row.expires_at) <= Date.now()) return null;
  return row;
}

const invalidToken = () => bad('invalid-or-expired-token', 'This link is invalid, expired, or already used. Request a new one.');

/** Consume a token exactly once (guarded UPDATE; rowCount decides). */
async function consumeToken(client, tokenId) {
  const res = await client.query(
    'UPDATE queueless.auth_tokens SET used_at=$1 WHERE id=$2 AND used_at IS NULL',
    [Date.now(), tokenId],
  );
  return res.rowCount === 1;
}

async function register(req) {
  const b = body(req);
  const email = String(b.email ?? '').trim().toLowerCase();
  const name = String(b.name ?? '').trim();
  const phone = String(b.phone ?? '').trim();
  const role = b.role === 'provider' ? 'provider' : 'client';
  rateLimitAuth(req, email);
  if (!isEmail(email)) throw bad('invalid-email');
  if (String(b.password ?? '').length < 6) throw bad('weak-password', 'Password must be at least 6 characters.');
  if (name.length < 2) throw bad('invalid-name');

  return withTx(async (client) => {
    const { rows: existing } = await client.query('SELECT id FROM queueless.users WHERE email=$1', [email]);
    if (existing.length) throw conflict('email-taken', 'An account with this email already exists.');

    let providerId = null;
    if (role === 'provider') {
      const bizAr = String(b.businessNameAr ?? b.businessName ?? '').trim();
      const bizEn = String(b.businessNameEn ?? b.businessName ?? '').trim();
      if (bizAr.length < 2 && bizEn.length < 2) throw bad('invalid-business', 'Business name required for provider accounts.');
      providerId = `p-${randomUUID().slice(0, 8)}`;
      const settings = { openTime: '09:00', closeTime: '21:00', breakStart: '14:00', breakEnd: '15:00', slotMin: 30, daysOff: [5], delayMin: 0 };
      await client.query(
        `INSERT INTO queueless.providers (id,name_ar,name_en,kind_ar,kind_en,area_ar,area_en,rating,settings)
         VALUES ($1,$2,$3,$4,$5,$6,$7,0,$8)`,
        [providerId, bizAr || bizEn, bizEn || bizAr,
         String(b.kindAr ?? 'خدمة').trim() || 'خدمة', String(b.kindEn ?? 'Service').trim() || 'Service',
         String(b.areaAr ?? '').trim(), String(b.areaEn ?? '').trim(), JSON.stringify(settings)],
      );
      await client.query(
        `INSERT INTO queueless.services (provider_id,id,name_ar,name_en,duration_min,price)
         VALUES ($1,'general','خدمة عامة','General service',30,0)`,
        [providerId],
      );
    }
    const user = { id: randomUUID(), email, name, phone, role, provider_id: providerId, email_verified_at: null, token_version: 0 };
    await client.query(
      `INSERT INTO queueless.users (id,email,password_hash,name,phone,role,provider_id,email_verified_at,token_version,created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,0,$8)`,
      [user.id, email, hashPassword(b.password), name, phone, role, providerId, Date.now()],
    );
    // Verification link (24 h). Login is NOT blocked while unverified —
    // the UI shows a banner with a resend button instead.
    const mail = await issueAuthToken(client, req, user, 'verify');
    return {
      status: 201,
      json: { ok: true, token: signToken(user), user: publicUser(user), verificationEmail: mail.status },
    };
  });
}

function publicUser(u) {
  return {
    id: u.id, email: u.email, name: u.name, phone: u.phone ?? '', role: u.role,
    providerId: u.provider_id ?? u.providerId ?? null,
    emailVerified: u.emailVerified ?? (u.email_verified_at != null),
  };
}

async function login(req) {
  const b = body(req);
  const email = String(b.email ?? '').trim().toLowerCase();
  rateLimitAuth(req, email);
  const { rows } = await query('SELECT * FROM queueless.users WHERE email=$1', [email]);
  const user = rows[0];
  if (!user || !verifyPassword(b.password ?? '', user.password_hash)) {
    throw new HttpError(401, 'invalid-credentials', 'Wrong email or password.');
  }
  return { status: 200, json: { ok: true, token: signToken(user), user: publicUser(user) } };
}

async function me(req) {
  const claims = await requireUser(req);
  const { rows } = await query('SELECT * FROM queueless.users WHERE id=$1', [claims.id]);
  if (!rows.length) throw unauthorized();
  return { status: 200, json: { ok: true, user: publicUser(rows[0]) } };
}

async function updateProfile(req) {
  const claims = await requireUser(req);
  const b = body(req);
  const name = String(b.name ?? '').trim();
  const phone = String(b.phone ?? '').trim();
  if (name.length < 2) throw bad('invalid-name');
  return withTx(async (client) => {
    const { rows } = await client.query('SELECT * FROM queueless.users WHERE id=$1', [claims.id]);
    if (!rows.length) throw unauthorized();
    if (b.newPassword) {
      if (!verifyPassword(b.currentPassword ?? '', rows[0].password_hash)) {
        throw new HttpError(401, 'invalid-credentials', 'Current password is wrong.');
      }
      if (String(b.newPassword).length < 6) throw bad('weak-password');
      // Changing the password revokes every other session.
      await client.query(
        'UPDATE queueless.users SET name=$1, phone=$2, password_hash=$3, token_version=token_version+1 WHERE id=$4',
        [name, phone, hashPassword(b.newPassword), claims.id],
      );
      rows[0].token_version = (rows[0].token_version ?? 0) + 1;
    } else {
      await client.query('UPDATE queueless.users SET name=$1, phone=$2 WHERE id=$3', [name, phone, claims.id]);
    }
    const user = { ...rows[0], name, phone };
    return { status: 200, json: { ok: true, token: signToken(user), user: publicUser(user) } };
  });
}

/**
 * POST /api/auth/request-password-reset — enumeration-safe: the exact
 * same response whether or not the email is registered (and whether
 * or not a mail provider is configured). Rate-limited per email+IP.
 */
async function requestPasswordReset(req) {
  const email = String(body(req).email ?? '').trim().toLowerCase();
  rateLimitMail(req, 'reset', email);
  const generic = {
    status: 200,
    json: { ok: true, message: 'If an account exists for this email, a password-reset link is on its way.' },
  };
  if (!isEmail(email)) return generic;
  const { rows } = await query('SELECT id,email,name FROM queueless.users WHERE email=$1', [email]);
  if (!rows.length) return generic;
  await withTx((client) => issueAuthToken(client, req, rows[0], 'reset'));
  return generic;
}

/**
 * POST /api/auth/reset-password { token, newPassword } — single-use,
 * 1 h expiry. On success every existing session is revoked
 * (token_version bump) and the email counts as verified, since the
 * link proved mailbox ownership. No auto-login: sign in again.
 */
async function resetPassword(req) {
  const b = body(req);
  const newPassword = String(b.newPassword ?? b.password ?? '');
  if (newPassword.length < 6) throw bad('weak-password', 'Password must be at least 6 characters.');
  return withTx(async (client) => {
    const row = await findLiveToken(client, b.token, 'reset');
    if (!row || !(await consumeToken(client, row.id))) throw invalidToken();
    await client.query(
      `UPDATE queueless.users
       SET password_hash=$1, token_version=token_version+1,
           email_verified_at=COALESCE(email_verified_at,$2)
       WHERE id=$3`,
      [hashPassword(newPassword), Date.now(), row.user_id],
    );
    await client.query(
      `UPDATE queueless.auth_tokens SET used_at=$1
       WHERE user_id=$2 AND purpose='reset' AND used_at IS NULL`,
      [Date.now(), row.user_id],
    );
    return { status: 200, json: { ok: true, message: 'Password updated. Sign in with your new password.' } };
  });
}

/** POST /api/auth/verify-email { token } — single-use, 24 h expiry. */
async function verifyEmail(req) {
  return withTx(async (client) => {
    const row = await findLiveToken(client, body(req).token, 'verify');
    if (!row || !(await consumeToken(client, row.id))) throw invalidToken();
    await client.query(
      'UPDATE queueless.users SET email_verified_at=COALESCE(email_verified_at,$1) WHERE id=$2',
      [Date.now(), row.user_id],
    );
    return { status: 200, json: { ok: true, emailVerified: true, message: 'Email verified.' } };
  });
}

/** POST /api/auth/resend-verification — signed-in users only. */
async function resendVerification(req) {
  const user = await requireUser(req);
  if (user.emailVerified) {
    return { status: 200, json: { ok: true, alreadyVerified: true, emailVerified: true } };
  }
  rateLimitMail(req, 'verify', user.email);
  const mail = await withTx((client) => issueAuthToken(client, req, user, 'verify'));
  return { status: 200, json: { ok: true, emailVerified: false, verificationEmail: mail.status } };
}

/* ---------- state & stats ---------- */

/** Create due reminder notifications (2h before) once per booking. */
async function ensureReminders(user) {
  if (!user) return;
  const now = Date.now();
  const { rows: all } = await query(
    `SELECT * FROM queueless.bookings
     WHERE user_id=$1 AND reminder=true AND status='confirmed'`,
    [user.id],
  );
  const { rows: sent } = await query(
    `SELECT ref_id FROM queueless.notifications WHERE user_id=$1 AND kind='reminder'`,
    [user.id],
  );
  const sentIds = new Set(sent.map((r) => r.ref_id));
  const rows = all.filter((b) => !sentIds.has(b.id));
  for (const b of rows) {
    const start = new Date(`${b.date}T${b.time}:00`).getTime();
    if (start - now > 0 && start - now <= 2 * 3600_000) {
      await query(
        `INSERT INTO queueless.notifications (id,user_id,kind,text_ar,text_en,ref_id,read,created_at)
         VALUES ($1,$2,'reminder',$3,$4,$5,false,$6)`,
        [randomUUID(), user.id,
         `تذكير: موعدك ${b.ticket} اليوم الساعة ${b.time}. سجّل وصولك عند الحضور.`,
         `Reminder: your appointment ${b.ticket} is today at ${b.time}. Check in on arrival.`,
         b.id, now],
      );
    }
  }
}

async function state(req) {
  // DB-resolved (revoked/unknown sessions degrade to guest view).
  const user = await resolveUser(req);
  await ensureReminders(user);
  const providers = await loadProviders();
  const { rows: bookings } = await query('SELECT * FROM queueless.bookings ORDER BY date, time, ticket');
  let waitlist = [];
  if (user) {
    const { rows } = await query(
      `SELECT * FROM queueless.waitlist
       WHERE user_id=$1 OR ($2='provider' AND provider_id=$3) ORDER BY created_at`,
      [user.id, user.role, user.providerId ?? ''],
    );
    waitlist = rows;
  }
  let notifications = [];
  if (user) {
    const { rows } = await query(
      'SELECT * FROM queueless.notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 60', [user.id],
    );
    notifications = rows.map((n) => ({
      id: n.id, at: Number(n.created_at), kind: n.kind,
      textAr: n.text_ar, textEn: n.text_en, read: n.read, mine: true,
    }));
  }
  return {
    status: 200,
    json: {
      ok: true,
      providers,
      bookings: bookings.map((b) => mapBooking(b, user)),
      waitlist: waitlist.map((w) => mapWaitlist(w, user)),
      notifications,
      user: user ? publicUser(user) : null,
    },
  };
}

async function stats(req, url) {
  const providerId = url.searchParams.get('providerId') || null;
  const providers = await loadProviders();
  const { rows } = providerId
    ? await query('SELECT * FROM queueless.bookings WHERE provider_id=$1', [providerId])
    : await query('SELECT * FROM queueless.bookings');
  const today = todayStr();
  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  rows.forEach((b) => { byStatus[b.status] += 1; });
  const priceOf = (b) => providers.find((p) => p.id === b.provider_id)?.services.find((s) => s.id === b.service_id)?.price ?? 0;
  const rated = rows.filter((b) => b.rating);
  const hours = new Map();
  rows.filter((b) => b.status !== 'cancelled').forEach((b) => {
    const h = `${b.time.slice(0, 2)}:00`;
    hours.set(h, (hours.get(h) ?? 0) + 1);
  });
  const decided = byStatus.completed + byStatus.cancelled + byStatus['no-show'];
  return {
    status: 200,
    json: {
      ok: true,
      stats: {
        total: rows.length,
        today: rows.filter((b) => b.date === today && b.status !== 'cancelled').length,
        completed: byStatus.completed,
        cancelled: byStatus.cancelled,
        noShow: byStatus['no-show'],
        waitingNow: rows.filter((b) => b.date === today && (b.status === 'waiting' || b.status === 'in-service')).length,
        uniqueCustomers: new Set(rows.map((b) => b.phone)).size,
        avgRating: rated.length ? Math.round((rated.reduce((s, b) => s + b.rating, 0) / rated.length) * 10) / 10 : null,
        revenue: rows.filter((b) => b.status === 'completed').reduce((s, b) => s + priceOf(b), 0),
        completionRate: decided ? Math.round((byStatus.completed / decided) * 100) : 100,
        byHour: [...hours.entries()].sort().map(([hour, count]) => ({ hour, count })),
        byStatus,
      },
    },
  };
}

/* ---------- bookings ---------- */

async function createBooking(req) {
  const user = await requireUser(req);
  const b = body(req);
  const customerName = String(b.customerName ?? user.name ?? '').trim();
  const phone = String(b.phone ?? '').trim();
  const invalid = validateBookingInput(customerName, phone);
  if (invalid) throw bad(`invalid-${invalid}`);
  return withTx(async (client) => {
    const provider = await providerRow(client, String(b.providerId ?? ''), { lock: true });
    const service = await serviceRow(client, provider.id, String(b.serviceId ?? ''));
    assertServiceBookable(service);
    assertBookableSlot(provider, b.date, b.time);
    await assertSlotFree(client, provider.id, b.date, b.time, service.duration_min);
    const ticket = await nextTicket(client, provider.id, b.date);
    const row = {
      id: randomUUID(), provider_id: provider.id, service_id: service.id, user_id: user.id,
      customer_name: customerName, phone, date: b.date, time: b.time,
      duration_min: service.duration_min, ticket, status: 'confirmed',
      reminder: b.reminder !== false, rating: null, created_at: Date.now(),
    };
    try {
      await client.query(
        `INSERT INTO queueless.bookings (id,provider_id,service_id,user_id,customer_name,phone,date,time,duration_min,ticket,status,reminder,rating,created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [row.id, row.provider_id, row.service_id, row.user_id, row.customer_name, row.phone, row.date,
         row.time, row.duration_min, row.ticket, row.status, row.reminder, row.rating, row.created_at],
      );
    } catch (err) {
      if (err.code === '23505') throw conflict('slot-taken', 'That slot was just taken.');
      throw err;
    }
    await notify(client, user.id, 'booked',
      `تم حجز موعدك ${ticket} في ${provider.name_ar} يوم ${b.date} الساعة ${b.time}.${row.reminder ? ' التذكير مفعّل قبلها بساعتين.' : ''}`,
      `Booked ${ticket} at ${provider.name_en} on ${b.date} at ${b.time}.${row.reminder ? ' Reminder set for 2 hours before.' : ''}`,
      row.id);
    return { status: 201, json: { ok: true, booking: mapBooking(row, user) } };
  });
}

async function bookingRow(client, id) {
  const { rows } = await client.query('SELECT * FROM queueless.bookings WHERE id=$1', [id]);
  if (!rows.length) throw notFound('booking-not-found');
  return rows[0];
}

const isOwner = (user, row) => row.user_id === user.id;
const isOwningProvider = (user, row) => user.role === 'provider' && user.providerId === row.provider_id;

/** Promote the earliest waitlist entry for the freed slot, if it now fits. */
async function promoteWaitlist(client, freed) {
  const { rows } = await client.query(
    `SELECT * FROM queueless.waitlist WHERE provider_id=$1 AND date=$2 AND time=$3 ORDER BY created_at LIMIT 1`,
    [freed.provider_id, freed.date, freed.time],
  );
  const candidate = rows[0];
  if (!candidate) return null;
  const service = await serviceRow(client, candidate.provider_id, candidate.service_id).catch(() => null);
  // A service deactivated after joining the waitlist is not promoted
  // into a booking; the waitlist entry is left in place.
  if (!service || service.active === false) return null;
  try {
    await assertSlotFree(client, candidate.provider_id, candidate.date, candidate.time, service.duration_min);
  } catch {
    return null; // still blocked by another overlapping booking
  }
  const provider = await providerRow(client, candidate.provider_id);
  const ticket = await nextTicket(client, candidate.provider_id, candidate.date);
  const row = {
    id: randomUUID(), provider_id: candidate.provider_id, service_id: candidate.service_id,
    user_id: candidate.user_id, customer_name: candidate.customer_name, phone: candidate.phone,
    date: candidate.date, time: candidate.time, duration_min: service.duration_min,
    ticket, status: 'confirmed', reminder: true, rating: null, created_at: Date.now(),
  };
  await client.query(
    `INSERT INTO queueless.bookings (id,provider_id,service_id,user_id,customer_name,phone,date,time,duration_min,ticket,status,reminder,rating,created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [row.id, row.provider_id, row.service_id, row.user_id, row.customer_name, row.phone, row.date,
     row.time, row.duration_min, row.ticket, row.status, row.reminder, row.rating, row.created_at],
  );
  await client.query('DELETE FROM queueless.waitlist WHERE id=$1', [candidate.id]);
  await notify(client, candidate.user_id, 'promoted',
    `مبروك! اترقّيت من قائمة الانتظار لحجز مؤكد ${ticket} في ${provider.name_ar} الساعة ${candidate.time}.`,
    `Promoted from the waitlist to confirmed booking ${ticket} at ${provider.name_en} at ${candidate.time}.`,
    row.id);
  return row;
}

async function cancelBooking(req, id) {
  const user = await requireUser(req);
  return withTx(async (client) => {
    const row = await bookingRow(client, id);
    if (!isOwner(user, row) && !isOwningProvider(user, row)) throw forbidden();
    if (!ACTIVE.includes(row.status)) throw bad('not-active', 'Only an active booking can be cancelled.');
    await providerRow(client, row.provider_id, { lock: true });
    await client.query("UPDATE queueless.bookings SET status='cancelled' WHERE id=$1", [id]);
    if (row.user_id && row.user_id !== user.id) {
      await notify(client, row.user_id, 'cancelled',
        `أُلغي حجزك ${row.ticket} يوم ${row.date} الساعة ${row.time} من مقدم الخدمة.`,
        `Your booking ${row.ticket} on ${row.date} at ${row.time} was cancelled by the provider.`, id);
    } else if (row.user_id) {
      await notify(client, row.user_id, 'cancelled',
        `ألغيت حجزك ${row.ticket} يوم ${row.date} الساعة ${row.time}.`,
        `You cancelled booking ${row.ticket} on ${row.date} at ${row.time}.`, id);
    }
    const promoted = await promoteWaitlist(client, row);
    return {
      status: 200,
      json: { ok: true, promoted: promoted ? mapBooking(promoted, user) : null },
    };
  });
}

async function rescheduleBooking(req, id) {
  const user = await requireUser(req);
  const b = body(req);
  return withTx(async (client) => {
    const row = await bookingRow(client, id);
    if (!isOwner(user, row)) throw forbidden();
    if (!['confirmed', 'waiting'].includes(row.status)) throw bad('not-active');
    const provider = await providerRow(client, row.provider_id, { lock: true });
    assertBookableSlot(provider, b.date, b.time);
    await assertSlotFree(client, row.provider_id, b.date, b.time, row.duration_min, id);
    try {
      await client.query(
        "UPDATE queueless.bookings SET date=$1, time=$2, status='confirmed' WHERE id=$3",
        [b.date, b.time, id],
      );
    } catch (err) {
      if (err.code === '23505') throw conflict('slot-taken', 'That slot was just taken.');
      throw err;
    }
    await notify(client, user.id, 'rescheduled',
      `أعدت جدولة ${row.ticket} إلى ${b.date} الساعة ${b.time}.`,
      `Rescheduled ${row.ticket} to ${b.date} at ${b.time}.`, id);
    return { status: 200, json: { ok: true } };
  });
}

async function checkinBooking(req, id) {
  const user = await requireUser(req);
  return withTx(async (client) => {
    const row = await bookingRow(client, id);
    if (!isOwner(user, row) && !isOwningProvider(user, row)) throw forbidden();
    if (row.status !== 'confirmed') throw bad('not-confirmed');
    await client.query("UPDATE queueless.bookings SET status='waiting' WHERE id=$1", [id]);
    if (row.user_id) {
      await notify(client, row.user_id, 'called',
        `سجّلت وصولك، تذكرتك ${row.ticket} دخلت الطابور.`,
        `Checked in — ticket ${row.ticket} joined the queue.`, id);
    }
    return { status: 200, json: { ok: true } };
  });
}

async function rateBooking(req, id) {
  const user = await requireUser(req);
  const rating = Math.min(5, Math.max(1, Math.round(Number(body(req).rating) || 0)));
  if (!rating) throw bad('invalid-rating');
  return withTx(async (client) => {
    const row = await bookingRow(client, id);
    if (!isOwner(user, row)) throw forbidden();
    if (row.status !== 'completed') throw bad('not-completed');
    await client.query('UPDATE queueless.bookings SET rating=$1 WHERE id=$2', [rating, id]);
    return { status: 200, json: { ok: true } };
  });
}

/** Provider-only status transitions: complete / no-show. */
async function setBookingStatus(req, id) {
  const user = await requireUser(req);
  const status = String(body(req).status ?? '');
  if (!['completed', 'no-show'].includes(status)) throw bad('invalid-status');
  return withTx(async (client) => {
    const row = await bookingRow(client, id);
    if (!isOwningProvider(user, row)) throw forbidden();
    if (status === 'completed' && row.status !== 'in-service') throw bad('not-in-service');
    if (status === 'no-show' && !['confirmed', 'waiting'].includes(row.status)) throw bad('not-active');
    await client.query('UPDATE queueless.bookings SET status=$1 WHERE id=$2', [status, id]);
    if (status === 'completed' && row.user_id) {
      await notify(client, row.user_id, 'completed',
        `اكتملت خدمة التذكرة ${row.ticket}. قيّم تجربتك من «تذاكري».`,
        `Ticket ${row.ticket} completed. Rate your visit from My tickets.`, id);
    }
    return { status: 200, json: { ok: true } };
  });
}

/* ---------- waitlist ---------- */

async function joinWaitlist(req) {
  const user = await requireUser(req);
  const b = body(req);
  const customerName = String(b.customerName ?? user.name ?? '').trim();
  const phone = String(b.phone ?? '').trim();
  const invalid = validateBookingInput(customerName, phone);
  if (invalid) throw bad(`invalid-${invalid}`);
  return withTx(async (client) => {
    const provider = await providerRow(client, String(b.providerId ?? ''));
    assertServiceBookable(await serviceRow(client, provider.id, String(b.serviceId ?? '')));
    assertBookableSlot(provider, b.date, b.time);
    const row = {
      id: randomUUID(), provider_id: provider.id, service_id: String(b.serviceId), user_id: user.id,
      customer_name: customerName, phone, date: b.date, time: b.time, created_at: Date.now(),
    };
    await client.query(
      `INSERT INTO queueless.waitlist (id,provider_id,service_id,user_id,customer_name,phone,date,time,created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [row.id, row.provider_id, row.service_id, row.user_id, row.customer_name, row.phone, row.date, row.time, row.created_at],
    );
    await notify(client, user.id, 'booked',
      `انضممت لقائمة انتظار ${provider.name_ar} يوم ${b.date} الساعة ${b.time}. هنرقّيك تلقائيًا لو فضي الموعد.`,
      `You joined the waitlist at ${provider.name_en} on ${b.date} at ${b.time}. Auto-promotion is on.`,
      row.id);
    return { status: 201, json: { ok: true, entry: mapWaitlist(row, user) } };
  });
}

async function leaveWaitlist(req, id) {
  const user = await requireUser(req);
  return withTx(async (client) => {
    const { rows } = await client.query('SELECT * FROM queueless.waitlist WHERE id=$1', [id]);
    if (!rows.length) throw notFound('waitlist-not-found');
    if (!isOwner(user, rows[0]) && !isOwningProvider(user, rows[0])) throw forbidden();
    await client.query('DELETE FROM queueless.waitlist WHERE id=$1', [id]);
    return { status: 200, json: { ok: true } };
  });
}

/* ---------- provider management (RBAC: own provider only) ---------- */

function requireOwningProvider(user, providerId) {
  if (user.role !== 'provider' || user.providerId !== providerId) throw forbidden();
}

async function updateSettings(req, providerId) {
  const user = await requireUser(req);
  requireOwningProvider(user, providerId);
  const b = body(req);
  const settings = {
    openTime: String(b.openTime ?? ''), closeTime: String(b.closeTime ?? ''),
    breakStart: String(b.breakStart ?? ''), breakEnd: String(b.breakEnd ?? ''),
    slotMin: Number(b.slotMin), daysOff: Array.isArray(b.daysOff) ? b.daysOff.map(Number) : [],
    delayMin: Math.max(0, Math.min(180, Number(b.delayMin) || 0)),
  };
  if (!isTime(settings.openTime) || !isTime(settings.closeTime) || toMin(settings.openTime) >= toMin(settings.closeTime)) {
    throw bad('invalid-hours');
  }
  if ((settings.breakStart && !isTime(settings.breakStart)) || (settings.breakEnd && !isTime(settings.breakEnd))) {
    throw bad('invalid-break');
  }
  if (![15, 20, 30, 45, 60].includes(settings.slotMin)) throw bad('invalid-slot-length');
  if (settings.daysOff.some((d) => d < 0 || d > 6)) throw bad('invalid-days-off');
  await query('UPDATE queueless.providers SET settings=$1 WHERE id=$2', [JSON.stringify(settings), providerId]);
  return { status: 200, json: { ok: true, settings } };
}

async function broadcastDelay(req, providerId) {
  const user = await requireUser(req);
  requireOwningProvider(user, providerId);
  const delayMin = Math.max(0, Math.min(180, Math.round(Number(body(req).delayMin) || 0)));
  return withTx(async (client) => {
    const provider = await providerRow(client, providerId, { lock: true });
    const settings = { ...provider.settings, delayMin };
    await client.query('UPDATE queueless.providers SET settings=$1 WHERE id=$2', [JSON.stringify(settings), providerId]);
    const { rows } = await client.query(
      `SELECT DISTINCT user_id FROM queueless.bookings
       WHERE provider_id=$1 AND date=$2 AND status IN ('confirmed','waiting','in-service') AND user_id IS NOT NULL`,
      [providerId, todayStr()],
    );
    for (const r of rows) {
      await notify(client, r.user_id, 'delay',
        `تنبيه تأخير من ${provider.name_ar}: حوالي ${delayMin} دقيقة إضافية اليوم.`,
        `Delay notice from ${provider.name_en}: about ${delayMin} extra minutes today.`);
    }
    return { status: 200, json: { ok: true, delayMin, notified: rows.length } };
  });
}

async function callNext(req, providerId) {
  const user = await requireUser(req);
  requireOwningProvider(user, providerId);
  const today = todayStr();
  return withTx(async (client) => {
    const provider = await providerRow(client, providerId, { lock: true });
    const { rows } = await client.query(
      `SELECT * FROM queueless.bookings WHERE provider_id=$1 AND date=$2 AND status IN ('confirmed','waiting','in-service')
       ORDER BY time, ticket`,
      [providerId, today],
    );
    const nextUp = rows.find((b) => b.status === 'waiting') ?? rows.find((b) => b.status === 'confirmed');
    for (const b of rows.filter((x) => x.status === 'in-service')) {
      await client.query("UPDATE queueless.bookings SET status='completed' WHERE id=$1", [b.id]);
      if (b.user_id) {
        await notify(client, b.user_id, 'completed',
          `اكتملت خدمة التذكرة ${b.ticket}. قيّم تجربتك من «تذاكري».`,
          `Ticket ${b.ticket} completed. Rate your visit from My tickets.`, b.id);
      }
    }
    if (!nextUp) return { status: 200, json: { ok: true, called: null } };
    await client.query("UPDATE queueless.bookings SET status='in-service' WHERE id=$1", [nextUp.id]);
    if (nextUp.user_id) {
      await notify(client, nextUp.user_id, 'called',
        `تمت مناداة التذكرة ${nextUp.ticket} في ${provider.name_ar}. دورك الآن — تفضّل.`,
        `Ticket ${nextUp.ticket} was called at ${provider.name_en}. It's your turn.`, nextUp.id);
    }
    return { status: 200, json: { ok: true, called: mapBooking({ ...nextUp, status: 'in-service' }, user) } };
  });
}

/* ---------- client no-show history (RBAC: own provider only) ---------- */

/**
 * Per-client attendance history derived from THIS provider's real
 * bookings only. Identity: the registered user id when the booking
 * has one, otherwise the guest's phone number (digits only, so
 * "0100-777-0001" and "01007770001" are the same guest). Counts cover
 * decided visits (no-show / completed / cancelled); a client is a
 * repeat no-show at >= REPEAT_NO_SHOW_THRESHOLD no-shows. `warnings`
 * flags today's still-active bookings whose client already has that
 * many PRIOR no-shows with this provider (strictly before that
 * booking's date+time, so a no-show later today never warns an
 * earlier booking, and the booking itself never counts).
 */
async function clientHistory(req, providerId) {
  const user = await requireUser(req);
  requireOwningProvider(user, providerId);
  const { rows } = await query(
    `SELECT id,user_id,customer_name,phone,date,time,status
     FROM queueless.bookings WHERE provider_id=$1
     ORDER BY date, time, created_at, id`,
    [providerId],
  );
  const identityOf = (b) => (b.user_id
    ? { key: `user:${b.user_id}`, kind: 'registered' }
    : { key: `phone:${String(b.phone).replace(/\D/g, '')}`, kind: 'guest' });
  const byClient = new Map();
  for (const b of rows) {
    const { key, kind } = identityOf(b);
    let entry = byClient.get(key);
    if (!entry) {
      entry = {
        // Opaque stable id for UI keys; never expose raw user ids.
        id: createHash('sha256').update(`${providerId}|${key}`).digest('hex').slice(0, 16),
        kind, customerName: b.customer_name, phone: b.phone,
        noShow: 0, completed: 0, cancelled: 0,
        lastNoShowDate: null, lastNoShowTime: null,
      };
      byClient.set(key, entry);
    }
    // Rows are chronological: the latest booking wins for display.
    entry.customerName = b.customer_name;
    entry.phone = b.phone;
    if (b.status === 'no-show') {
      entry.noShow += 1;
      entry.lastNoShowDate = b.date;
      entry.lastNoShowTime = b.time;
    } else if (b.status === 'completed') entry.completed += 1;
    else if (b.status === 'cancelled') entry.cancelled += 1;
  }
  const clients = [...byClient.values()]
    .filter((c) => c.noShow + c.completed + c.cancelled > 0)
    .map((c) => ({ ...c, repeatNoShow: c.noShow >= REPEAT_NO_SHOW_THRESHOLD }))
    .sort((x, y) => Number(y.repeatNoShow) - Number(x.repeatNoShow)
      || y.noShow - x.noShow
      || String(y.lastNoShowDate ?? '').localeCompare(String(x.lastNoShowDate ?? ''))
      || x.customerName.localeCompare(y.customerName));
  const today = todayStr();
  const warnings = [];
  for (const b of rows) {
    if (b.date !== today || !ACTIVE.includes(b.status)) continue;
    const { key } = identityOf(b);
    const prior = { noShow: 0, completed: 0, cancelled: 0, lastNoShowDate: null };
    for (const other of rows) {
      if (other.id === b.id || identityOf(other).key !== key) continue;
      if (`${other.date}T${other.time}` >= `${b.date}T${b.time}`) continue;
      if (other.status === 'no-show') { prior.noShow += 1; prior.lastNoShowDate = other.date; }
      else if (other.status === 'completed') prior.completed += 1;
      else if (other.status === 'cancelled') prior.cancelled += 1;
    }
    if (prior.noShow >= REPEAT_NO_SHOW_THRESHOLD) {
      warnings.push({ bookingId: b.id, ...prior, repeatNoShow: true });
    }
  }
  return {
    status: 200,
    json: {
      ok: true, providerId, threshold: REPEAT_NO_SHOW_THRESHOLD,
      clients, repeatClients: clients.filter((c) => c.repeatNoShow), warnings,
    },
  };
}

/* ---------- provider service catalog (RBAC: own provider only) ---------- */

const SERVICE_DURATION_MIN = 5;
const SERVICE_DURATION_MAX = 480; // 8 hours
const SERVICE_PRICE_MAX = 1000000;

function mapService(row) {
  return {
    id: row.id, nameAr: row.name_ar, nameEn: row.name_en,
    durationMin: row.duration_min, price: row.price,
    active: row.active !== false,
  };
}

/**
 * Validate a full catalog entry (create + edit share the shape).
 * Both names are required (schema has name_ar + name_en), duration
 * is whole minutes in [5, 480], price is a whole EGP amount >= 0.
 */
function validateServiceInput(req) {
  const b = body(req);
  const nameAr = typeof b.nameAr === 'string' ? b.nameAr.trim() : '';
  const nameEn = typeof b.nameEn === 'string' ? b.nameEn.trim() : '';
  if (nameAr.length < 2 || nameAr.length > 80) {
    throw bad('invalid-service-name-ar', 'Arabic service name must be 2-80 characters.');
  }
  if (nameEn.length < 2 || nameEn.length > 80) {
    throw bad('invalid-service-name-en', 'English service name must be 2-80 characters.');
  }
  const durationMin = typeof b.durationMin === 'boolean' ? NaN : Number(b.durationMin);
  if (!Number.isInteger(durationMin) || durationMin < SERVICE_DURATION_MIN || durationMin > SERVICE_DURATION_MAX) {
    throw bad('invalid-service-duration', `Duration must be a whole number of minutes between ${SERVICE_DURATION_MIN} and ${SERVICE_DURATION_MAX}.`);
  }
  const price = typeof b.price === 'boolean' ? NaN : Number(b.price);
  if (b.price === '' || b.price == null || !Number.isInteger(price) || price < 0 || price > SERVICE_PRICE_MAX) {
    throw bad('invalid-service-price', `Price must be a whole amount between 0 and ${SERVICE_PRICE_MAX} EGP.`);
  }
  return { nameAr, nameEn, durationMin, price };
}

async function createService(req, providerId) {
  const user = await requireUser(req);
  requireOwningProvider(user, providerId);
  const input = validateServiceInput(req);
  return withTx(async (client) => {
    await providerRow(client, providerId, { lock: true });
    const row = {
      id: `svc-${randomUUID().slice(0, 8)}`, provider_id: providerId,
      name_ar: input.nameAr, name_en: input.nameEn,
      duration_min: input.durationMin, price: input.price, active: true,
    };
    await client.query(
      `INSERT INTO queueless.services (provider_id,id,name_ar,name_en,duration_min,price,active)
       VALUES ($1,$2,$3,$4,$5,$6,true)`,
      [row.provider_id, row.id, row.name_ar, row.name_en, row.duration_min, row.price],
    );
    return { status: 201, json: { ok: true, service: mapService(row) } };
  });
}

async function updateService(req, providerId, serviceId) {
  const user = await requireUser(req);
  requireOwningProvider(user, providerId);
  const input = validateServiceInput(req);
  return withTx(async (client) => {
    const { rows } = await client.query(
      `UPDATE queueless.services SET name_ar=$1, name_en=$2, duration_min=$3, price=$4
       WHERE provider_id=$5 AND id=$6 RETURNING *`,
      [input.nameAr, input.nameEn, input.durationMin, input.price, providerId, serviceId],
    );
    if (!rows.length) throw notFound('service-not-found');
    return { status: 200, json: { ok: true, service: mapService(rows[0]) } };
  });
}

/**
 * Deactivate/reactivate (soft delete). Idempotent: repeating the
 * same transition returns the current row. Existing bookings keep
 * their stored duration and still display via the flagged row.
 */
async function setServiceActive(req, providerId, serviceId, active) {
  const user = await requireUser(req);
  requireOwningProvider(user, providerId);
  return withTx(async (client) => {
    const { rows } = await client.query(
      'UPDATE queueless.services SET active=$1 WHERE provider_id=$2 AND id=$3 RETURNING *',
      [active, providerId, serviceId],
    );
    if (!rows.length) throw notFound('service-not-found');
    return { status: 200, json: { ok: true, service: mapService(rows[0]) } };
  });
}

async function markNotificationsRead(req) {
  const user = await requireUser(req);
  await query('UPDATE queueless.notifications SET read=true WHERE user_id=$1 AND read=false', [user.id]);
  return { status: 200, json: { ok: true } };
}

/* ---------- router ---------- */

export async function handleApi(req, res) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  // Vercel rewrite passes the sub-path as ?path=...; direct calls use /api/...
  const rawPath = url.searchParams.get('path') ?? url.pathname.replace(/^\/api\/?/, '');
  const segments = rawPath.split('/').filter(Boolean).map(decodeURIComponent);
  const method = req.method ?? 'GET';
  const send = (status, json) => res.status(status).json(json);

  try {
    if (segments[0] === 'health' && method === 'GET') {
      const health = await dbHealth();
      return send(200, {
        ok: true, service: 'queueless-api', time: new Date().toISOString(),
        database: health.db, seeded: health.seeded,
        ...(health.providers !== undefined ? { providers: health.providers } : {}),
        ...(health.error ? { error: health.error } : {}),
        authSecretConfigured: authSecretConfigured(),
        mailProviderConfigured: mailProviderConfigured(),
      });
    }

    if (!databaseConfigured()) {
      return send(503, { ok: false, error: 'database-not-configured', message: 'DATABASE_URL is not set for this deployment yet.' });
    }
    await ensureDb();

    const [a, b, c, d, e] = segments;
    let result;
    if (a === 'auth' && b === 'register' && method === 'POST') result = await register(req);
    else if (a === 'auth' && b === 'login' && method === 'POST') result = await login(req);
    else if (a === 'auth' && b === 'logout' && method === 'POST') result = { status: 200, json: { ok: true } };
    else if (a === 'auth' && b === 'me' && method === 'GET') result = await me(req);
    else if (a === 'auth' && b === 'profile' && method === 'PUT') result = await updateProfile(req);
    else if (a === 'auth' && b === 'request-password-reset' && method === 'POST') result = await requestPasswordReset(req);
    else if (a === 'auth' && b === 'reset-password' && method === 'POST') result = await resetPassword(req);
    else if (a === 'auth' && b === 'verify-email' && method === 'POST') result = await verifyEmail(req);
    else if (a === 'auth' && b === 'resend-verification' && method === 'POST') result = await resendVerification(req);
    else if (a === 'state' && method === 'GET') result = await state(req);
    else if (a === 'stats' && method === 'GET') result = await stats(req, url);
    else if (a === 'providers' && !b && method === 'GET') result = { status: 200, json: { ok: true, providers: await loadProviders(null, url.searchParams.get('q') ?? '') } };
    else if (a === 'providers' && c === 'settings' && method === 'PUT') result = await updateSettings(req, b);
    else if (a === 'providers' && c === 'delay' && method === 'POST') result = await broadcastDelay(req, b);
    else if (a === 'providers' && c === 'call-next' && method === 'POST') result = await callNext(req, b);
    else if (a === 'providers' && c === 'client-history' && method === 'GET') result = await clientHistory(req, b);
    else if (a === 'providers' && c === 'services' && !d && method === 'POST') result = await createService(req, b);
    else if (a === 'providers' && c === 'services' && d && !e && method === 'PUT') result = await updateService(req, b, d);
    else if (a === 'providers' && c === 'services' && d && e === 'deactivate' && method === 'POST') result = await setServiceActive(req, b, d, false);
    else if (a === 'providers' && c === 'services' && d && e === 'reactivate' && method === 'POST') result = await setServiceActive(req, b, d, true);
    else if (a === 'bookings' && !b && method === 'POST') result = await createBooking(req);
    else if (a === 'bookings' && c === 'cancel' && method === 'POST') result = await cancelBooking(req, b);
    else if (a === 'bookings' && c === 'reschedule' && method === 'POST') result = await rescheduleBooking(req, b);
    else if (a === 'bookings' && c === 'checkin' && method === 'POST') result = await checkinBooking(req, b);
    else if (a === 'bookings' && c === 'rate' && method === 'POST') result = await rateBooking(req, b);
    else if (a === 'bookings' && c === 'status' && method === 'POST') result = await setBookingStatus(req, b);
    else if (a === 'waitlist' && !b && method === 'POST') result = await joinWaitlist(req);
    else if (a === 'waitlist' && b && method === 'DELETE') result = await leaveWaitlist(req, b);
    else if (a === 'notifications' && b === 'read' && method === 'POST') result = await markNotificationsRead(req);
    else throw notFound('route-not-found');

    return send(result.status, result.json);
  } catch (err) {
    if (err instanceof HttpError) return send(err.status, { ok: false, error: err.error, message: err.message });
    if (err?.code === 'DB_NOT_CONFIGURED') return send(503, { ok: false, error: 'database-not-configured' });
    console.error('[queueless-api]', err);
    return send(500, { ok: false, error: 'internal-error' });
  }
}
