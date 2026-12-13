import { describe, expect, it } from 'vitest';
import {
  book, bookingIcsFilename, buildBookingIcs, buildDayScheduleCsv, callNext, cancelBooking,
  computeStats, csvCell, dayScheduleCsvFilename, estimateWaitMin, foldIcsLine, generateSlots,
  icsEscapeText, isCalendarExportable, isSlotFree, joinWaitlist, overlaps, peopleAhead, queueFor,
  REPEAT_NO_SHOW_THRESHOLD, activeServices, isRepeatNoShow, isServiceActive, rateBooking, rebookPlan, reschedule, setStatus, slotStates, todayStr, validateBookingInput,
  visitHistory, type Booking, type BookingIcsLabels, type ScheduleCsvLabels,
} from '../src/lib/logic';
import { seedState } from '../src/lib/seed';
import { dict } from '../src/lib/i18n';

const today = todayStr();
// A future weekday that is open for the clinic (not Friday=5)
const fresh = (): ReturnType<typeof seedState> => { const s = seedState(); return { ...s, bookings: s.bookings.filter((b) => b.date !== openDay), waitlist: [] }; };
const openDay = [1, 2, 3, 4, 5, 6, 7].map((i) => todayStr(i)).find((d) => new Date(`${d}T12:00:00`).getDay() !== 5)!;

describe('slots & working hours', () => {
  it('generates slots inside hours, skipping the break', () => {
    const s = seedState();
    const clinic = s.providers[0];
    const slots = generateSlots(clinic, openDay);
    expect(slots[0]).toBe('10:00');
    expect(slots).not.toContain('15:00'); // break
    expect(slots).not.toContain('15:30');
    expect(slots).toContain('16:00');
    expect(slots[slots.length - 1]).toBe('21:30');
  });
  it('returns no slots on a day off', () => {
    const s = seedState();
    const friday = [0, 1, 2, 3, 4, 5, 6].map((i) => todayStr(i)).find((d) => new Date(`${d}T12:00:00`).getDay() === 5)!;
    expect(generateSlots(s.providers[0], friday)).toEqual([]);
  });
  it('marks past slots today', () => {
    const s = seedState();
    const states = slotStates(s.providers[0], s.bookings, today, 30, new Date(`${today}T23:59:00`));
    expect(states.every((x) => x.past)).toBe(true);
  });
});

describe('double-booking prevention', () => {
  it('overlap math: touching edges are free, partial overlap is not', () => {
    expect(overlaps({ time: '10:00', durationMin: 30 }, { time: '10:30', durationMin: 30 })).toBe(false);
    expect(overlaps({ time: '10:00', durationMin: 60 }, { time: '10:30', durationMin: 30 })).toBe(true);
    expect(overlaps({ time: '10:30', durationMin: 30 }, { time: '10:00', durationMin: 60 })).toBe(true);
  });
  it('books a free slot and issues a ticket', () => {
    const s = fresh();
    const res = book(s, { providerId: 'clinic', serviceId: 'checkup', customerName: 'Test User', phone: '01001234567', date: openDay, time: '10:00', reminder: true });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.booking.ticket).toMatch(/^C-\d+$/);
      expect(res.booking.status).toBe('confirmed');
    }
  });
  it('rejects a second booking on the same slot', () => {
    const s = fresh();
    const first = book(s, { providerId: 'clinic', serviceId: 'checkup', customerName: 'First', phone: '01001234567', date: openDay, time: '10:00', reminder: false });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = book(first.state, { providerId: 'clinic', serviceId: 'cleaning', customerName: 'Second', phone: '01007654321', date: openDay, time: '10:00', reminder: false });
    expect(second).toEqual({ ok: false, error: 'slot-taken' });
  });
  it('rejects overlap from a longer service spilling into the slot', () => {
    const s = fresh();
    const first = book(s, { providerId: 'clinic', serviceId: 'filling', customerName: 'Long', phone: '01001234567', date: openDay, time: '10:00', reminder: false }); // 60min
    if (!first.ok) throw new Error('setup failed');
    expect(isSlotFree(first.state.bookings, 'clinic', openDay, '10:30', 30)).toBe(false);
    expect(isSlotFree(first.state.bookings, 'clinic', openDay, '11:00', 30)).toBe(true);
  });
  it('cancelled slots become bookable again', () => {
    const s = fresh();
    const first = book(s, { providerId: 'clinic', serviceId: 'checkup', customerName: 'First', phone: '01001234567', date: openDay, time: '10:00', reminder: false });
    if (!first.ok) throw new Error('setup failed');
    const { state: after } = cancelBooking(first.state, first.booking.id);
    expect(isSlotFree(after.bookings, 'clinic', openDay, '10:00', 30)).toBe(true);
  });
  it('rejects invalid input and off-grid times', () => {
    const s = fresh();
    expect(book(s, { providerId: 'clinic', serviceId: 'checkup', customerName: 'X', phone: '01001234567', date: openDay, time: '10:00', reminder: false }).ok).toBe(false);
    expect(book(s, { providerId: 'clinic', serviceId: 'checkup', customerName: 'Valid Name', phone: 'abc', date: openDay, time: '10:00', reminder: false }).ok).toBe(false);
    expect(book(s, { providerId: 'clinic', serviceId: 'checkup', customerName: 'Valid Name', phone: '01001234567', date: openDay, time: '15:00', reminder: false }).ok).toBe(false); // break
  });
});

describe('cancel, waitlist promotion, reschedule', () => {
  it('auto-promotes the earliest waitlist entry when a slot frees', () => {
    let s = fresh();
    const res = book(s, { providerId: 'clinic', serviceId: 'checkup', customerName: 'Holder', phone: '01001111111', date: openDay, time: '12:00', reminder: false });
    if (!res.ok) throw new Error('setup failed');
    s = res.state;
    s = joinWaitlist(s, { providerId: 'clinic', serviceId: 'cleaning', customerName: 'Waiter One', phone: '01002222222', date: openDay, time: '12:00', mine: false }).state;
    s = joinWaitlist(s, { providerId: 'clinic', serviceId: 'checkup', customerName: 'Waiter Two', phone: '01003333333', date: openDay, time: '12:00', mine: false }).state;
    const { state: after, promoted } = cancelBooking(s, res.booking.id);
    expect(promoted?.customerName).toBe('Waiter One');
    expect(promoted?.status).toBe('confirmed');
    expect(after.waitlist.filter((w) => w.date === openDay)).toHaveLength(1);
    // promoted booking now blocks the slot again
    expect(isSlotFree(after.bookings, 'clinic', openDay, '12:00', 30)).toBe(false);
  });
  it('reschedule moves the booking, keeps ticket, re-checks conflicts', () => {
    const s = fresh();
    const a = book(s, { providerId: 'clinic', serviceId: 'checkup', customerName: 'Mover', phone: '01001234567', date: openDay, time: '10:00', reminder: false });
    if (!a.ok) throw new Error('setup failed');
    const b = book(a.state, { providerId: 'clinic', serviceId: 'checkup', customerName: 'Blocker', phone: '01007654321', date: openDay, time: '11:00', reminder: false });
    if (!b.ok) throw new Error('setup failed');
    const clash = reschedule(b.state, a.booking.id, openDay, '11:00');
    expect(clash.ok).toBe(false);
    expect(clash.error).toBe('slot-taken');
    const ok = reschedule(b.state, a.booking.id, openDay, '12:00');
    expect(ok.ok).toBe(true);
    const moved = ok.state.bookings.find((x) => x.id === a.booking.id)!;
    expect(moved.time).toBe('12:00');
    expect(moved.ticket).toBe(a.booking.ticket);
    expect(isSlotFree(ok.state.bookings, 'clinic', openDay, '10:00', 30)).toBe(true);
  });
});

describe('queue order, position and estimated wait', () => {
  it('orders in-service → waiting → confirmed by time', () => {
    const s = fresh();
    const q = queueFor(s.bookings, 'clinic', today);
    expect(q[0].status).toBe('in-service');
    expect(q.map((b) => b.ticket)).toEqual(['C-103', 'C-104', 'C-105', 'C-106', 'C-107']);
  });
  it('peopleAhead and wait estimate include durations + delay', () => {
    const s = seedState();
    const c105 = s.bookings.find((b) => b.ticket === 'C-105' && b.date === today)!;
    expect(peopleAhead(s.bookings, c105)).toBe(2); // C-103 serving, C-104 waiting
    // half of in-service (15) + C-104 filling (60) + clinic delay (10)
    expect(estimateWaitMin(s, c105)).toBe(85);
    const serving = s.bookings.find((b) => b.ticket === 'C-103' && b.date === today)!;
    expect(estimateWaitMin(s, serving)).toBe(0);
  });
  it('callNext completes current and calls the next waiting ticket', () => {
    const s = seedState();
    const { state: after, called } = callNext(s, 'clinic', today);
    expect(called?.ticket).toBe('C-104');
    expect(after.bookings.find((b) => b.ticket === 'C-103' && b.date === today)?.status).toBe('completed');
    expect(after.bookings.find((b) => b.ticket === 'C-104' && b.date === today)?.status).toBe('in-service');
  });
  it('check-in moves confirmed → waiting and joins queue order', () => {
    const s = seedState();
    const c106 = s.bookings.find((b) => b.ticket === 'C-106')!;
    const after = setStatus(s, c106.id, 'waiting');
    const q = queueFor(after.bookings, 'clinic', today);
    expect(q.findIndex((b) => b.ticket === 'C-106')).toBe(3);
  });
});

describe('statistics, ratings, validation, i18n', () => {
  it('computes totals, revenue, completion and ratings', () => {
    const s = seedState();
    const stats = computeStats(s, undefined, today);
    expect(stats.total).toBe(s.bookings.length);
    expect(stats.completed).toBeGreaterThan(0);
    expect(stats.revenue).toBeGreaterThan(0);
    expect(stats.uniqueCustomers).toBeGreaterThan(5);
    expect(stats.avgRating).toBeGreaterThanOrEqual(4);
    expect(stats.byHour.length).toBeGreaterThan(0);
    const clinicOnly = computeStats(s, 'clinic', today);
    expect(clinicOnly.total).toBeLessThan(stats.total);
  });
  it('rating is clamped to 1..5', () => {
    const s = seedState();
    const target = s.bookings[0];
    expect(rateBooking(s, target.id, 9).bookings[0].rating).toBe(5);
    expect(rateBooking(s, target.id, 0).bookings[0].rating).toBe(1);
  });
  it('form validation rules', () => {
    expect(validateBookingInput('A', '01001234567')).toBe('name');
    expect(validateBookingInput('Valid Name', '123')).toBe('phone');
    expect(validateBookingInput('Valid Name', '0100-123-4567')).toBeNull();
  });
  it('Arabic and English dictionaries have identical keys (RTL/LTR parity)', () => {
    expect(Object.keys(dict.ar).sort()).toEqual(Object.keys(dict.en).sort());
    expect(dict.ar.days).toHaveLength(7);
    expect(dict.en.days).toHaveLength(7);
    expect(dict.ar.langToggle).toBe('English');
    expect(dict.en.langToggle).toBe('العربية');
  });
});

describe('day-schedule CSV export (Excel-ready)', () => {
  const arLabels: ScheduleCsvLabels = {
    date: 'اليوم', time: 'الوقت', ticket: 'رقم التذكرة', customer: 'الاسم',
    service: 'الخدمة', status: 'الحالة', durationMin: 'المدة (دقيقة)',
    statusLabels: {
      confirmed: 'مؤكد', waiting: 'في الطابور', 'in-service': 'يُخدَم الآن',
      completed: 'اكتمل', cancelled: 'ملغي', 'no-show': 'لم يحضر',
    },
  };

  it('starts with a UTF-8 BOM and uses CRLF so Arabic opens cleanly in Excel', () => {
    const csv = buildDayScheduleCsv(seedState(), 'clinic', today, 'ar', arLabels);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain('\r\n');
    expect(csv.endsWith('\r\n')).toBe(true);
    const [header] = csv.slice(1).split('\r\n');
    expect(header).toBe('اليوم,الوقت,رقم التذكرة,الاسم,الخدمة,الحالة,المدة (دقيقة)');
  });

  it('exports only that provider+day, sorted by time then ticket, all statuses included', () => {
    const s = seedState();
    const lines = buildDayScheduleCsv(s, 'clinic', today, 'ar', arLabels).slice(1).trimEnd().split('\r\n');
    const expected = s.bookings.filter((b) => b.providerId === 'clinic' && b.date === today);
    expect(lines).toHaveLength(expected.length + 1); // + header
    const times = lines.slice(1).map((l) => l.split(',')[1]);
    expect(times).toEqual([...times].sort());
    expect(lines[1]).toContain('C-101');
    // cancelled row is kept and explained by its status label
    const cancelled = lines.find((l) => l.includes('C-108'))!;
    expect(cancelled).toContain('ملغي');
    // other providers / days are not leaked in
    expect(lines.join('\n')).not.toContain('P-101');
    expect(lines.join('\n')).not.toContain('C-099'); // yesterday
  });

  it('localizes service + status names (AR and EN)', () => {
    const s = seedState();
    const ar = buildDayScheduleCsv(s, 'clinic', today, 'ar', arLabels);
    expect(ar).toContain('كشف وفحص');
    expect(ar).toContain('يُخدَم الآن'); // C-103 in-service
    const enLabels: ScheduleCsvLabels = {
      ...arLabels, date: 'Day', time: 'Time', ticket: 'Ticket no.', customer: 'Name',
      service: 'Service', status: 'Status', durationMin: 'Duration (min)',
        statusLabels: {
        confirmed: 'Confirmed', waiting: 'In queue', 'in-service': 'Being served',
        completed: 'Completed', cancelled: 'Cancelled', 'no-show': 'No-show',
      },
    };
    const en = buildDayScheduleCsv(s, 'clinic', today, 'en', enLabels);
    expect(en).toContain('Checkup & exam');
    expect(en).toContain('Being served');
    expect(en).not.toContain('Demo data');
  });

  it('escapes commas, quotes and newlines in customer names (RFC 4180)', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
    const s = seedState();
    s.bookings[0] = { ...s.bookings[0], customerName: 'Demo, "Quoted"' };
    const csv = buildDayScheduleCsv(s, 'clinic', today, 'ar', arLabels);
    expect(csv).toContain('"Demo, ""Quoted"""');
  });

  it('neutralizes spreadsheet formula injection in names', () => {
    expect(csvCell('=2+5')).toBe("'=2+5");
    expect(csvCell('+SUM(A1:A9)')).toBe("'+SUM(A1:A9)");
    expect(csvCell('@import')).toBe("'@import");
    expect(csvCell('-5')).toBe("'-5");
    expect(csvCell(30)).toBe('30');
  });

  it('empty day exports a headers-only file; filename is sanitized', () => {
    const csv = buildDayScheduleCsv(seedState(), 'clinic', '2030-01-01', 'ar', arLabels);
    expect(csv.slice(1).trimEnd().split('\r\n')).toHaveLength(1);
    expect(dayScheduleCsvFilename('clinic', today)).toBe(`queueless-clinic-${today}.csv`);
    expect(dayScheduleCsvFilename('Clinic/../etc', '2026-12-13')).toBe('queueless-clinic----etc-2026-12-13.csv');
  });
});

describe('visit history & one-tap rebooking', () => {
  it('seed gives the demo visitor a history of completed + cancelled visits', () => {
    const { upcoming, history } = visitHistory(seedState().bookings, today);
    expect(upcoming).toEqual([]);
    expect(history.map((b) => b.status)).toEqual(['completed', 'completed', 'cancelled']);
    expect(history.every((b) => b.mine)).toBe(true);
    // most recent first
    expect(history[0].date).toBe(todayStr(-1));
    expect(history[2].date).toBe(todayStr(-3));
  });

  it('splits upcoming (soonest first) from history and never leaks other customers', () => {
    const s = fresh();
    const a = book(s, { providerId: 'clinic', serviceId: 'checkup', customerName: 'Me Demo', phone: '01001234567', date: openDay, time: '12:00', reminder: false });
    if (!a.ok) throw new Error('setup failed');
    const later = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => todayStr(i)).find((d) => d > openDay && new Date(`${d}T12:00:00`).getDay() !== 5)!;
    const b = book(a.state, { providerId: 'clinic', serviceId: 'cleaning', customerName: 'Me Demo', phone: '01001234567', date: later, time: '10:00', reminder: false });
    if (!b.ok) throw new Error('setup failed');
    // a still-active booking whose day already passed counts as history
    const stale = { ...a.booking, id: 'stale', date: todayStr(-1), ticket: 'C-090' };
    const { upcoming, history } = visitHistory([...b.state.bookings, stale], today);
    expect(upcoming.map((x) => x.id)).toEqual([a.booking.id, b.booking.id]);
    expect(history.some((x) => x.id === 'stale')).toBe(true);
    expect([...upcoming, ...history].every((x) => x.mine)).toBe(true);
  });

  it('rebook plan keeps provider/service/details and picks the nearest free day at the same time', () => {
    const s = seedState();
    const past = visitHistory(s.bookings, today).history[0]; // clinic cleaning 11:00 yesterday
    const plan = rebookPlan(s, past.id, { now: new Date(`${today}T08:00:00`) });
    expect(plan).not.toBeNull();
    expect(plan!.providerId).toBe('clinic');
    expect(plan!.serviceId).toBe('cleaning');
    expect(plan!.customerName).toBe(past.customerName);
    expect(plan!.phone).toBe(past.phone);
    expect(plan!.date >= today && plan!.date <= todayStr(6)).toBe(true); // nearest day in horizon
    expect(new Date(`${plan!.date}T12:00:00`).getDay()).not.toBe(5); // never the clinic day off
    expect(isSlotFree(s.bookings, plan!.providerId, plan!.date, plan!.time, 30)).toBe(true);
  });

  it('rebook skips days off, past slots and taken slots; falls back to earliest free time', () => {
    const s = fresh(); // clinic, openDay empty
    const original = {
      ...s.bookings[0], id: 'orig', providerId: 'clinic', serviceId: 'checkup',
      customerName: 'Me Demo', phone: '01001234567', date: todayStr(-1), time: '10:00',
      durationMin: 30, status: 'completed' as const, mine: true,
    };
    // occupy 10:00 on openDay so same-time is impossible that day
    const blocker = book({ ...s, bookings: [...s.bookings, original] },
      { providerId: 'clinic', serviceId: 'checkup', customerName: 'Blocker', phone: '01007654321', date: openDay, time: '10:00', reminder: false });
    if (!blocker.ok) throw new Error('setup failed');
    const plan = rebookPlan(blocker.state, 'orig', { now: new Date(`${openDay}T08:00:00`) });
    expect(plan!.date).toBe(openDay);
    expect(plan!.time).toBe('10:30'); // earliest free, not the taken 10:00
    // late in the day: every slot past -> rolls to the next open day
    const late = rebookPlan(blocker.state, 'orig', { now: new Date(`${openDay}T23:59:00`) });
    expect(late!.date > openDay).toBe(true);
    expect(new Date(`${late!.date}T12:00:00`).getDay()).not.toBe(5); // never Friday (clinic day off)
  });

  it('rebook plan respects service duration (60-min service cannot spill into a booking)', () => {
    const s = fresh();
    const original = {
      ...s.bookings[0], id: 'orig60', providerId: 'clinic', serviceId: 'filling',
      customerName: 'Me Demo', phone: '01001234567', date: todayStr(-1), time: '10:00',
      durationMin: 60, status: 'cancelled' as const, mine: true,
    };
    const blocker = book({ ...s, bookings: [...s.bookings, original] },
      { providerId: 'clinic', serviceId: 'checkup', customerName: 'Blocker', phone: '01007654321', date: openDay, time: '10:30', reminder: false });
    if (!blocker.ok) throw new Error('setup failed');
    const plan = rebookPlan(blocker.state, 'orig60', { now: new Date(`${openDay}T08:00:00`) });
    expect(plan!.time).toBe('11:00'); // 10:00 would spill into 10:30; 10:30 taken
    expect(isSlotFree(blocker.state.bookings, 'clinic', plan!.date, plan!.time, 60)).toBe(true);
  });

  it('confirming a rebook plan goes through the double-booking guard', () => {
    const s = seedState();
    const past = visitHistory(s.bookings, today).history[0];
    const plan = rebookPlan(s, past.id, { now: new Date(`${today}T08:00:00`) })!;
    const first = book(s, { ...plan, reminder: true });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = book(first.state, { ...plan, reminder: true });
    expect(second).toEqual({ ok: false, error: 'slot-taken' });
  });

  it('returns null for unknown booking/provider/service or a fully-booked horizon', () => {
    const s = seedState();
    expect(rebookPlan(s, 'no-such-id')).toBeNull();
    const ghost = { ...s.bookings[0], id: 'ghost', providerId: 'nope', mine: true };
    expect(rebookPlan({ ...s, bookings: [...s.bookings, ghost] }, 'ghost')).toBeNull();
    const past = visitHistory(s.bookings, today).history[0];
    // horizon of 1 day starting late at night -> nothing free
    expect(rebookPlan(s, past.id, { now: new Date(`${today}T23:59:00`), horizonDays: 1 })).toBeNull();
  });

  it('history/rebook labels exist in Arabic and English', () => {
    expect(dict.ar.historyTitle).toBe('سجل زياراتي');
    expect(dict.ar.rebook).toBe('احجز مرة أخرى');
    expect(dict.en.historyTitle).toBe('My visit history');
    expect(dict.en.rebook).toBe('Book again');
  });
});

describe('add-to-calendar (.ics) export for my booking', () => {
  const arLabels: BookingIcsLabels = {
    ticketNo: 'رقم التذكرة',
    note: 'سجّل وصولك عند الحضور.',
  };
  const enLabels: BookingIcsLabels = {
    ticketNo: 'Ticket no.',
    note: 'Check in on arrival.',
  };
  const now = new Date('2026-12-13T08:00:00Z');
  const myBooking = (patch: Partial<Booking> = {}): Booking => ({
    ...seedState().bookings[0], id: 'my-booking-1', providerId: 'clinic', serviceId: 'filling',
    customerName: 'Me Demo', phone: '01001234567', date: '2026-12-14', time: '10:00',
    durationMin: 60, ticket: 'C-104', status: 'confirmed', mine: true, ...patch,
  });
  const stateWith = (b: Booking) => ({ ...seedState(), bookings: [b] });
  const unfold = (ics: string) => ics.replace(/\r\n /g, '');

  it('builds a valid RFC 5545 calendar with CRLF endings and a stable UID', () => {
    const b = myBooking();
    const ics = buildBookingIcs(stateWith(b), b.id, 'en', enLabels, now)!;
    expect(ics).not.toBeNull();
    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(ics).toContain('\r\nVERSION:2.0\r\n');
    expect(ics).toContain('\r\nPRODID:-//QueueLess//Booking//EN\r\n');
    expect(ics).toContain('\r\nBEGIN:VEVENT\r\n');
    expect(ics.endsWith('END:VEVENT\r\nEND:VCALENDAR\r\n')).toBe(true);
    // no bare LF anywhere — every newline is part of a CRLF
    expect(ics.replace(/\r\n/g, '')).not.toContain('\n');
    expect(ics).toContain('UID:my-booking-1@queueless.app');
    expect(ics).toContain('DTSTAMP:20261213T080000Z');
    // UID is stable across exports of the same booking, unique per booking
    expect(buildBookingIcs(stateWith(b), b.id, 'ar', arLabels, now)).toContain('UID:my-booking-1@queueless.app');
    const other = myBooking({ id: 'my-booking-2', ticket: 'C-105' });
    expect(buildBookingIcs(stateWith(other), other.id, 'en', enLabels, now)).toContain('UID:my-booking-2@queueless.app');
  });

  it('DTSTART/DTEND are floating local time, end = start + service duration', () => {
    const b = myBooking(); // 2026-12-14 10:00, filling = 60 min
    const ics = buildBookingIcs(stateWith(b), b.id, 'en', enLabels, now)!;
    expect(ics).toContain('DTSTART:20261214T100000\r\n'); // floating: no Z, no TZID
    expect(ics).not.toContain('TZID');
    expect(ics).toContain('DTEND:20261214T110000\r\n');
    const short = myBooking({ serviceId: 'cleaning', durationMin: 30, time: '12:30' });
    const ics2 = buildBookingIcs(stateWith(short), short.id, 'en', enLabels, now)!;
    expect(ics2).toContain('DTSTART:20261214T123000\r\n');
    expect(ics2).toContain('DTEND:20261214T130000\r\n');
  });

  it('DTEND rolls over midnight and the year end', () => {
    const b = myBooking({ date: '2026-12-31', time: '23:30' }); // +60 min
    const ics = buildBookingIcs(stateWith(b), b.id, 'en', enLabels, now)!;
    expect(ics).toContain('DTSTART:20261231T233000\r\n');
    expect(ics).toContain('DTEND:20270101T003000\r\n');
  });

  it('SUMMARY/LOCATION/DESCRIPTION carry provider, service, ticket and note (AR + EN)', () => {
    const b = myBooking();
    const en = unfold(buildBookingIcs(stateWith(b), b.id, 'en', enLabels, now)!);
    expect(en).toContain('SUMMARY:Al-Noor Dental Clinic — Cosmetic filling');
    expect(en).toContain('LOCATION:Al-Noor Dental Clinic');
    expect(en).toContain('DESCRIPTION:Ticket no.: C-104\\nCheck in on arrival.');
    const ar = unfold(buildBookingIcs(stateWith(b), b.id, 'ar', arLabels, now)!);
    expect(ar).toContain('SUMMARY:عيادة النور لطب الأسنان — حشو تجميلي');
    expect(ar).toContain('LOCATION:عيادة النور لطب الأسنان');
    expect(ar).toContain('DESCRIPTION:رقم التذكرة: C-104\\nسجّل وصولك عند الحضور.');
  });

  it('escapes commas, semicolons, backslashes and newlines in text fields', () => {
    expect(icsEscapeText('a,b;c\\d\ne')).toBe('a\\,b\\;c\\\\d\\ne');
    expect(icsEscapeText('x\r\ny\rz')).toBe('x\\ny\\nz');
    const s = stateWith(myBooking());
    s.providers = s.providers.map((p) => (p.id === 'clinic'
      ? { ...p, nameEn: 'Clinic, North; Wing\\A\nINJECTED:evil' } : p));
    const ics = buildBookingIcs(s, 'my-booking-1', 'en',
      { ticketNo: 'Ticket, no.', note: 'Demo; note\nsecond line' }, now)!;
    const flat = unfold(ics);
    expect(flat).toContain('SUMMARY:Clinic\\, North\\; Wing\\\\A\\nINJECTED:evil — Cosmetic filling');
    expect(flat).toContain('DESCRIPTION:Ticket\\, no.: C-104\\nDemo\\; note\\nsecond line');
    // the injected text never becomes its own property line
    expect(ics.split('\r\n').some((l) => l.startsWith('INJECTED'))).toBe(false);
  });

  it('folds long lines to at most 75 octets without splitting Arabic characters', () => {
    const s = stateWith(myBooking());
    const longName = 'عيادة النور التخصصية لطب وتجميل الأسنان والفكين '.repeat(4).trim();
    s.providers = s.providers.map((p) => (p.id === 'clinic' ? { ...p, nameAr: longName } : p));
    const ics = buildBookingIcs(s, 'my-booking-1', 'ar', arLabels, now)!;
    const enc = new TextEncoder();
    for (const line of ics.split('\r\n')) {
      expect(enc.encode(line).length).toBeLessThanOrEqual(75);
    }
    expect(ics).toContain('\r\n '); // at least one continuation line
    // unfolding restores the full summary intact
    expect(unfold(ics)).toContain(`SUMMARY:${longName} — حشو تجميلي`);
    expect(foldIcsLine('SHORT:line')).toBe('SHORT:line');
  });

  it('only own upcoming confirmed/waiting bookings are exportable', () => {
    const today = '2026-12-13';
    expect(isCalendarExportable(myBooking(), today)).toBe(true);
    expect(isCalendarExportable(myBooking({ status: 'waiting' }), today)).toBe(true);
    expect(isCalendarExportable(myBooking({ date: today }), today)).toBe(true);
    for (const status of ['cancelled', 'completed', 'no-show', 'in-service'] as const) {
      expect(isCalendarExportable(myBooking({ status }), today)).toBe(false);
    }
    expect(isCalendarExportable(myBooking({ date: '2026-12-12' }), today)).toBe(false); // past
    expect(isCalendarExportable(myBooking({ mine: false }), today)).toBe(false); // not mine
    // build refuses cancelled/completed/no-show and unknown ids
    for (const status of ['cancelled', 'completed', 'no-show'] as const) {
      const b = myBooking({ status });
      expect(buildBookingIcs(stateWith(b), b.id, 'en', enLabels, now)).toBeNull();
    }
    expect(buildBookingIcs(stateWith(myBooking()), 'no-such-id', 'en', enLabels, now)).toBeNull();
  });

  it('filename is sanitized; calendar labels exist in Arabic and English', () => {
    expect(bookingIcsFilename('C-104', '2026-12-14')).toBe('queueless-C-104-2026-12-14.ics');
    expect(bookingIcsFilename('C/../104', '2026-12-14')).toBe('queueless-C----104-2026-12-14.ics');
    expect(dict.ar.addToCalendar).toBe('أضف إلى التقويم (.ics)');
    expect(dict.en.addToCalendar).toBe('Add to calendar (.ics)');
    expect(dict.ar.icsNote).toContain('وصولك');
    expect(dict.en.icsNote).toContain('Check in');
  });
});

describe('service catalog active flag', () => {
  const withInactive = () => {
    const s = fresh();
    s.providers = s.providers.map((p) => p.id !== 'clinic' ? p : {
      ...p,
      services: p.services.map((svc) => svc.id === 'checkup' ? { ...svc, active: false } : svc),
    });
    return s;
  };

  it('activeServices hides deactivated entries; undefined active counts as active', () => {
    const s = withInactive();
    const clinic = s.providers.find((p) => p.id === 'clinic')!;
    expect(activeServices(clinic).map((x) => x.id)).not.toContain('checkup');
    expect(activeServices(clinic).length).toBe(clinic.services.length - 1);
    // Seed fixtures carry no flag and remain bookable.
    expect(seedState().providers[0].services.every(isServiceActive)).toBe(true);
  });

  it('book() rejects a deactivated service but accepts an active one', () => {
    const s = withInactive();
    const base = { providerId: 'clinic', customerName: 'Test User', phone: '01001234567', date: openDay, time: '10:00', reminder: true };
    expect(book(s, { ...base, serviceId: 'checkup' }).ok).toBe(false);
    expect(book(s, { ...base, serviceId: 'cleaning' }).ok).toBe(true);
  });

  it('rebookPlan returns null for a deactivated service (history still displays it)', () => {
    const s = withInactive();
    const original: Booking = {
      id: 'hist-1', providerId: 'clinic', serviceId: 'checkup', customerName: 'Me Demo',
      phone: '01001234567', date: todayStr(-1), time: '10:00', durationMin: 30,
      ticket: 'C-101', status: 'completed', createdAt: Date.now(), reminder: true, mine: true,
    };
    const state = { ...s, bookings: [...s.bookings, original] };
    expect(rebookPlan(state, 'hist-1')).toBeNull();
    // The service row is still resolvable for name/price display.
    expect(state.providers[0].services.find((x) => x.id === 'checkup')?.nameEn).toBeTruthy();
    expect(visitHistory(state.bookings).history.some((b) => b.id === 'hist-1')).toBe(true);
  });

  it('computeStats revenue still counts completed bookings of deactivated services', () => {
    const s = withInactive();
    const done: Booking = {
      id: 'done-1', providerId: 'clinic', serviceId: 'checkup', customerName: 'Me Demo',
      phone: '01001234567', date: todayStr(-1), time: '10:00', durationMin: 30,
      ticket: 'C-102', status: 'completed', createdAt: Date.now(), reminder: true, mine: true,
    };
    const price = s.providers[0].services.find((x) => x.id === 'checkup')!.price;
    const before = computeStats(s, 'clinic').revenue;
    expect(computeStats({ ...s, bookings: [...s.bookings, done] }, 'clinic').revenue).toBe(before + price);
  });
});

describe('client no-show history threshold + labels', () => {
  it('warns at >=2 prior no-shows, not at 0 or 1', () => {
    expect(REPEAT_NO_SHOW_THRESHOLD).toBe(2);
    expect(isRepeatNoShow(0)).toBe(false);
    expect(isRepeatNoShow(1)).toBe(false);
    expect(isRepeatNoShow(2)).toBe(true);
    expect(isRepeatNoShow(5)).toBe(true);
  });

  it('client-history labels exist in Arabic and English', () => {
    expect(dict.ar.clientHistoryTitle).toBe('سجل العملاء وعدم الحضور');
    expect(dict.ar.repeatNoShowBadge).toBe('عدم حضور متكرر');
    expect(dict.ar.clientHistorySub).toContain('مرتين أو أكتر');
    expect(dict.en.clientHistoryTitle).toBe('Client history & no-shows');
    expect(dict.en.repeatNoShowBadge).toBe('Repeat no-show');
    expect(dict.en.clientHistorySub).toContain('2 or more');
  });
});
