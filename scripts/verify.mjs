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
  ['booking form', 'confirmBooking'], ['waitlist join', 'joinWaitlist'],
  ['check-in', 'checkIn'], ['cancel', 'cancelBooking'], ['reschedule', 'RescheduleModal'],
  ['call next', 'callNext'], ['delay broadcast', 'broadcastDelay'],
  ['working-hours settings', 'saveSettings'], ['statistics', 'computeStats'],
  ['notifications drawer', 'drawer'], ['post-service rating', 'rateBooking'],
  ['reminder simulation', 'LS_REMINDED'], ['localStorage persistence', 'queueless-v1'],
  ['demo provider login', 'DEMO_PROVIDER'],
]) check(name, src.includes(needle));

console.log('API handlers (Node serverless)');
const mockRes = () => {
  const r = { code: 0, body: null, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; } };
  return r;
};
const { default: bookHandler } = await import('../api/book.js');
const { default: providersHandler } = await import('../api/providers.js');
const { default: healthHandler } = await import('../api/health.js');

let res = mockRes(); healthHandler({ method: 'GET' }, res);
check('GET /api/health → 200 ok', res.code === 200 && res.body.ok === true);
res = mockRes(); providersHandler({ method: 'GET' }, res);
check('GET /api/providers → 4 demo providers', res.code === 200 && res.body.providers.length === 4 && res.body.demo === true);

const payload = { providerId: 'clinic', date: '2030-01-07', time: '10:00', durationMin: 60, customerName: 'Verify Bot (demo)' };
res = mockRes(); bookHandler({ method: 'POST', body: payload }, res);
check('POST /api/book → 201 + ticket', res.code === 201 && /^C-\d+$/.test(res.body.booking.ticket));
res = mockRes(); bookHandler({ method: 'POST', body: { ...payload, time: '10:30', customerName: 'Second (demo)' } }, res);
check('POST overlapping → 409 slot-taken (double-booking guard)', res.code === 409 && res.body.error === 'slot-taken');
res = mockRes(); bookHandler({ method: 'POST', body: { ...payload, time: '11:00', customerName: 'Third (demo)' } }, res);
check('POST touching edge → 201', res.code === 201);
res = mockRes(); bookHandler({ method: 'POST', body: { providerId: 'clinic' } }, res);
check('POST invalid → 400', res.code === 400);
res = mockRes(); bookHandler({ method: 'DELETE' }, res);
check('DELETE → 405', res.code === 405);

console.log('Build artifacts');
check('dist/index.html exists', existsSync('dist/index.html'));
check('README exists', existsSync('README.md'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
