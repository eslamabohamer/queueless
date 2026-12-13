/**
 * Server-side authentication primitives.
 * Passwords: scrypt (node:crypto) with per-user random salt.
 * Sessions: HS256 JWT signed with JWT_SECRET (or AUTH_SECRET).
 * The development fallback secret exists only so local runs work
 * out of the box — production must set JWT_SECRET.
 */
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const DEV_FALLBACK_SECRET = 'queueless-dev-only-secret-set-JWT_SECRET-in-production';

export function authSecretConfigured() {
  return Boolean(process.env.JWT_SECRET || process.env.AUTH_SECRET);
}

function secret() {
  const s = process.env.JWT_SECRET || process.env.AUTH_SECRET;
  if (!s && process.env.NODE_ENV === 'production') {
    console.warn('[queueless] JWT_SECRET is not set — using the development fallback secret. Set JWT_SECRET in production.');
  }
  return s || DEV_FALLBACK_SECRET;
}

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  const [scheme, salt, hash] = String(stored ?? '').split(':');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const candidate = scryptSync(String(password), salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');

export function signToken(user, ttlSec = 7 * 24 * 3600) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({
    sub: user.id, email: user.email, name: user.name, role: user.role,
    providerId: user.provider_id ?? user.providerId ?? null,
    // Session revocation: bumping users.token_version (password reset /
    // change) invalidates every JWT issued with an older version.
    tv: user.token_version ?? user.tokenVersion ?? 0,
    iat: now, exp: now + ttlSec,
  }));
  const sig = createHmac('sha256', secret()).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

export function verifyToken(token) {
  const parts = String(token ?? '').split('.');
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;
  const expected = createHmac('sha256', secret()).update(`${header}.${payload}`).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!claims.sub || (claims.exp && claims.exp < Math.floor(Date.now() / 1000))) return null;
    return claims;
  } catch {
    return null;
  }
}

/** Extract the authenticated user claims from the Authorization header, or null. */
export function authUser(req) {
  const header = req.headers?.authorization || req.headers?.Authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) return null;
  const claims = verifyToken(match[1].trim());
  if (!claims) return null;
  return {
    id: claims.sub, email: claims.email, name: claims.name, role: claims.role,
    providerId: claims.providerId ?? null,
    // JWTs issued before token_version existed carry no tv — treat as 0
    // so existing sessions are not locked out by the migration.
    tokenVersion: claims.tv ?? 0,
  };
}

/**
 * One-time email tokens (verification / password reset).
 * The raw token (32 random bytes, base64url) only ever travels in the
 * emailed link; the database stores its SHA-256 hash, so a database
 * leak does not hand out usable links.
 */
export function generateAuthToken() {
  return randomBytes(32).toString('base64url');
}

export function hashAuthToken(token) {
  return createHash('sha256').update(String(token ?? '')).digest('hex');
}

/** Stable non-reversible token for a phone number (unique-customer counting without leaking numbers). */
export function phoneToken(phone) {
  return `cust-${createHmac('sha256', secret()).update(String(phone)).digest('hex').slice(0, 12)}`;
}
