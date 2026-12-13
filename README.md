# QueueLess — Appointment & Queue Management

**Live:** https://queueless-snowy.vercel.app

> Stop standing in line. Booked. Numbered. Your turn is known.

QueueLess is a bilingual (**Arabic / English, full RTL**) appointment-booking and
live-queue system for **clinics and service centers** (dental, physiotherapy,
auto maintenance, phone repair). Customers register, book a slot, receive a
**ticket number**, and watch their **queue position** and **estimated wait**
update live — so they can wait anywhere instead of in a crowded room. Providers
run the day from a dashboard: call the next ticket, check people in, broadcast
delays, and tune working hours.

This is a **real, database-backed product**: accounts, bookings, waitlists,
notifications and provider settings live in **PostgreSQL** (Neon on Vercel)
behind a Node.js API, so everything persists across reloads and devices.
Built by [eslamabohamer](https://github.com/eslamabohamer).

## Demo accounts

Seeded in the database — or register your own real account (client or provider)
from the sign-in screen. Registering as a provider creates your own bookable
listing with a dashboard.

| Role | Email | Password | Manages |
| --- | --- | --- | --- |
| Provider | `provider@queueless.demo` | `demo1234` | Al-Noor Dental Clinic |
| Client | `client@queueless.demo` | `demo1234` | Own bookings + visit history |

## Features

- **Real auth + RBAC** — register / sign in / sign out; passwords hashed with
  scrypt (`node:crypto`), sessions are HS256 JWTs. Clients book and manage
  only their own tickets; providers manage **only their own** schedule
  (settings, delay, call-next, complete/no-show) — enforced in the API (403).
- **Email verification + password reset** — registration emails a
  verification link (24 h, single-use); login is not blocked while
  unverified, the UI shows a banner with a resend button instead.
  "Forgot your password?" emails a reset link (1 h, single-use) with an
  enumeration-safe response (identical whether or not the email exists).
  Tokens are 32 random bytes, stored only as SHA-256 hashes, and issuing
  a new one invalidates the previous; resetting (or changing) the
  password revokes every existing session (`token_version`). Seeded demo
  accounts — and any account that predates this feature — are
  pre-verified. Mail goes through the **Resend** HTTP API when
  `RESEND_API_KEY` + `MAIL_FROM` are set; **without a mail provider
  nothing is claimed sent** — messages queue in the `email_outbox` table
  with status `queued-no-provider` (provider failures queue as
  `queued-provider-error`), and the UI says so honestly.
- **Customer booking** — provider → service → day (7 days) → slot grid with
  free / booked / past states, saved to PostgreSQL.
- **Double-booking prevention in the database** — booking runs in a
  transaction that locks the provider row and re-checks overlap, backstopped
  by a partial unique index on active `(provider, date, time)`; conflicts
  return **409 slot-taken**. Longer services block the slots they spill into;
  touching edges stay free.
- **Queue tickets** — every booking gets a ticket (`C-104`), a live position,
  people-ahead count, estimated wait (service durations ahead + announced
  delay) and a boarding-pass style ticket card.
- **Cancel & reschedule** — rescheduling keeps the ticket number and
  re-checks conflicts server-side.
- **Smart waitlist** — join the waitlist for a full slot; when someone
  cancels, the earliest waiter is auto-promoted to a confirmed booking and
  notified (server-side, in the same transaction).
- **Check-in flow** — confirmed → checked-in (waiting) → in-service →
  completed, with a live "now serving" departure board on the home page.
- **Provider dashboard** — today's schedule table, call-next, check-in,
  complete, no-show, cancel, delay broadcast, working-hours/days-off
  settings, plus **CSV export + print** of the day sheet (UTF-8 BOM so
  Arabic opens cleanly in Excel, RFC 4180 escaping, formula-injection guard).
- **Service catalog management** — providers add/edit/deactivate/
  reactivate **their own** services from the dashboard (Arabic + English
  name, duration 5-480 min, whole-EGP price >= 0; validated server-side,
  other providers get 403). Deactivation is a soft delete (`active`
  flag, idempotent migration): the service disappears from the home
  page and booking flow and the API rejects new bookings/waitlist
  entries for it (`400 service-inactive`, no waitlist promotion), while
  existing bookings keep working (check-in/reschedule, stored duration)
  and history/tickets/CSV/stats still resolve its name and price.
  Reactivating makes it bookable again; editing duration/price applies
  to new bookings immediately.
- **Client no-show history + repeat-no-show warning** — the provider
  dashboard derives per-client attendance from **that provider's own
  bookings only** (no-show / completed / cancelled counts + last
  no-show date). Registered clients are matched by account (phone
  changes don't split them), guests by phone number (formatting
  variants merge). At **2 or more prior no-shows** with that provider,
  the client is listed in a client-history section and their booking
  in today's schedule carries a ⚠️ repeat-no-show warning badge with
  the prior count. Owning provider only: guests get 401, clients and
  other providers 403, and another provider's clients never appear.
- **Visit history + one-tap rebooking** — upcoming vs past visits, rebook
  the same service on the nearest available day.
- **Add to calendar (.ics)** — RFC 5545 file per upcoming booking (escaped
  text, 75-octet folding that never splits Arabic, stable UID).
- **In-app notifications** — booked, cancelled, rescheduled, promoted,
  called, reminder (2 h before) and delay events, stored per user.
- **Statistics from the database** — totals, today, completed/cancelled/
  no-shows, unique customers, completed-service revenue, completion rate,
  average rating, peak-hours chart, per-provider filter (`GET /api/stats`).
- **Privacy** — guests and other clients see the queue board with names and
  phones masked; full details only for the booking owner and its provider.
- **Arabic ⇄ English** with real RTL/LTR flipping (`dir` + logical CSS).
- **Server-side provider search** (`GET /api/providers?q=`, AR/EN name, kind
  and area), **shareable booking links** (`#/provider/<id>` + copy button),
  **profile settings** (name, phone, password change with current-password
  check), **cancel confirmation**, empty/loading/error states, and a
  best-effort **login rate limit** (10 attempts / 10 min per email+IP).

## Architecture

- **React 19 + TypeScript + Vite** SPA; hand-built design system
  ("boarding-pass ticket" identity). localStorage holds only the session
  token and language preference.
- **Node.js serverless API** (`api/`, Vercel Functions) using **`pg`**:
  - `GET /api/health` — DB connection + seed status +
    `mailProviderConfigured` (booleans only, no secrets)
  - `POST /api/auth/register|login|logout`, `GET /api/auth/me`,
    `PUT /api/auth/profile`
  - `POST /api/auth/request-password-reset` (enumeration-safe),
    `POST /api/auth/reset-password`, `POST /api/auth/verify-email`,
    `POST /api/auth/resend-verification` (signed-in, rate-limited)
  - `GET /api/state` — providers, bookings (masked), waitlist, notifications
  - `GET /api/stats?providerId=`
  - `POST /api/bookings`, `POST /api/bookings/:id/cancel|reschedule|checkin|rate|status`
  - `POST /api/waitlist`, `DELETE /api/waitlist/:id`
  - `PUT /api/providers/:id/settings`, `POST /api/providers/:id/delay|call-next`
  - `GET /api/providers/:id/client-history` — per-client no-show/
    completed/cancelled counts, repeat list (threshold 2) and today's
    repeat-no-show warnings (owning provider only)
  - `POST /api/providers/:id/services`, `PUT /api/providers/:id/services/:serviceId`,
    `POST /api/providers/:id/services/:serviceId/deactivate|reactivate`
    (owning provider only)
  - `POST /api/notifications/read`
- **PostgreSQL** via `DATABASE_URL`, in a dedicated **`queueless` schema**
  (safe to share one database across projects). Schema is created
  idempotently on first request and seeded exactly once (providers,
  services, demo accounts, sample bookings) guarded by a meta flag.
- **Pure domain logic** in `src/lib/logic.ts` — slots, overlap, queue order,
  wait estimation, CSV/ICS builders — unit-tested in isolation.

### Environment variables

| Variable | Required | Notes |
| --- | --- | --- |
| `DATABASE_URL` | yes | PostgreSQL connection string (Neon). Without it the API returns `503 database-not-configured` and `/api/health` says so. |
| `JWT_SECRET` | recommended | Signs session JWTs. A clearly-labelled development fallback is used when unset — set a real secret in production. |
| `RESEND_API_KEY` | optional | Enables real email delivery via the Resend HTTP API (together with `MAIL_FROM`). |
| `MAIL_FROM` | optional | Sender for verification/reset emails, e.g. `QueueLess <no-reply@yourdomain>`. |
| `APP_URL` | optional | Public base URL used to build links in emails (`APP_URL/?verify_token=…`, `APP_URL/?reset_token=…`). Falls back to the request host. |

Without `RESEND_API_KEY` + `MAIL_FROM`, verification and reset messages
are **not sent** — they are queued in `queueless.email_outbox`
(`queued-no-provider`) so the flow stays inspectable, and
`/api/health` reports `mailProviderConfigured: false`. See
`.env.example` for placeholders.

## Run locally

```bash
npm install
DATABASE_URL=postgres://… JWT_SECRET=… npx vercel dev   # SPA + API
npm run build    # type-check + production build
npm test         # Vitest: domain unit tests + API integration tests (pg-mem)
npm run verify   # post-build SEO/a11y/API verification script
```

## Tests

84 Vitest tests (47 unit + 27 API integration + 10 email-auth) plus a
101-check verification script — all passing.

- **Unit tests** (`tests/logic.test.ts`): slots/breaks/days-off, overlap math,
  double-booking rejection, cancel→waitlist promotion, reschedule conflicts,
  queue ordering/position/wait estimation, statistics, CSV export (BOM, CRLF,
  escaping, formula-injection guard), visit history + rebooking, .ics export
  (RFC 5545, folding, escaping, gating), repeat-no-show threshold
  (>=2) + client-history labels, AR/EN dictionary parity.
- **API integration tests** (`tests/api.test.ts`, in-memory PostgreSQL via
  pg-mem running the real handlers): schema+seed, register/login/JWT,
  duplicate-email 409, booking persistence across re-reads, double-booking
  **409** (same slot + spill-over), waitlist promotion on cancel, reschedule
  conflict 409, RBAC (client cannot manage a schedule; provider cannot
  manage another provider; cannot cancel others' bookings), call-next,
  stats, provider registration creating a listing, service catalog
  create/edit/deactivate/reactivate (persistence, new-duration booking,
  validation codes + boundaries, guest 401 / client + other-provider
  403 / unknown 404, deactivated service not bookable or waitlistable
  while its existing booking reschedules and checks in), client
  no-show history (registered-by-account vs guest-by-phone merging,
  counts + last no-show date, threshold boundary 1 vs 2, today's
  warning, guest 401 / client + other-provider 403, cross-provider
  isolation with the same client at two providers).
- **Email auth tests** (`tests/auth-email.test.ts`, pg-mem): token
  hashing at rest (SHA-256, ≥32 random bytes), 24 h verify / 1 h reset
  expiry, single-use, previous-token invalidation, enumeration-safe
  reset requests, reset changes the password and revokes old JWTs,
  verify marks the account verified, seeded accounts pre-verified,
  outbox fallback without a provider, and the Resend path (stubbed
  fetch: sent vs `queued-provider-error`).
- **Verification script** (`scripts/verify.mjs`): SEO/RTL/a11y markers,
  feature wiring, and the API exercised end-to-end (health, login, 201,
  409, 401, 403), client-history RBAC + repeat-no-show warning.

## Roadmap (ordered — from the portfolio professionalism plan)

Done in this release: real auth + role dashboards, in-app notifications,
reminders, self-reschedule, smart waitlist, multi-duration services,
occupancy/peak/satisfaction reports, server-side search, profile settings,
shareable provider links, cancel confirmations, empty/loading/error states,
CSV/print export, login rate limiting, email verification + password
reset (Resend when configured, honest `email_outbox` queue otherwise),
provider service catalog management (add/edit/deactivate/reactivate),
client no-show history + repeat-no-show warning (threshold 2).

Next, in order:
1. **Email notifications for key events** (booking, promotion, delay) on
   top of the verification/reset mailer — needs a mail provider
   configured in production.
2. **Provider logo/photo upload** with preview + limits (service
   catalog management shipped; see Features).
3. **Weekly staff calendar**, multi-branch / multi-staff with rooms and
   buffer times.
4. **Guest booking** via shareable provider pages (today booking requires an
   account so tickets have an owner for cancel/reschedule/privacy).
5. **Deposit payments + cancellation policies** (demo checkout first).
6. **SMS/WhatsApp reminders** and "your turn is near" messages.
7. **Dark mode**, keyboard shortcuts, activity/audit log, stronger rate
   limiting (shared store), PWA offline ticket wallet, waiting-room TV
   display + QR check-in.

## License

MIT.
