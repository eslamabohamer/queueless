/**
 * Transactional email (verification + password-reset links).
 *
 * Delivery is real only when a provider is configured:
 *   RESEND_API_KEY + MAIL_FROM  -> sent via the Resend HTTP API.
 * Otherwise the message is written to queueless.email_outbox with
 * status 'queued-no-provider' and reported as queued — the API and
 * UI never claim an email was sent when no provider exists.
 * APP_URL is the public base URL used to build links in emails;
 * without it the request's own host is used.
 *
 * Logs carry status only — never the token/link or message body.
 */
import { randomUUID } from 'node:crypto';
import { query } from './db.js';

export function mailProviderConfigured() {
  return Boolean(process.env.RESEND_API_KEY && process.env.MAIL_FROM);
}

/** Absolute link back into the SPA, e.g. https://app.example/?reset_token=… */
export function appLink(req, param, token) {
  let base = String(process.env.APP_URL ?? '').trim().replace(/\/+$/, '');
  if (!base) {
    const host = req?.headers?.['x-forwarded-host'] || req?.headers?.host;
    if (host) {
      const proto = String(req?.headers?.['x-forwarded-proto'] ?? 'https').split(',')[0].trim() || 'https';
      base = `${proto}://${host}`;
    }
  }
  return `${base}/?${param}=${encodeURIComponent(token)}`;
}

async function queueInOutbox(client, { to, subject, body }, status) {
  const q = client ? client.query.bind(client) : query;
  const id = randomUUID();
  await q(
    `INSERT INTO queueless.email_outbox (id,to_email,subject,body,status,created_at)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [id, to, subject, body, status, Date.now()],
  );
  console.log(`[queueless-mail] ${status} (outbox ${id})`);
  return { delivered: false, queued: true, status, outboxId: id };
}

/**
 * Send one email, or queue it in the outbox when no provider is
 * configured (or the provider call fails). Pass the transaction
 * client when the caller is inside withTx so the outbox row commits
 * atomically with the token that the message carries.
 * Returns { delivered, queued, status } — status is 'sent' only when
 * the provider accepted the message.
 */
export async function sendMail({ to, subject, body }, client = null) {
  if (!mailProviderConfigured()) {
    return queueInOutbox(client, { to, subject, body }, 'queued-no-provider');
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from: process.env.MAIL_FROM, to: [to], subject, text: body }),
    });
    if (!res.ok) throw new Error(`resend-http-${res.status}`);
    console.log('[queueless-mail] sent via resend');
    return { delivered: true, queued: false, status: 'sent' };
  } catch (err) {
    // Provider failure must not lose the link or break registration /
    // reset — queue it for inspection/retry and report honestly.
    console.warn(`[queueless-mail] provider-error (${String(err?.message ?? err).slice(0, 80)}) — queueing in outbox`);
    return queueInOutbox(client, { to, subject, body }, 'queued-provider-error');
  }
}
