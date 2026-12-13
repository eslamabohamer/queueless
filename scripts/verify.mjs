/**
 * Post-build verification: SEO tags, accessibility markers,
 * bilingual/RTL wiring, API handlers and double-booking at the
 * HTTP layer. Run after `npm run build`:  npm run verify
 */
import { readFileSync, existsSync } from 'node:fs';

let pass = 0, fail = 0;
const check = (name, cond) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ FAIL: ${name}`); }
};

const html = readFileSync('dist/index.html', 'utf8');
const src = readFileSync('src/App.tsx', 'utf8');
const css = readFileSync('src/styles.css', 'utf8');
const logic = readFileSync('src/lib/logic.ts', 'utf8');
const i18n = readFileSync('src/lib/i18n.ts', 'utf8');
const apiClient = readFileSync('src/lib/api.ts', 'utf8');

console.log('SEO & document');
check('title present', /<title>QueueLess.+<\/title>/.test(html));
check('meta description', html.includes('name="description"'));
check('Open Graph tags', html.includes('og:title') && html.includes('og:description'));
check('lang=ar dir=rtl default', html.includes('lang="ar"') && html.includes('dir="rtl"'));
check('viewport meta', html.includes('name="viewport"'));
check('favicon', html.includes('rel="icon"'));

console.log('Accessibility');
check('skip-to-content link', src.includes('skip') && src.includes('#main'));
check('aria labels on interactive controls', (src.match(/aria-label/g) ?? []).length >= 10);
check('aria-pressed on slots/stars', src.includes('aria-pressed'));
check('aria-current on nav', src.includes('aria-current'));
check('role=alert/status for feedback', src.includes('role="alert"') && src.includes('role="status"'));
check('labels bound with htmlFor', (src.match(/htmlFor=/g) ?? []).length >= 12);
check('visible focus style', css.includes(':focus-visible'));
check('reduced-motion support', css.includes('prefers-reduced-motion'));
check('logical properties for RTL', css.includes('inset-inline') && css.includes('border-inline-start'));

console.log('Bilingual / RTL wiring');
check('dir flips with language', src.includes("document.documentElement.dir"));
check('lang attribute flips', src.includes('document.documentElement.lang'));
check('language persisted', src.includes('queueless-lang'));

console.log('Features wired in UI');
for (const [name, needle] of [
  ['booking form', 'confirmBooking'], ['waitlist join', 'api.joinWaitlist'],
  ['check-in', 'checkIn'], ['cancel', 'api.cancelBooking'], ['reschedule', 'RescheduleModal'],
  ['call next', 'api.callNext'], ['delay broadcast', 'api.broadcastDelay'],
  ['working-hours settings', 'saveSettings'], ['statistics from API', 'api.stats'],
  ['notifications drawer', 'drawer'], ['post-service rating', 'api.rateBooking'],
  ['server notifications + reminders', 'api.markNotificationsRead'], ['session-only localStorage', 'queueless-session'],
  ['demo accounts + real auth UI', 'AuthView'],
  ['day-schedule CSV export', 'buildDayScheduleCsv'],
  ['CSV download blob', 'text/csv;charset=utf-8'],
  ['print schedule / ticket', 'printWithMode'],
  ['visit history section', 'visitHistory'],
  ['one-tap rebooking', 'rebookPlan'],
  ['rebook prefill banner', 'rebookPrefilled'],
  ['add-to-calendar (.ics) export', 'buildBookingIcs'],
  ['ics download blob', 'text/calendar;charset=utf-8'],
  ['ics export gating (upcoming confirmed only)', 'isCalendarExportable'],
  ['forgot-password form', 'api.requestPasswordReset'],
  ['reset-password form (deep link)', 'reset_token'],
  ['verify-email deep link', 'verify_token'],
  ['unverified banner + resend', 'UnverifiedBanner'],
  ['resend verification API', 'api.resendVerification'],
  ['service catalog section', 'ServiceCatalog'],
  ['catalog create API', 'api.createService'],
  ['catalog edit API', 'api.updateService'],
  ['catalog deactivate API', 'api.deactivateService'],
  ['catalog reactivate API', 'api.reactivateService'],
  ['deactivate confirmation', 'confirmDeactivateService'],
  ['booking filters inactive services', 'activeServices'],
  ['client no-show history section', 'ClientHistorySection'],
  ['client history API', 'api.clientHistory'],
  ['repeat no-show badge', 'repeatNoShowBadge'],
]) check(name, src.includes(needle) || apiClient.includes(needle));
check('forgot/reset/verify labels in AR+EN',
  i18n.includes('نسيت كلمة المرور؟') && i18n.includes('Forgot your password?')
  && i18n.includes('تعيين كلمة مرور جديدة') && i18n.includes('Set a new password')
  && i18n.includes('إعادة إرسال رابط التأكيد') && i18n.includes('Resend verification link'));
check('aria-live on auth results', src.includes('aria-live="polite"'));
check('client-history labels in AR+EN',
  i18n.includes('سجل العملاء وعدم الحضور') && i18n.includes('Client history & no-shows')
  && i18n.includes('عدم حضور متكرر') && i18n.includes('Repeat no-show'));
check('catalog labels in AR+EN',
  i18n.includes('كتالوج الخدمات') && i18n.includes('Service catalog')
  && i18n.includes('إعادة تفعيل') && i18n.includes('Reactivate'));
check('ics is RFC 5545 (VCALENDAR/VEVENT/DTSTART/UID)', logic.includes('BEGIN:VCALENDAR') && logic.includes('BEGIN:VEVENT') && logic.includes('DTSTART:') && logic.includes('@queueless.app'));
check('add-to-calendar labels in AR+EN', i18n.includes('أضف إلى التقويم (.ics)') && i18n.includes('Add to calendar (.ics)'));
check('history/rebook labels in AR+EN', i18n.includes('سجل زياراتي') && i18n.includes('My visit history') && i18n.includes('احجز مرة أخرى') && i18n.includes('Book again'));
check('CSV export has UTF-8 BOM for Excel/Arabic', logic.includes('\\uFEFF'));
check('CSV formula-injection guard', logic.includes('csvCell'));
check('export/print labels in AR+EN', i18n.includes('تصدير جدول اليوم CSV') && i18n.includes("Export today's schedule (CSV)") && i18n.includes('طباعة التذكرة') && i18n.includes('Print ticket'));
check('print stylesheet (schedule sheet + single ticket)', css.includes('@media print') && css.includes("data-print='schedule'") && css.includes("data-print='ticket'"));

console.log('API handlers (Node serverless + PostgreSQL via pg-mem)');
const { newDb } = await import('pg-mem');
const { setPoolForTests } = await import('../api/_lib/db.js');
const { handleApi } = await import('../api/_lib/handlers.js');
const mem = newDb();
const { Pool } = mem.adapters.createPg();
const verifyPool = new Pool();
setPoolForTests(verifyPool);

const call = async (method, path, body, token) => {
  const r = { code: 0, body: null };
  const req = { method, url: `/api/${path}`, headers: token ? { authorization: `Bearer ${token}` } : {}, body: body ?? {} };
  const res = { status(c) { r.code = c; return res; }, json(b) { r.body = b; return res; } };
  await handleApi(req, res);
  return r;
};

let res = await call('GET', 'health');
check('GET /api/health → connected + seeded', res.code === 200 && res.body.database === 'connected' && res.body.seeded === true);
res = await call('GET', 'providers');
check('GET /api/providers → 4 seeded providers', res.code === 200 && res.body.providers.length === 4);
res = await call('POST', 'auth/login', { email: 'client@queueless.demo', password: 'demo1234' });
check('demo client login → JWT', res.code === 200 && res.body.token.split('.').length === 3);
const token = res.body.token;
// next non-Friday day (clinic day off)
let day = '';
for (let i = 2; i < 10 && !day; i++) {
  const d = new Date(); d.setDate(d.getDate() + i);
  if (d.getDay() !== 5) day = d.toISOString().slice(0, 10);
}
const payload = { providerId: 'clinic', serviceId: 'filling', customerName: 'Verify Bot', phone: '01001234567', date: day, time: '17:00' };
res = await call('POST', 'bookings', payload, token);
check('POST /api/bookings → 201 + ticket', res.code === 201 && /^C-\d+$/.test(res.body.booking.ticket));
res = await call('POST', 'bookings', { ...payload, serviceId: 'checkup', time: '17:30' }, token);
check('POST overlapping → 409 slot-taken (double-booking guard)', res.code === 409 && res.body.error === 'slot-taken');
res = await call('POST', 'bookings', { ...payload, serviceId: 'checkup', time: '18:00' }, token);
check('POST touching edge → 201', res.code === 201);
res = await call('POST', 'bookings', payload);
check('POST without auth → 401', res.code === 401);
res = await call('PUT', 'providers/clinic/settings', { openTime: '09:00', closeTime: '21:00', breakStart: '', breakEnd: '', slotMin: 30, daysOff: [5], delayMin: 0 }, token);
check('client managing provider schedule → 403 (RBAC)', res.code === 403);

console.log('Email verification & password reset (no mail provider → outbox)');
res = await call('GET', 'health');
check('health reports mailProviderConfigured=false (no provider env)', res.body.mailProviderConfigured === false);
res = await call('POST', 'auth/register', { email: 'verify-bot@example.com', password: 'secret123', name: 'Verify Bot', role: 'client' });
check('register → unverified + verificationEmail queued-no-provider',
  res.code === 201 && res.body.user.emailVerified === false && res.body.verificationEmail === 'queued-no-provider');
const verifyBotToken = res.body.token;
// Read the queued message back from the outbox, like a user opening
// their inbox, and follow the link.
const seenOutboxTokens = new Set();
const outboxToken = async (param) => {
  const { rows } = await verifyPool.query(
    'SELECT body FROM queueless.email_outbox WHERE to_email=$1', ['verify-bot@example.com'],
  );
  const tokens = rows
    .map((r) => new RegExp(`${param}=([A-Za-z0-9_-]+)`).exec(r.body)?.[1])
    .filter((tok) => tok && !seenOutboxTokens.has(tok));
  const token = tokens[tokens.length - 1];
  seenOutboxTokens.add(token);
  return token;
};
res = await call('POST', 'auth/verify-email', { token: 'z'.repeat(43) });
check('verify-email with bogus token → 400', res.code === 400);
await outboxToken('verify_token'); // mark the registration token seen; resend invalidates it
res = await call('POST', 'auth/resend-verification', {});
check('resend-verification without auth → 401', res.code === 401);
res = await call('POST', 'auth/resend-verification', {}, verifyBotToken);
check('resend-verification signed in → 200 queued-no-provider',
  res.code === 200 && res.body.verificationEmail === 'queued-no-provider');
const emailedVerify = await outboxToken('verify_token');
res = await call('POST', 'auth/verify-email', { token: emailedVerify });
check('verify-email with emailed token → 200 verified', res.code === 200 && res.body.emailVerified === true);
res = await call('POST', 'auth/verify-email', { token: emailedVerify });
check('verify-email token reuse → 400 (single-use)', res.code === 400);
const resetExisting = await call('POST', 'auth/request-password-reset', { email: 'verify-bot@example.com' });
const resetGhost = await call('POST', 'auth/request-password-reset', { email: 'ghost@example.com' });
check('request-password-reset is enumeration-safe (identical responses)',
  resetExisting.code === 200 && JSON.stringify(resetExisting.body) === JSON.stringify(resetGhost.body));
res = await call('POST', 'auth/reset-password', { token: 'z'.repeat(43), newPassword: 'newpass123' });
check('reset-password with bogus token → 400', res.code === 400);
const emailedReset = await outboxToken('reset_token');
res = await call('POST', 'auth/reset-password', { token: emailedReset, newPassword: 'newpass123' });
check('reset-password with emailed token → 200', res.code === 200);
res = await call('POST', 'auth/login', { email: 'verify-bot@example.com', password: 'newpass123' });
check('login with reset password → 200', res.code === 200);
res = await call('GET', 'auth/me', undefined, verifyBotToken);
check('pre-reset JWT revoked → 401', res.code === 401);

console.log('Provider service catalog');
res = await call('POST', 'auth/login', { email: 'provider@queueless.demo', password: 'demo1234' });
check('demo provider login → JWT', res.code === 200 && res.body.user.providerId === 'clinic');
const providerToken = res.body.token;
res = await call('POST', 'providers/clinic/services',
  { nameAr: 'خدمة تحقق', nameEn: 'Verify service', durationMin: 45, price: 100 }, providerToken);
check('POST service → 201 active', res.code === 201 && res.body.service.active === true);
const verifyServiceId = res.body.service.id;
res = await call('POST', 'providers/clinic/services',
  { nameAr: 'x', nameEn: 'Bad', durationMin: 0, price: -1 }, providerToken);
check('POST invalid service → 400 validation', res.code === 400);
res = await call('PUT', 'providers/physio/services/session',
  { nameAr: 'خدمة', nameEn: 'Hijack', durationMin: 30, price: 1 }, providerToken);
check('editing another provider service → 403 (RBAC)', res.code === 403);
res = await call('POST', `providers/clinic/services/${verifyServiceId}/deactivate`, {}, providerToken);
check('deactivate service → 200 inactive', res.code === 200 && res.body.service.active === false);
res = await call('POST', 'bookings',
  { providerId: 'clinic', serviceId: verifyServiceId, customerName: 'Verify Bot', phone: '01001234567', date: day, time: '20:00' }, token);
check('booking deactivated service → 400 service-inactive', res.code === 400 && res.body.error === 'service-inactive');
res = await call('POST', `providers/clinic/services/${verifyServiceId}/reactivate`, {}, providerToken);
check('reactivate service → 200 active', res.code === 200 && res.body.service.active === true);

console.log('Client no-show history (provider-only)');
res = await call('GET', 'providers/clinic/client-history');
check('guest client-history → 401', res.code === 401);
res = await call('GET', 'providers/clinic/client-history', undefined, token);
check('client client-history → 403 (RBAC)', res.code === 403);
res = await call('GET', 'providers/physio/client-history', undefined, providerToken);
check('other provider client-history → 403 (RBAC)', res.code === 403);
// Seed a repeat guest no-show (2x, phone formatting variants) + today booking.
const fmtDay = (offset) => {
  const d = new Date(); d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const seedHist = async (id, date, time, status, phone) => verifyPool.query(
  `INSERT INTO queueless.bookings
     (id,provider_id,service_id,user_id,customer_name,phone,date,time,duration_min,ticket,status,reminder,rating,created_at)
   VALUES ($1,'clinic','checkup',NULL,'Verify Repeat Guest',$2,$3,$4,30,'C-999',$5,true,NULL,$6)`,
  [id, phone, date, time, status, Date.now()],
);
await seedHist('verify-hist-1', fmtDay(-6), '12:00', 'no-show', '0100-777-0010');
await seedHist('verify-hist-2', fmtDay(-3), '12:00', 'no-show', '01007770010');
await seedHist('verify-hist-3', fmtDay(0), '21:00', 'confirmed', '01007770010');
res = await call('GET', 'providers/clinic/client-history', undefined, providerToken);
const verifyGuest = res.body.clients?.find((c) => c.customerName === 'Verify Repeat Guest');
check('own provider client-history → 200, threshold 2, guest merged by phone',
  res.code === 200 && res.body.threshold === 2 && verifyGuest?.kind === 'guest'
  && verifyGuest.noShow === 2 && verifyGuest.repeatNoShow === true
  && verifyGuest.lastNoShowDate === fmtDay(-3));
check('today repeat-no-show warning issued for the seeded booking',
  res.body.warnings?.some((w) => w.bookingId === 'verify-hist-3' && w.noShow === 2));

console.log('Build artifacts');
check('dist/index.html exists', existsSync('dist/index.html'));
check('README exists', existsSync('README.md'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
