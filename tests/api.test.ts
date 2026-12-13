/**
 * API integration tests against an in-memory PostgreSQL (pg-mem).
 * Exercises the real handlers: schema+seed, register/login, RBAC,
 * booking, double-booking 409, waitlist promotion, persistence
 * across requests (state re-read from the database).
 */
// @ts-expect-error plain JS modules
import { setPoolForTests } from '../api/_lib/db.js';
// @ts-expect-error plain JS modules
import { handleApi } from '../api/_lib/handlers.js';
import { newDb } from 'pg-mem';
import { beforeAll, describe, expect, it } from 'vitest';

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

function futureOpenDay(): string {
  // Next day that is not Friday (clinic day off), at least tomorrow.
  for (let i = 1; i < 10; i++) {
    const d = new Date();
    d.setDate(d.getDate() + i);
    if (d.getDay() !== 5) {
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
  }
  throw new Error('unreachable');
}

let clientToken = '';
let providerToken = '';
let otherClientToken = '';
const day = futureOpenDay();

let testPool: any;
beforeAll(async () => {
  const db = newDb();
  const { Pool } = db.adapters.createPg();
  testPool = new Pool();
  setPoolForTests(testPool);
});

describe('health, schema and seed', () => {
  it('health reports a connected, seeded database', async () => {
    const res = await call('GET', 'health');
    expect(res.code).toBe(200);
    expect(res.body.database).toBe('connected');
    expect(res.body.seeded).toBe(true);
    expect(res.body.providers).toBe(4);
  });

  it('state returns seeded providers and masked bookings for guests', async () => {
    const res = await call('GET', 'state');
    expect(res.code).toBe(200);
    expect(res.body.providers).toHaveLength(4);
    expect(res.body.providers[0].services.length).toBeGreaterThan(0);
    expect(res.body.bookings.length).toBeGreaterThan(10);
    expect(res.body.bookings.every((b: any) => b.customerName === '•••')).toBe(true);
    expect(res.body.user).toBeNull();
  });
});

describe('auth', () => {
  it('registers a new client and returns a JWT', async () => {
    const res = await call('POST', 'auth/register', {
      email: 'sara@example.com', password: 'secret123', name: 'سارة', phone: '01001234567', role: 'client',
    });
    expect(res.code).toBe(201);
    expect(res.body.token.split('.')).toHaveLength(3);
    expect(res.body.user.role).toBe('client');
    otherClientToken = res.body.token;
  });

  it('rejects duplicate email with 409 and weak password with 400', async () => {
    expect((await call('POST', 'auth/register', { email: 'sara@example.com', password: 'secret123', name: 'سارة' })).code).toBe(409);
    expect((await call('POST', 'auth/register', { email: 'x@example.com', password: '123', name: 'X Y' })).code).toBe(400);
  });

  it('logs in the seeded demo client and provider; wrong password is 401', async () => {
    const client = await call('POST', 'auth/login', { email: 'client@queueless.demo', password: 'demo1234' });
    expect(client.code).toBe(200);
    expect(client.body.user.role).toBe('client');
    clientToken = client.body.token;

    const provider = await call('POST', 'auth/login', { email: 'provider@queueless.demo', password: 'demo1234' });
    expect(provider.code).toBe(200);
    expect(provider.body.user.role).toBe('provider');
    expect(provider.body.user.providerId).toBe('clinic');
    providerToken = provider.body.token;

    expect((await call('POST', 'auth/login', { email: 'client@queueless.demo', password: 'wrong-pass' })).code).toBe(401);
  });

  it('demo client sees own visit history (mine) in state', async () => {
    const res = await call('GET', 'state', undefined, clientToken);
    const mine = res.body.bookings.filter((b: any) => b.mine);
    expect(mine.length).toBeGreaterThanOrEqual(3);
    expect(mine.every((b: any) => b.customerName !== '•••')).toBe(true);
  });
});

describe('booking, double-booking and persistence', () => {
  let bookingId = '';

  it('requires auth to book (401 for guests)', async () => {
    const res = await call('POST', 'bookings', {
      providerId: 'clinic', serviceId: 'checkup', customerName: 'Guest', phone: '01001234567', date: day, time: '17:00',
    });
    expect(res.code).toBe(401);
  });

  it('books a slot and persists it (visible on re-read, ticket issued)', async () => {
    const res = await call('POST', 'bookings', {
      providerId: 'clinic', serviceId: 'checkup', customerName: 'عميل تجريبي', phone: '0100-000-0001',
      date: day, time: '17:00', reminder: true,
    }, clientToken);
    expect(res.code).toBe(201);
    expect(res.body.booking.ticket).toMatch(/^C-\d+$/);
    bookingId = res.body.booking.id;

    const state = await call('GET', 'state', undefined, clientToken);
    const found = state.body.bookings.find((b: any) => b.id === bookingId);
    expect(found).toBeTruthy();
    expect(found.mine).toBe(true);
    expect(state.body.notifications.some((n: any) => n.kind === 'booked')).toBe(true);
  });

  it('rejects a double booking of the same slot with 409', async () => {
    const res = await call('POST', 'bookings', {
      providerId: 'clinic', serviceId: 'cleaning', customerName: 'سارة', phone: '01001234567', date: day, time: '17:00',
    }, otherClientToken);
    expect(res.code).toBe(409);
    expect(res.body.error).toBe('slot-taken');
  });

  it('rejects an overlapping longer service spilling into the slot', async () => {
    // 60-min filling at 17:00 overlaps the 17:00-17:30 checkup.
    const res = await call('POST', 'bookings', {
      providerId: 'clinic', serviceId: 'filling', customerName: 'سارة', phone: '01001234567', date: day, time: '17:00',
    }, otherClientToken);
    expect(res.code).toBe(409);
    // Touching edge 17:30 is free.
    const ok = await call('POST', 'bookings', {
      providerId: 'clinic', serviceId: 'checkup', customerName: 'سارة', phone: '01001234567', date: day, time: '17:30',
    }, otherClientToken);
    expect(ok.code).toBe(201);
  });

  it('waitlist promotion: cancelling frees the slot for the earliest waiter', async () => {
    const join = await call('POST', 'waitlist', {
      providerId: 'clinic', serviceId: 'checkup', customerName: 'سارة', phone: '01001234567', date: day, time: '17:00',
    }, otherClientToken);
    expect(join.code).toBe(201);

    const cancel = await call('POST', `bookings/${bookingId}/cancel`, {}, clientToken);
    expect(cancel.code).toBe(200);
    expect(cancel.body.promoted).toBeTruthy();
    expect(cancel.body.promoted.time).toBe('17:00');

    const state = await call('GET', 'state', undefined, otherClientToken);
    const promoted = state.body.bookings.find((b: any) => b.id === cancel.body.promoted.id);
    expect(promoted.mine).toBe(true);
    expect(promoted.status).toBe('confirmed');
    expect(state.body.waitlist).toHaveLength(0);
    expect(state.body.notifications.some((n: any) => n.kind === 'promoted')).toBe(true);
  });

  it('reschedule re-checks conflicts (409) and succeeds on a free slot', async () => {
    const state = await call('GET', 'state', undefined, otherClientToken);
    const mine = state.body.bookings.find((b: any) => b.mine && b.date === day && b.time === '17:30');
    const clash = await call('POST', `bookings/${mine.id}/reschedule`, { date: day, time: '17:00' }, otherClientToken);
    expect(clash.code).toBe(409);
    const ok = await call('POST', `bookings/${mine.id}/reschedule`, { date: day, time: '18:00' }, otherClientToken);
    expect(ok.code).toBe(200);
    const after = await call('GET', 'state', undefined, otherClientToken);
    expect(after.body.bookings.find((b: any) => b.id === mine.id).time).toBe('18:00');
  });
});

describe('RBAC', () => {
  it('client cannot change provider settings, delay or call next (403)', async () => {
    const settings = { openTime: '09:00', closeTime: '21:00', breakStart: '', breakEnd: '', slotMin: 30, daysOff: [5], delayMin: 0 };
    expect((await call('PUT', 'providers/clinic/settings', settings, clientToken)).code).toBe(403);
    expect((await call('POST', 'providers/clinic/delay', { delayMin: 20 }, clientToken)).code).toBe(403);
    expect((await call('POST', 'providers/clinic/call-next', {}, clientToken)).code).toBe(403);
  });

  it('provider manages own clinic but not another provider (403)', async () => {
    const settings = { openTime: '10:00', closeTime: '22:00', breakStart: '15:00', breakEnd: '16:00', slotMin: 30, daysOff: [5], delayMin: 5 };
    expect((await call('PUT', 'providers/clinic/settings', settings, providerToken)).code).toBe(200);
    expect((await call('PUT', 'providers/physio/settings', settings, providerToken)).code).toBe(403);
    expect((await call('POST', 'providers/physio/call-next', {}, providerToken)).code).toBe(403);
  });

  it('client cannot cancel someone else\'s booking (403); provider can cancel own clinic booking', async () => {
    const state = await call('GET', 'state', undefined, otherClientToken);
    const mine = state.body.bookings.find((b: any) => b.mine && b.status === 'confirmed' && b.date === day);
    expect((await call('POST', `bookings/${mine.id}/cancel`, {}, clientToken)).code).toBe(403);
    expect((await call('POST', `bookings/${mine.id}/cancel`, {}, providerToken)).code).toBe(200);
  });

  it('provider call-next advances the queue; stats reflect the database', async () => {
    const res = await call('POST', 'providers/clinic/call-next', {}, providerToken);
    expect(res.code).toBe(200);
    const stats = await call('GET', 'stats?providerId=clinic');
    expect(stats.code).toBe(200);
    expect(stats.body.stats.total).toBeGreaterThan(5);
    expect(stats.body.stats.byStatus).toHaveProperty('completed');
  });

  it('registering as a provider creates a manageable listing', async () => {
    const res = await call('POST', 'auth/register', {
      email: 'newclinic@example.com', password: 'secret123', name: 'د. أحمد', role: 'provider',
      businessNameAr: 'عيادة الشفاء', businessNameEn: 'Al-Shifa Clinic', kindAr: 'عيادة', kindEn: 'Clinic',
      areaAr: 'الجيزة', areaEn: 'Giza',
    });
    expect(res.code).toBe(201);
    expect(res.body.user.providerId).toBeTruthy();
    const state = await call('GET', 'state');
    expect(state.body.providers.some((p: any) => p.id === res.body.user.providerId)).toBe(true);
  });
});

describe('roadmap additions: search, profile, rate limit', () => {
  it('server-side provider search filters by name/area (AR + EN)', async () => {
    const en = await call('GET', 'providers?q=dental');
    expect(en.code).toBe(200);
    expect(en.body.providers.map((p: any) => p.id)).toContain('clinic');
    expect(en.body.providers.length).toBeLessThan(4);
    const ar = await call('GET', `providers?q=${encodeURIComponent('المعادي')}`);
    expect(ar.body.providers.map((p: any) => p.id)).toEqual(['physio']);
    const none = await call('GET', 'providers?q=zzzz-no-match');
    expect(none.body.providers).toHaveLength(0);
  });

  it('profile update persists and password change requires current password', async () => {
    const badPw = await call('PUT', 'auth/profile',
      { name: 'سارة محدثة', phone: '01009998877', currentPassword: 'wrong', newPassword: 'newsecret1' }, otherClientToken);
    expect(badPw.code).toBe(401);
    const ok = await call('PUT', 'auth/profile', { name: 'سارة محدثة', phone: '01009998877' }, otherClientToken);
    expect(ok.code).toBe(200);
    expect(ok.body.user.name).toBe('سارة محدثة');
    otherClientToken = ok.body.token;
    const meRes = await call('GET', 'auth/me', undefined, otherClientToken);
    expect(meRes.body.user.phone).toBe('01009998877');
  });
});

describe('provider service catalog management', () => {
  let serviceId = '';
  let catalogBookingId = '';
  const valid = { nameAr: 'تبييض أسنان', nameEn: 'Teeth whitening', durationMin: 45, price: 1500 };

  it('seeded services are active; provider creates a service (201, persisted)', async () => {
    const before = await call('GET', 'state');
    const clinic = before.body.providers.find((p: any) => p.id === 'clinic');
    expect(clinic.services.every((s: any) => s.active === true)).toBe(true);

    const res = await call('POST', 'providers/clinic/services', valid, providerToken);
    expect(res.code).toBe(201);
    expect(res.body.service).toMatchObject({ ...valid, active: true });
    serviceId = res.body.service.id;
    expect(serviceId).toBeTruthy();

    const after = await call('GET', 'state');
    const found = after.body.providers.find((p: any) => p.id === 'clinic')
      .services.find((s: any) => s.id === serviceId);
    expect(found).toMatchObject({ ...valid, active: true });
  });

  it('provider edits own service; booking uses the new duration from the DB', async () => {
    const edited = { nameAr: 'تبييض أسنان بالليزر', nameEn: 'Laser teeth whitening', durationMin: 60, price: 1800 };
    const res = await call('PUT', `providers/clinic/services/${serviceId}`, edited, providerToken);
    expect(res.code).toBe(200);
    expect(res.body.service).toMatchObject({ ...edited, active: true });

    const booked = await call('POST', 'bookings', {
      providerId: 'clinic', serviceId, customerName: 'عميل تجريبي', phone: '0100-000-0001',
      date: day, time: '19:00',
    }, clientToken);
    expect(booked.code).toBe(201);
    expect(booked.body.booking.durationMin).toBe(60);
    catalogBookingId = booked.body.booking.id;
    // 60-minute service spills into 19:30.
    const clash = await call('POST', 'bookings', {
      providerId: 'clinic', serviceId: 'checkup', customerName: 'سارة', phone: '01001234567',
      date: day, time: '19:30',
    }, otherClientToken);
    expect(clash.code).toBe(409);
  });

  it('validation: names, duration range and price are enforced with clear codes', async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ ...valid, nameAr: 'x' }, 'invalid-service-name-ar'],
      [{ ...valid, nameAr: '' }, 'invalid-service-name-ar'],
      [{ ...valid, nameEn: ' ' }, 'invalid-service-name-en'],
      [{ ...valid, nameEn: 'a'.repeat(81) }, 'invalid-service-name-en'],
      [{ ...valid, durationMin: 0 }, 'invalid-service-duration'],
      [{ ...valid, durationMin: 4 }, 'invalid-service-duration'],
      [{ ...valid, durationMin: 481 }, 'invalid-service-duration'],
      [{ ...valid, durationMin: 30.5 }, 'invalid-service-duration'],
      [{ ...valid, durationMin: 'abc' }, 'invalid-service-duration'],
      [{ ...valid, price: -1 }, 'invalid-service-price'],
      [{ ...valid, price: 9.99 }, 'invalid-service-price'],
      [{ ...valid, price: '' }, 'invalid-service-price'],
      [{ nameAr: valid.nameAr }, 'invalid-service-name-en'],
      [{ ...valid, nameAr: 123 }, 'invalid-service-name-ar'],
      [{ ...valid, price: true }, 'invalid-service-price'],
    ];
    for (const [body, error] of cases) {
      const res = await call('POST', 'providers/clinic/services', body, providerToken);
      expect(res.code, JSON.stringify(body)).toBe(400);
      expect(res.body.error).toBe(error);
      expect(res.body.message).toBeTruthy();
    }
    // Edit path validates too, and boundary values (5 / 480 min, price 0) pass.
    expect((await call('PUT', `providers/clinic/services/${serviceId}`,
      { ...valid, durationMin: 999 }, providerToken)).code).toBe(400);
    const free = await call('POST', 'providers/clinic/services',
      { nameAr: 'استشارة مجانية', nameEn: 'Free consultation', durationMin: 5, price: 0 }, providerToken);
    expect(free.code).toBe(201);
    expect(free.body.service.price).toBe(0);
    const long = await call('PUT', `providers/clinic/services/${free.body.service.id}`,
      { nameAr: 'استشارة مجانية', nameEn: 'Free consultation', durationMin: 480, price: 0 }, providerToken);
    expect(long.code).toBe(200);
    // Clean up the boundary service so later state stays tidy.
    expect((await call('POST',
      `providers/clinic/services/${free.body.service.id}/deactivate`, {}, providerToken)).code).toBe(200);
  });

  it('ownership: guests 401, clients and other providers 403, unknown own service 404', async () => {
    expect((await call('POST', 'providers/clinic/services', valid)).code).toBe(401);
    expect((await call('POST', 'providers/clinic/services', valid, clientToken)).code).toBe(403);
    expect((await call('PUT', `providers/clinic/services/${serviceId}`, valid, clientToken)).code).toBe(403);
    expect((await call('POST', `providers/clinic/services/${serviceId}/deactivate`, {}, clientToken)).code).toBe(403);
    // Clinic provider cannot touch physio's catalog, even a real service id.
    expect((await call('POST', 'providers/physio/services', valid, providerToken)).code).toBe(403);
    expect((await call('PUT', 'providers/physio/services/session', valid, providerToken)).code).toBe(403);
    expect((await call('POST', 'providers/physio/services/session/deactivate', {}, providerToken)).code).toBe(403);
    expect((await call('POST', 'providers/physio/services/session/reactivate', {}, providerToken)).code).toBe(403);
    // Own provider but no such service.
    expect((await call('PUT', 'providers/clinic/services/no-such-service', valid, providerToken)).code).toBe(404);
    expect((await call('POST', 'providers/clinic/services/no-such-service/deactivate', {}, providerToken)).code).toBe(404);
    // Physio catalog untouched by the attempts above.
    const state = await call('GET', 'state');
    const session = state.body.providers.find((p: any) => p.id === 'physio')
      .services.find((s: any) => s.id === 'session');
    expect(session.active).toBe(true);
    expect(session.durationMin).toBe(60);
  });

  it('deactivate: not bookable/waitlistable, existing booking + history still work', async () => {
    const res = await call('POST', `providers/clinic/services/${serviceId}/deactivate`, {}, providerToken);
    expect(res.code).toBe(200);
    expect(res.body.service.active).toBe(false);
    // Idempotent repeat.
    const again = await call('POST', `providers/clinic/services/${serviceId}/deactivate`, {}, providerToken);
    expect(again.code).toBe(200);
    expect(again.body.service.active).toBe(false);

    // Still present (flagged) in state so tickets/history resolve the name.
    const state = await call('GET', 'state', undefined, clientToken);
    const svc = state.body.providers.find((p: any) => p.id === 'clinic')
      .services.find((s: any) => s.id === serviceId);
    expect(svc).toMatchObject({ nameEn: 'Laser teeth whitening', active: false, price: 1800 });
    const existing = state.body.bookings.find((b: any) => b.id === catalogBookingId);
    expect(existing).toMatchObject({ serviceId, status: 'confirmed', durationMin: 60, mine: true });

    // New booking and waitlist for the deactivated service are rejected.
    const booked = await call('POST', 'bookings', {
      providerId: 'clinic', serviceId, customerName: 'سارة', phone: '01001234567', date: day, time: '20:30',
    }, otherClientToken);
    expect(booked.code).toBe(400);
    expect(booked.body.error).toBe('service-inactive');
    const wait = await call('POST', 'waitlist', {
      providerId: 'clinic', serviceId, customerName: 'سارة', phone: '01001234567', date: day, time: '19:00',
    }, otherClientToken);
    expect(wait.code).toBe(400);
    expect(wait.body.error).toBe('service-inactive');

    // The existing booking still reschedules and checks in.
    expect((await call('POST', `bookings/${catalogBookingId}/reschedule`,
      { date: day, time: '20:00' }, clientToken)).code).toBe(200);
    expect((await call('POST', `bookings/${catalogBookingId}/checkin`, {}, clientToken)).code).toBe(200);
  });

  it('reactivate makes the service bookable again', async () => {
    const res = await call('POST', `providers/clinic/services/${serviceId}/reactivate`, {}, providerToken);
    expect(res.code).toBe(200);
    expect(res.body.service.active).toBe(true);
    const booked = await call('POST', 'bookings', {
      providerId: 'clinic', serviceId, customerName: 'سارة', phone: '01001234567', date: day, time: '21:00',
    }, otherClientToken);
    // Clinic closes 22:00 after the earlier settings change; a 60-min
    // service starting 21:00 fits the grid and must not clash with
    // the 20:00-21:00 rescheduled booking (touching edge).
    expect(booked.code).toBe(201);
    expect(booked.body.booking.durationMin).toBe(60);
  });
});

describe('client no-show history + repeat-no-show warning', () => {
  const fmt = (offset: number) => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const today = fmt(0);
  let repeatClientId = '';
  let repeatClientToken = '';
  let otherProviderId = '';
  let otherProviderToken = '';
  let seq = 0;
  // Seed decided/today rows straight into the test DB (past no-shows
  // cannot be created through the booking API, which rejects the past).
  const seedBooking = async (row: {
    providerId: string; userId?: string | null; name: string; phone: string;
    date: string; time: string; status: string;
  }) => {
    seq += 1;
    const id = `history-test-${seq}`;
    await testPool.query(
      `INSERT INTO queueless.bookings
         (id,provider_id,service_id,user_id,customer_name,phone,date,time,duration_min,ticket,status,reminder,rating,created_at)
       VALUES ($1,$2,'checkup',$3,$4,$5,$6,$7,30,$8,$9,true,NULL,$10)`,
      [id, row.providerId, row.userId ?? null, row.name, row.phone, row.date, row.time,
       `H-${seq}`, row.status, Date.now() - seq * 1000],
    );
    return id;
  };

  it('counts per client (registered by account, guest by phone), threshold >=2, today warning', async () => {
    const reg = await call('POST', 'auth/register', {
      email: 'repeat@example.com', password: 'secret123', name: 'عميل متكرر الغياب', phone: '01007770001', role: 'client',
    });
    expect(reg.code).toBe(201);
    repeatClientId = reg.body.user.id;
    repeatClientToken = reg.body.token;

    // Registered client at clinic: 2 no-shows (phone changed between
    // visits — still one client), 1 completed, 1 cancelled, today active.
    await seedBooking({ providerId: 'clinic', userId: repeatClientId, name: 'عميل متكرر الغياب', phone: '01007770001', date: fmt(-9), time: '10:00', status: 'no-show' });
    await seedBooking({ providerId: 'clinic', userId: repeatClientId, name: 'عميل متكرر الغياب', phone: '01007770002', date: fmt(-4), time: '10:00', status: 'no-show' });
    await seedBooking({ providerId: 'clinic', userId: repeatClientId, name: 'عميل متكرر الغياب', phone: '01007770002', date: fmt(-3), time: '10:00', status: 'completed' });
    await seedBooking({ providerId: 'clinic', userId: repeatClientId, name: 'عميل متكرر الغياب', phone: '01007770002', date: fmt(-2), time: '10:00', status: 'cancelled' });
    const todayId = await seedBooking({ providerId: 'clinic', userId: repeatClientId, name: 'عميل متكرر الغياب', phone: '01007770002', date: today, time: '21:00', status: 'confirmed' });

    // One no-show only: below threshold, no warning.
    await seedBooking({ providerId: 'clinic', name: 'زائر مرة واحدة', phone: '01007770003', date: fmt(-5), time: '11:00', status: 'no-show' });
    const onceTodayId = await seedBooking({ providerId: 'clinic', name: 'زائر مرة واحدة', phone: '01007770003', date: today, time: '21:30', status: 'confirmed' });

    // Guest matched by phone digits across formatting variants.
    await seedBooking({ providerId: 'clinic', name: 'زائر متكرر', phone: '0100-777-0004', date: fmt(-8), time: '12:00', status: 'no-show' });
    await seedBooking({ providerId: 'clinic', name: 'زائر متكرر', phone: '01007770004', date: fmt(-6), time: '12:00', status: 'no-show' });
    await seedBooking({ providerId: 'clinic', name: 'زائر متكرر', phone: '01007770004', date: fmt(-1), time: '12:00', status: 'completed' });
    const guestTodayId = await seedBooking({ providerId: 'clinic', name: 'زائر متكرر', phone: '0100 777 0004', date: today, time: '20:30', status: 'waiting' });

    const res = await call('GET', 'providers/clinic/client-history', undefined, providerToken);
    expect(res.code).toBe(200);
    expect(res.body.threshold).toBe(2);
    expect(res.body.providerId).toBe('clinic');

    const repeat = res.body.clients.find((c: any) => c.customerName === 'عميل متكرر الغياب');
    expect(repeat).toMatchObject({
      kind: 'registered', noShow: 2, completed: 1, cancelled: 1,
      lastNoShowDate: fmt(-4), repeatNoShow: true,
    });
    const once = res.body.clients.find((c: any) => c.customerName === 'زائر مرة واحدة');
    expect(once).toMatchObject({ kind: 'guest', noShow: 1, repeatNoShow: false });
    const guest = res.body.clients.find((c: any) => c.customerName === 'زائر متكرر');
    expect(guest).toMatchObject({
      kind: 'guest', noShow: 2, completed: 1, cancelled: 0,
      lastNoShowDate: fmt(-6), repeatNoShow: true,
    });
    // Repeat list contains exactly the >=2 clients (seeded names included).
    expect(res.body.repeatClients.every((c: any) => c.noShow >= 2)).toBe(true);
    expect(res.body.repeatClients.map((c: any) => c.customerName)).toContain('عميل متكرر الغياب');
    expect(res.body.repeatClients.map((c: any) => c.customerName)).not.toContain('زائر مرة واحدة');

    // Today's warnings: repeat registered + repeat guest, not the 1x client.
    const warned = res.body.warnings.map((w: any) => w.bookingId);
    expect(warned).toContain(todayId);
    expect(warned).toContain(guestTodayId);
    expect(warned).not.toContain(onceTodayId);
    const warning = res.body.warnings.find((w: any) => w.bookingId === todayId);
    expect(warning).toMatchObject({ noShow: 2, completed: 1, cancelled: 1, lastNoShowDate: fmt(-4), repeatNoShow: true });
  });

  it('RBAC + isolation: guest 401, client/other provider 403, other provider data never leaks', async () => {
    expect((await call('GET', 'providers/clinic/client-history')).code).toBe(401);
    expect((await call('GET', 'providers/clinic/client-history', undefined, repeatClientToken)).code).toBe(403);
    expect((await call('GET', 'providers/clinic/client-history', undefined, clientToken)).code).toBe(403);

    const reg = await call('POST', 'auth/register', {
      email: 'history-other@example.com', password: 'secret123', name: 'د. منافس', role: 'provider',
      businessNameAr: 'عيادة أخرى', businessNameEn: 'Other Clinic', kindAr: 'عيادة', kindEn: 'Clinic',
      areaAr: 'الجيزة', areaEn: 'Giza',
    });
    expect(reg.code).toBe(201);
    otherProviderId = reg.body.user.providerId;
    otherProviderToken = reg.body.token;
    expect(otherProviderId).toBeTruthy();

    // Same registered client + same guest phone no-show at the OTHER
    // provider too — clinic counts must not move, and vice versa.
    for (const offset of [-7, -5, -3]) {
      await seedBooking({ providerId: otherProviderId, userId: repeatClientId, name: 'عميل متكرر الغياب', phone: '01007770002', date: fmt(offset), time: '10:00', status: 'no-show' });
    }
    await seedBooking({ providerId: otherProviderId, name: 'زائر متكرر', phone: '01007770004', date: fmt(-2), time: '12:00', status: 'no-show' });
    await seedBooking({ providerId: otherProviderId, name: 'عميل سري للمنافس', phone: '01007770009', date: fmt(-2), time: '13:00', status: 'no-show' });
    await seedBooking({ providerId: otherProviderId, name: 'عميل سري للمنافس', phone: '01007770009', date: fmt(-1), time: '13:00', status: 'no-show' });

    // Cross-provider reads are forbidden both ways.
    expect((await call('GET', 'providers/clinic/client-history', undefined, otherProviderToken)).code).toBe(403);
    expect((await call('GET', `providers/${otherProviderId}/client-history`, undefined, providerToken)).code).toBe(403);

    const clinic = await call('GET', 'providers/clinic/client-history', undefined, providerToken);
    expect(clinic.code).toBe(200);
    expect(clinic.body.clients.find((c: any) => c.customerName === 'عميل متكرر الغياب').noShow).toBe(2);
    expect(clinic.body.clients.find((c: any) => c.customerName === 'زائر متكرر').noShow).toBe(2);
    expect(JSON.stringify(clinic.body)).not.toContain('عميل سري للمنافس');
    expect(JSON.stringify(clinic.body)).not.toContain('01007770009');

    const other = await call('GET', `providers/${otherProviderId}/client-history`, undefined, otherProviderToken);
    expect(other.code).toBe(200);
    expect(other.body.clients.find((c: any) => c.customerName === 'عميل متكرر الغياب').noShow).toBe(3);
    expect(other.body.clients.find((c: any) => c.customerName === 'زائر متكرر'))
      .toMatchObject({ noShow: 1, repeatNoShow: false });
    expect(other.body.repeatClients.map((c: any) => c.customerName)).toContain('عميل سري للمنافس');
  });
});
