import { describe, expect, it } from 'vitest';
import {
  book, callNext, cancelBooking, computeStats, estimateWaitMin, generateSlots,
  isSlotFree, joinWaitlist, overlaps, peopleAhead, queueFor, rateBooking,
  reschedule, setStatus, slotStates, todayStr, validateBookingInput,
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
