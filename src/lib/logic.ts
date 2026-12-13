/**
 * QueueLess core domain logic.
 * Pure functions only — no DOM, no storage — so every rule
 * (double-booking, queue order, waitlist promotion, stats)
 * is unit-testable in isolation.
 */

export type Lang = 'ar' | 'en';
export type BookingStatus =
  | 'confirmed' // booked, not arrived yet
  | 'waiting' // checked in, in the queue
  | 'in-service' // being served right now
  | 'completed'
  | 'cancelled'
  | 'no-show';

export interface Service {
  id: string;
  nameAr: string;
  nameEn: string;
  durationMin: number;
  price: number; // demo currency units (EGP)
}

export interface ProviderSettings {
  openTime: string; // "09:00"
  closeTime: string; // "17:00"
  breakStart: string; // "13:00" ('' = no break)
  breakEnd: string; // "14:00"
  slotMin: number; // booking grid step
  daysOff: number[]; // 0=Sunday … 6=Saturday
  delayMin: number; // live delay notice broadcast to today's queue
}

export interface Provider {
  id: string;
  nameAr: string;
  nameEn: string;
  kindAr: string;
  kindEn: string;
  areaAr: string;
  areaEn: string;
  rating: number;
  services: Service[];
  settings: ProviderSettings;
}

export interface Booking {
  id: string;
  providerId: string;
  serviceId: string;
  customerName: string;
  phone: string;
  date: string; // YYYY-MM-DD
  time: string; // HH:MM start
  durationMin: number;
  ticket: string; // e.g. "A-104"
  status: BookingStatus;
  createdAt: number;
  reminder: boolean;
  rating?: number; // 1..5, post-service
  mine?: boolean; // created by the current demo visitor
}

export interface WaitlistEntry {
  id: string;
  providerId: string;
  serviceId: string;
  customerName: string;
  phone: string;
  date: string;
  time: string; // desired slot that was full
  createdAt: number;
  mine?: boolean;
}

export interface AppNotification {
  id: string;
  at: number;
  kind: 'booked' | 'cancelled' | 'rescheduled' | 'promoted' | 'called' | 'reminder' | 'delay' | 'completed';
  textAr: string;
  textEn: string;
  read: boolean;
  mine: boolean;
}

export interface AppState {
  providers: Provider[];
  bookings: Booking[];
  waitlist: WaitlistEntry[];
  notifications: AppNotification[];
  ticketSeq: Record<string, number>; // providerId+date -> last number
}

/* ---------- time helpers ---------- */

export const toMin = (t: string): number => {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
};
export const toTime = (min: number): string =>
  `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

export function todayStr(offsetDays = 0, now = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const dayOfWeek = (date: string): number => new Date(`${date}T12:00:00`).getDay();

/* ---------- slots & double-booking ---------- */

export const ACTIVE: BookingStatus[] = ['confirmed', 'waiting', 'in-service'];

/** All grid slots for a provider on a date, honouring hours, break and days off. */
export function generateSlots(provider: Provider, date: string): string[] {
  const s = provider.settings;
  if (s.daysOff.includes(dayOfWeek(date))) return [];
  const slots: string[] = [];
  for (let t = toMin(s.openTime); t + s.slotMin <= toMin(s.closeTime); t += s.slotMin) {
    if (s.breakStart && t >= toMin(s.breakStart) && t < toMin(s.breakEnd)) continue;
    slots.push(toTime(t));
  }
  return slots;
}

/**
 * Overlap test — the heart of double-booking prevention.
 * Two active bookings for the same provider+date overlap when
 * each starts before the other ends. Touching edges are fine.
 */
export function overlaps(
  a: { time: string; durationMin: number },
  b: { time: string; durationMin: number },
): boolean {
  const aStart = toMin(a.time);
  const bStart = toMin(b.time);
  return aStart < bStart + b.durationMin && bStart < aStart + a.durationMin;
}

export function isSlotFree(
  bookings: Booking[],
  providerId: string,
  date: string,
  time: string,
  durationMin: number,
  ignoreId?: string,
): boolean {
  return !bookings.some(
    (b) =>
      b.providerId === providerId &&
      b.date === date &&
      ACTIVE.includes(b.status) &&
      b.id !== ignoreId &&
      overlaps(b, { time, durationMin }),
  );
}

export interface SlotState {
  time: string;
  free: boolean;
  past: boolean;
}

export function slotStates(
  provider: Provider,
  bookings: Booking[],
  date: string,
  durationMin: number,
  now = new Date(),
): SlotState[] {
  const isToday = date === todayStr(0, now);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  return generateSlots(provider, date).map((time) => ({
    time,
    free: isSlotFree(bookings, provider.id, date, time, durationMin),
    past: isToday && toMin(time) <= nowMin,
  }));
}

/* ---------- booking operations (return new state, never mutate) ---------- */

let uidCounter = 0;
export const uid = (): string =>
  `id-${Date.now().toString(36)}-${(uidCounter++).toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

export function nextTicket(state: AppState, provider: Provider, date: string): { ticket: string; seq: Record<string, number> } {
  const key = `${provider.id}|${date}`;
  const n = (state.ticketSeq[key] ?? 100) + 1;
  const prefix = provider.id.charAt(0).toUpperCase();
  return { ticket: `${prefix}-${n}`, seq: { ...state.ticketSeq, [key]: n } };
}

export type BookResult =
  | { ok: true; state: AppState; booking: Booking }
  | { ok: false; error: 'slot-taken' | 'invalid' };

export function validateBookingInput(name: string, phone: string): string | null {
  if (name.trim().length < 2) return 'name';
  if (!/^[+\d][\d\s-]{6,16}$/.test(phone.trim())) return 'phone';
  return null;
}

export function book(
  state: AppState,
  input: { providerId: string; serviceId: string; customerName: string; phone: string; date: string; time: string; reminder: boolean; mine?: boolean },
): BookResult {
  const provider = state.providers.find((p) => p.id === input.providerId);
  const service = provider?.services.find((s) => s.id === input.serviceId);
  if (!provider || !service || validateBookingInput(input.customerName, input.phone)) {
    return { ok: false, error: 'invalid' };
  }
  if (!generateSlots(provider, input.date).includes(input.time)) return { ok: false, error: 'invalid' };
  // Double-booking guard — checked at write time, not just in the UI.
  if (!isSlotFree(state.bookings, input.providerId, input.date, input.time, service.durationMin)) {
    return { ok: false, error: 'slot-taken' };
  }
  const { ticket, seq } = nextTicket(state, provider, input.date);
  const booking: Booking = {
    id: uid(),
    providerId: input.providerId,
    serviceId: input.serviceId,
    customerName: input.customerName.trim(),
    phone: input.phone.trim(),
    date: input.date,
    time: input.time,
    durationMin: service.durationMin,
    ticket,
    status: 'confirmed',
    createdAt: Date.now(),
    reminder: input.reminder,
    mine: input.mine ?? true,
  };
  return {
    ok: true,
    booking,
    state: { ...state, bookings: [...state.bookings, booking], ticketSeq: seq },
  };
}

/**
 * Cancel a booking, then auto-promote the earliest waitlist entry
 * waiting for that exact provider+date+slot (auto-fill, like
 * ClinicOne/WaitWell). Returns the promoted booking if any.
 */
export function cancelBooking(
  state: AppState,
  bookingId: string,
): { state: AppState; promoted: Booking | null } {
  const target = state.bookings.find((b) => b.id === bookingId);
  if (!target) return { state, promoted: null };
  let next: AppState = {
    ...state,
    bookings: state.bookings.map((b) => (b.id === bookingId ? { ...b, status: 'cancelled' as const } : b)),
  };
  const candidate = [...next.waitlist]
    .filter((w) => w.providerId === target.providerId && w.date === target.date && w.time === target.time)
    .sort((a, b) => a.createdAt - b.createdAt)[0];
  if (!candidate) return { state: next, promoted: null };
  const res = book(next, {
    providerId: candidate.providerId,
    serviceId: candidate.serviceId,
    customerName: candidate.customerName,
    phone: candidate.phone,
    date: candidate.date,
    time: candidate.time,
    reminder: true,
    mine: candidate.mine,
  });
  if (!res.ok) return { state: next, promoted: null };
  next = { ...res.state, waitlist: res.state.waitlist.filter((w) => w.id !== candidate.id) };
  return { state: next, promoted: res.booking };
}

/** Reschedule keeps the ticket, re-checks double-booking for the new slot. */
export function reschedule(
  state: AppState,
  bookingId: string,
  date: string,
  time: string,
): { ok: boolean; state: AppState; error?: 'slot-taken' | 'invalid' } {
  const target = state.bookings.find((b) => b.id === bookingId);
  if (!target) return { ok: false, state, error: 'invalid' };
  const provider = state.providers.find((p) => p.id === target.providerId);
  if (!provider || !generateSlots(provider, date).includes(time)) return { ok: false, state, error: 'invalid' };
  if (!isSlotFree(state.bookings, target.providerId, date, time, target.durationMin, bookingId)) {
    return { ok: false, state, error: 'slot-taken' };
  }
  return {
    ok: true,
    state: {
      ...state,
      bookings: state.bookings.map((b) =>
        b.id === bookingId ? { ...b, date, time, status: 'confirmed' as const } : b,
      ),
    },
  };
}

export function joinWaitlist(
  state: AppState,
  input: Omit<WaitlistEntry, 'id' | 'createdAt'>,
): { state: AppState; entry: WaitlistEntry } {
  const entry: WaitlistEntry = { ...input, id: uid(), createdAt: Date.now() };
  return { state: { ...state, waitlist: [...state.waitlist, entry] }, entry };
}

/* ---------- queue ---------- */

/** Today's live queue for a provider: checked-in first (by ticket), then upcoming. */
export function queueFor(bookings: Booking[], providerId: string, date: string): Booking[] {
  const rank: Record<string, number> = { 'in-service': 0, waiting: 1, confirmed: 2 };
  return bookings
    .filter((b) => b.providerId === providerId && b.date === date && ACTIVE.includes(b.status))
    .sort((a, b) => rank[a.status] - rank[b.status] || toMin(a.time) - toMin(b.time) || a.ticket.localeCompare(b.ticket));
}

/** 1-based position among people still ahead of you (0 = you're being served). */
export function queuePosition(bookings: Booking[], booking: Booking): number {
  const q = queueFor(bookings, booking.providerId, booking.date).filter((b) => b.status !== 'confirmed' || booking.status === 'confirmed');
  const idx = q.findIndex((b) => b.id === booking.id);
  return idx <= 0 ? 0 : idx;
}

export function peopleAhead(bookings: Booking[], booking: Booking): number {
  return queuePosition(bookings, booking);
}

/**
 * Estimated wait = sum of remaining service durations ahead of you
 * + the provider's live delay notice. This is the number real
 * systems (QMyTurn, WaitWell) show so people can wait anywhere.
 */
export function estimateWaitMin(state: AppState, booking: Booking): number {
  const provider = state.providers.find((p) => p.id === booking.providerId);
  const q = queueFor(state.bookings, booking.providerId, booking.date);
  const idx = q.findIndex((b) => b.id === booking.id);
  if (idx <= 0) return 0;
  const ahead = q.slice(0, idx).reduce((sum, b) => sum + (b.status === 'in-service' ? Math.ceil(b.durationMin / 2) : b.durationMin), 0);
  return ahead + (provider?.settings.delayMin ?? 0);
}

/** Provider calls the next checked-in customer; current in-service completes. */
export function callNext(state: AppState, providerId: string, date: string): { state: AppState; called: Booking | null } {
  const q = queueFor(state.bookings, providerId, date);
  const nextUp = q.find((b) => b.status === 'waiting') ?? q.find((b) => b.status === 'confirmed');
  const bookings = state.bookings.map((b) => {
    if (b.providerId === providerId && b.date === date && b.status === 'in-service') {
      return { ...b, status: 'completed' as const };
    }
    if (nextUp && b.id === nextUp.id) return { ...b, status: 'in-service' as const };
    return b;
  });
  return {
    state: { ...state, bookings },
    called: nextUp ? { ...nextUp, status: 'in-service' } : null,
  };
}

export function setStatus(state: AppState, bookingId: string, status: BookingStatus): AppState {
  return { ...state, bookings: state.bookings.map((b) => (b.id === bookingId ? { ...b, status } : b)) };
}

export function rateBooking(state: AppState, bookingId: string, rating: number): AppState {
  const r = Math.min(5, Math.max(1, Math.round(rating)));
  return { ...state, bookings: state.bookings.map((b) => (b.id === bookingId ? { ...b, rating: r } : b)) };
}

/* ---------- statistics ---------- */

export interface Stats {
  total: number;
  today: number;
  completed: number;
  cancelled: number;
  noShow: number;
  waitingNow: number;
  uniqueCustomers: number;
  avgRating: number | null;
  revenue: number; // completed services, demo prices
  completionRate: number; // 0..100
  byHour: { hour: string; count: number }[];
  byStatus: Record<BookingStatus, number>;
}

export function computeStats(state: AppState, providerId?: string, today = todayStr()): Stats {
  const list = state.bookings.filter((b) => !providerId || b.providerId === providerId);
  const byStatus = { confirmed: 0, waiting: 0, 'in-service': 0, completed: 0, cancelled: 0, 'no-show': 0 } as Record<BookingStatus, number>;
  list.forEach((b) => byStatus[b.status]++);
  const rated = list.filter((b) => b.rating);
  const priceOf = (b: Booking): number =>
    state.providers.find((p) => p.id === b.providerId)?.services.find((s) => s.id === b.serviceId)?.price ?? 0;
  const hours = new Map<string, number>();
  list.filter((b) => b.status !== 'cancelled').forEach((b) => {
    const h = b.time.slice(0, 2) + ':00';
    hours.set(h, (hours.get(h) ?? 0) + 1);
  });
  const decided = byStatus.completed + byStatus.cancelled + byStatus['no-show'];
  return {
    total: list.length,
    today: list.filter((b) => b.date === today && b.status !== 'cancelled').length,
    completed: byStatus.completed,
    cancelled: byStatus.cancelled,
    noShow: byStatus['no-show'],
    waitingNow: list.filter((b) => b.date === today && (b.status === 'waiting' || b.status === 'in-service')).length,
    uniqueCustomers: new Set(list.map((b) => b.phone)).size,
    avgRating: rated.length ? Math.round((rated.reduce((s, b) => s + (b.rating ?? 0), 0) / rated.length) * 10) / 10 : null,
    revenue: list.filter((b) => b.status === 'completed').reduce((s, b) => s + priceOf(b), 0),
    completionRate: decided ? Math.round((byStatus.completed / decided) * 100) : 100,
    byHour: [...hours.entries()].sort().map(([hour, count]) => ({ hour, count })),
    byStatus,
  };
}
