# QueueLess — Appointment & Queue Management

**Live demo:** https://queueless-snowy.vercel.app

> Stop standing in line. Booked. Numbered. Your turn is known.

QueueLess is a bilingual (**Arabic / English, full RTL**) appointment-booking and
live-queue system for **clinics and service centers** (dental, physiotherapy,
auto maintenance, phone repair). Customers book a slot, receive a **ticket
number**, and watch their **queue position** and **estimated wait** update live —
so they can wait anywhere instead of in a crowded room. Providers run the day
from a dashboard: call the next ticket, check people in, broadcast delays, and
tune working hours.

Built by [eslamabohamer](https://github.com/eslamabohamer) as a portfolio project.

## The problem

Clinics and service centers in the region still run on phone calls, paper
notebooks and physical queues. Customers don't know when their turn comes,
front desks double-book slots, and a single cancellation leaves an empty chair
while a waiting room overflows. Commercial systems (ClinicOne, WaitWell,
QMyTurn) solve this with live queues, wait estimates, auto-filled waitlists and
reminders — QueueLess implements that same core loop end-to-end.

## Features

### Core
- **Provider dashboard** — today's schedule table, call-next, check-in,
  complete, no-show, cancel.
- **Customer booking** — provider → service → day (7 days) → slot grid with
  free / booked / past states. Works as a **guest** or with the demo client account.
- **Daily schedule** per provider with status chips and queue position.
- **Queue tickets** — every booking gets a ticket (`C-104`), a live position,
  people-ahead count and a boarding-pass style ticket card.
- **Double-booking prevention** — overlap is rejected at write time in the
  domain logic *and* in the Node API (`409 slot-taken`), not just hidden in the UI.
  Longer services correctly block the slots they spill into; touching edges stay free.
- **Cancel & reschedule** — rescheduling keeps the ticket number and re-checks conflicts.
- **In-app notifications** — booked, cancelled, rescheduled, promoted, called,
  reminder and delay events in a drawer with unread badge.
- **Statistics** — totals, today, completed/cancelled/no-shows, unique customers,
  demo revenue, completion rate, average rating, peak-hours chart, per-provider filter.
- **Arabic ⇄ English** with real RTL/LTR flipping (`dir` + logical CSS properties),
  persisted across visits.

### Extra features (from competitor research)
1. **Estimated wait time** — computed from the service durations ahead of you
   plus the provider's live delay notice (the QMyTurn/WaitWell model).
2. **Smart waitlist with auto-promotion** — join the waitlist for a full slot;
   when someone cancels, the earliest waiter is automatically promoted to a
   confirmed booking and notified.
3. **Reminders + delay broadcasts** — opt-in reminder 2 hours before the
   appointment, and providers can broadcast a delay (minutes) to the whole queue,
   which immediately feeds the wait estimate.
4. **Post-service ratings** — customers rate completed visits; averages feed statistics.
5. **Configurable working hours** — open/close, break window, slot length and
   weekly days off per provider, applied to the booking grid instantly.
6. **Check-in flow** — confirmed → checked-in (waiting) → in-service → completed,
   with a live "now serving" departure board on the home page.

## Demo accounts

| Role | Email | Password |
| --- | --- | --- |
| Provider | `provider@queueless.demo` | `demo1234` |
| Client | `client@queueless.demo` | `demo1234` |

Booking also works as a guest with no account. The provider login form is
pre-filled — just press sign in.

## Tech stack

- **React 19 + TypeScript + Vite** — SPA, no UI framework; hand-built design
  system ("boarding-pass ticket" identity: warm paper, deep-teal ink, signal
  coral, amber departure-board numbers, perforated ticket stubs).
- **Node.js serverless API** in `api/` (Vercel Functions): `GET /api/providers`,
  `POST /api/book` (server-side double-booking guard), `GET /api/health`.
- **Pure domain logic** in `src/lib/logic.ts` — slots, overlap, queue order,
  waitlist promotion, wait estimation and stats are framework-free and unit-tested.
- **localStorage persistence** — bookings, waitlist, notifications, settings and
  language survive reloads, so the whole loop works in the live demo.
- **Accessibility** — skip link, labelled controls, `aria-pressed`/`aria-current`,
  live regions for feedback, visible focus, `prefers-reduced-motion`, WCAG-AA
  text contrast. Responsive from mobile to desktop.

## Run locally

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # type-check + production build
npm test         # Vitest unit tests (domain logic)
npm run verify   # post-build SEO/a11y/API verification script
```

## Tests

- **Unit tests** (`tests/logic.test.ts`, Vitest): slot generation with breaks and
  days off, overlap math, double-booking rejection (same slot + spill-over),
  cancel→waitlist auto-promotion order, reschedule conflict re-check, queue
  ordering, position & wait estimation (incl. delay), call-next, check-in,
  statistics, rating clamping, form validation, AR/EN dictionary parity.
- **Verification script** (`scripts/verify.mjs`): SEO/Open-Graph tags, RTL
  defaults, accessibility markers, feature wiring, and the API handlers
  exercised directly (201 booking, **409 on overlap**, 400/405 handling).

## Demo data notice

⚠️ **All data is fictional.** Provider names, customer names, phone numbers
(`0100-000-xxxx` pattern), prices and ratings were invented for display.
Bookings you create are stored only in your browser's localStorage; the API's
in-memory store resets per serverless instance. Nothing here is a real clinic
or a real appointment.

## Roadmap

- Real database (Postgres) with a transactional overlap constraint + auth (JWT/OAuth)
- SMS/WhatsApp reminders and "your turn is near" messages
- Multi-branch / multi-staff calendars with rooms and buffer times
- Waiting-room TV display mode and QR check-in
- Payments/deposits to cut no-shows, and no-show analytics per customer
- PWA offline ticket wallet

## License

MIT — portfolio/demo project.
