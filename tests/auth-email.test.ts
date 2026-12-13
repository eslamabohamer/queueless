/**
 * Email verification + password reset (pg-mem, real handlers).
 * No mail provider is configured, so messages must land in
 * email_outbox as 'queued-no-provider' — the tests read the raw
 * token back out of the outbox link exactly like a user would
 * from their inbox, and assert only its SHA-256 hash is stored.
 */
// @ts-expect-error plain JS modules
import { setPoolForTests } from '../api/_lib/db.js';
// @ts-expect-error plain JS modules
import { handleApi } from '../api/_lib/handlers.js';
// @ts-expect-error plain JS modules
import { mailProviderConfigured, sendMail } from '../api/_lib/mailer.js';
import { newDb } from 'pg-mem';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

interface Res { code: number; body: any }
async function call(method: string, path: string, body?: unknown, token?: string): Promise<Res> {
  const res: Res = { code: 0, body: null };
  const req = {
    method,
    url: `/api/${path}`,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: body ?? {},
  };
  const mockRes = {
    status(code: number) { res.code = code; return this; },
    json(payload: unknown) { res.body = payload; return this; },
  };
  await handleApi(req, mockRes);
  return res;
}

let pool: any;
const seenTokens = new Set<string>();

/** Latest emailed token for an address, read from the outbox link. */
async function emailedToken(email: string, param: 'verify_token' | 'reset_token'): Promise<string> {
  const { rows } = await pool.query(
    'SELECT body FROM queueless.email_outbox WHERE to_email=$1', [email],
  );
  const found: string[] = [];
  for (const r of rows) {
    const m = new RegExp(`${param}=([A-Za-z0-9_-]+)`).exec(r.body);
    if (m) found.push(decodeURIComponent(m[1]));
  }
  const fresh = found.filter((t) => !seenTokens.has(t));
  const token = fresh[fresh.length - 1] ?? found[found.length - 1];
  if (!token) throw new Error(`no ${param} emailed to ${email}`);
  seenTokens.add(token);
  return token;
}

async function tokenRow(email: string, purpose: string) {
  const { rows } = await pool.query(
    `SELECT t.* FROM queueless.auth_tokens t JOIN queueless.users u ON u.id=t.user_id
     WHERE u.email=$1 AND t.purpose=$2 ORDER BY t.created_at DESC`,
    [email, purpose],
  );
  return rows[0];
}

// No @types/node in this project — reach process.env via globalThis
// and hash with WebCrypto (available in Node's test runtime).
const env = (globalThis as any).process.env as Record<string, string | undefined>;
async function sha256(s: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

beforeAll(async () => {
  delete env.RESEND_API_KEY;
  delete env.MAIL_FROM;
  const db = newDb();
  const { Pool } = db.adapters.createPg();
  pool = new Pool();
  setPoolForTests(pool);
});

afterAll(() => {
  delete env.RESEND_API_KEY;
  delete env.MAIL_FROM;
  vi.unstubAllGlobals();
});

describe('email verification', () => {
  it('health reports no mail provider configured', async () => {
    const res = await call('GET', 'health');
    expect(res.code).toBe(200);
    expect(res.body.mailProviderConfigured).toBe(false);
  });

  it('seeded demo accounts are pre-verified and can log in', async () => {
    const res = await call('POST', 'auth/login', { email: 'client@queueless.demo', password: 'demo1234' });
    expect(res.code).toBe(200);
    expect(res.body.user.emailVerified).toBe(true);
  });

  it('registration issues a hashed 24h token and queues mail in the outbox (no provider)', async () => {
    const res = await call('POST', 'auth/register', {
      email: 'verify@example.com', password: 'secret123', name: 'Verify Me', role: 'client',
    });
    expect(res.code).toBe(201);
    expect(res.body.user.emailVerified).toBe(false);
    expect(res.body.verificationEmail).toBe('queued-no-provider');

    // Login is not hard-blocked while unverified.
    const login = await call('POST', 'auth/login', { email: 'verify@example.com', password: 'secret123' });
    expect(login.code).toBe(200);
    expect(login.body.user.emailVerified).toBe(false);

    const { rows: outbox } = await pool.query(
      'SELECT * FROM queueless.email_outbox WHERE to_email=$1', ['verify@example.com'],
    );
    expect(outbox).toHaveLength(1);
    expect(outbox[0].status).toBe('queued-no-provider');

    const raw = await emailedToken('verify@example.com', 'verify_token');
    expect(raw).toMatch(/^[A-Za-z0-9_-]{43,}$/); // 32 random bytes, base64url
    const row = await tokenRow('verify@example.com', 'verify');
    expect(row.token_hash).toBe(await sha256(raw));
    expect(row.token_hash).not.toBe(raw);
    expect(Number(row.expires_at) - Number(row.created_at)).toBe(24 * 3600_000);
    expect(row.used_at).toBeNull();
  });

  it('verify marks the email verified, is single-use, rejects wrong tokens', async () => {
    expect((await call('POST', 'auth/verify-email', { token: 'x'.repeat(43) })).code).toBe(400);
    const raw = [...seenTokens].at(-1)!;
    const ok = await call('POST', 'auth/verify-email', { token: raw });
    expect(ok.code).toBe(200);
    expect(ok.body.emailVerified).toBe(true);

    const login = await call('POST', 'auth/login', { email: 'verify@example.com', password: 'secret123' });
    const me = await call('GET', 'auth/me', undefined, login.body.token);
    expect(me.body.user.emailVerified).toBe(true);

    expect((await call('POST', 'auth/verify-email', { token: raw })).code).toBe(400);
  });

  it('resend requires auth, invalidates the previous token, and is a no-op once verified', async () => {
    const reg = await call('POST', 'auth/register', {
      email: 'resend@example.com', password: 'secret123', name: 'Resend Me', role: 'client',
    });
    const first = await emailedToken('resend@example.com', 'verify_token');

    expect((await call('POST', 'auth/resend-verification', {})).code).toBe(401);

    const resend = await call('POST', 'auth/resend-verification', {}, reg.body.token);
    expect(resend.code).toBe(200);
    expect(resend.body.verificationEmail).toBe('queued-no-provider');
    const second = await emailedToken('resend@example.com', 'verify_token');
    expect(second).not.toBe(first);

    expect((await call('POST', 'auth/verify-email', { token: first })).code).toBe(400);
    expect((await call('POST', 'auth/verify-email', { token: second })).code).toBe(200);

    const again = await call('POST', 'auth/resend-verification', {}, reg.body.token);
    expect(again.code).toBe(200);
    expect(again.body.alreadyVerified).toBe(true);
  });
});

describe('password reset', () => {
  it('request is enumeration-safe and only emails real accounts', async () => {
    await call('POST', 'auth/register', {
      email: 'reset@example.com', password: 'oldpass123', name: 'Reset Me', role: 'client',
    });
    const existing = await call('POST', 'auth/request-password-reset', { email: 'reset@example.com' });
    const ghost = await call('POST', 'auth/request-password-reset', { email: 'ghost@example.com' });
    const malformed = await call('POST', 'auth/request-password-reset', { email: 'not-an-email' });
    expect(existing.code).toBe(200);
    expect(ghost).toEqual(existing);
    expect(malformed).toEqual(existing);

    const { rows: ghostMail } = await pool.query(
      'SELECT * FROM queueless.email_outbox WHERE to_email=$1', ['ghost@example.com'],
    );
    expect(ghostMail).toHaveLength(0);

    const raw = await emailedToken('reset@example.com', 'reset_token');
    const row = await tokenRow('reset@example.com', 'reset');
    expect(row.token_hash).toBe(await sha256(raw));
    expect(Number(row.expires_at) - Number(row.created_at)).toBe(3600_000);
  });

  it('reset changes the password, revokes old sessions, and is single-use', async () => {
    const before = await call('POST', 'auth/login', { email: 'reset@example.com', password: 'oldpass123' });
    expect(before.code).toBe(200);
    const raw = [...seenTokens].at(-1)!;

    expect((await call('POST', 'auth/reset-password', { token: 'y'.repeat(43), newPassword: 'newpass123' })).code).toBe(400);
    // Weak password is rejected without consuming the token.
    expect((await call('POST', 'auth/reset-password', { token: raw, newPassword: '123' })).code).toBe(400);

    const ok = await call('POST', 'auth/reset-password', { token: raw, newPassword: 'newpass123' });
    expect(ok.code).toBe(200);
    expect((await call('POST', 'auth/reset-password', { token: raw, newPassword: 'another123' })).code).toBe(400);

    expect((await call('POST', 'auth/login', { email: 'reset@example.com', password: 'oldpass123' })).code).toBe(401);
    const after = await call('POST', 'auth/login', { email: 'reset@example.com', password: 'newpass123' });
    expect(after.code).toBe(200);
    // Reset link proved mailbox ownership.
    expect(after.body.user.emailVerified).toBe(true);

    // The pre-reset JWT is revoked.
    expect((await call('GET', 'auth/me', undefined, before.body.token)).code).toBe(401);
    expect((await call('GET', 'auth/me', undefined, after.body.token)).code).toBe(200);
  });

  it('a new request invalidates the previous token; expired tokens are rejected', async () => {
    await call('POST', 'auth/register', {
      email: 'expire@example.com', password: 'oldpass123', name: 'Expire Me', role: 'client',
    });
    await call('POST', 'auth/request-password-reset', { email: 'expire@example.com' });
    const first = await emailedToken('expire@example.com', 'reset_token');
    await call('POST', 'auth/request-password-reset', { email: 'expire@example.com' });
    const second = await emailedToken('expire@example.com', 'reset_token');
    expect(second).not.toBe(first);
    expect((await call('POST', 'auth/reset-password', { token: first, newPassword: 'newpass123' })).code).toBe(400);

    await pool.query(
      'UPDATE queueless.auth_tokens SET expires_at=$1 WHERE token_hash=$2',
      [Date.now() - 1000, await sha256(second)],
    );
    expect((await call('POST', 'auth/reset-password', { token: second, newPassword: 'newpass123' })).code).toBe(400);

    await call('POST', 'auth/request-password-reset', { email: 'expire@example.com' });
    const third = await emailedToken('expire@example.com', 'reset_token');
    expect((await call('POST', 'auth/reset-password', { token: third, newPassword: 'newpass123' })).code).toBe(200);
  });
});

describe('rate limiting and APP_URL links', () => {
  it('caps reset emails at 5 per 15 minutes and builds links from APP_URL', async () => {
    env.APP_URL = 'https://app.example/';
    try {
      await call('POST', 'auth/register', {
        email: 'rate@example.com', password: 'oldpass123', name: 'Rate Me', role: 'client',
      });
      for (let i = 0; i < 5; i++) {
        expect((await call('POST', 'auth/request-password-reset', { email: 'rate@example.com' })).code).toBe(200);
      }
      expect((await call('POST', 'auth/request-password-reset', { email: 'rate@example.com' })).code).toBe(429);
      const { rows: all } = await pool.query(
        "SELECT body FROM queueless.email_outbox WHERE to_email='rate@example.com'",
      );
      const rows = all.filter((r: any) => r.body.includes('reset_token='));
      expect(rows.length).toBeGreaterThan(0);
      expect(rows[0].body).toContain('https://app.example/?reset_token=');
    } finally {
      delete env.APP_URL;
    }
  });
});

describe('mailer provider path', () => {
  it('sends via Resend only when configured; provider failure queues honestly', async () => {
    env.RESEND_API_KEY = 'test-key-not-real';
    env.MAIL_FROM = 'QueueLess <no-reply@example.com>';
    expect(mailProviderConfigured()).toBe(true);
    expect((await call('GET', 'health')).body.mailProviderConfigured).toBe(true);

    const fetchOk = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fetchOk);
    const before = (await pool.query('SELECT count(*)::int AS n FROM queueless.email_outbox')).rows[0].n;
    const sent = await sendMail({ to: 'someone@example.com', subject: 'Hi', body: 'link' });
    expect(sent).toMatchObject({ delivered: true, queued: false, status: 'sent' });
    expect(fetchOk).toHaveBeenCalledWith(
      'https://api.resend.com/emails',
      expect.objectContaining({ method: 'POST' }),
    );
    const after = (await pool.query('SELECT count(*)::int AS n FROM queueless.email_outbox')).rows[0].n;
    expect(after).toBe(before);

    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500 })));
    const queued = await sendMail({ to: 'someone@example.com', subject: 'Hi', body: 'link' });
    expect(queued).toMatchObject({ delivered: false, queued: true, status: 'queued-provider-error' });
    const { rows } = await pool.query(
      "SELECT * FROM queueless.email_outbox WHERE status='queued-provider-error'",
    );
    expect(rows).toHaveLength(1);

    delete env.RESEND_API_KEY;
    delete env.MAIL_FROM;
    vi.unstubAllGlobals();
    expect(mailProviderConfigured()).toBe(false);
  });
});
