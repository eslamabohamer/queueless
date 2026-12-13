/** Pure domain rules shared by the API handlers (mirrors src/lib/logic.ts). */

export const ACTIVE = ['confirmed', 'waiting', 'in-service'];
export const STATUSES = [...ACTIVE, 'completed', 'cancelled', 'no-show'];

/** Prior no-shows with the same provider that trigger a repeat-no-show warning. */
export const REPEAT_NO_SHOW_THRESHOLD = 2;

export const toMin = (t) => {
  const [h, m] = String(t).split(':').map(Number);
  return h * 60 + m;
};
export const toTime = (min) =>
  `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

export function todayStr(offsetDays = 0, now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const dayOfWeek = (date) => new Date(`${date}T12:00:00`).getDay();

export function generateSlots(settings, date) {
  if ((settings.daysOff ?? []).includes(dayOfWeek(date))) return [];
  const slots = [];
  for (let t = toMin(settings.openTime); t + settings.slotMin <= toMin(settings.closeTime); t += settings.slotMin) {
    if (settings.breakStart && t >= toMin(settings.breakStart) && t < toMin(settings.breakEnd)) continue;
    slots.push(toTime(t));
  }
  return slots;
}

export function overlaps(a, b) {
  const aStart = toMin(a.time);
  const bStart = toMin(b.time);
  return aStart < bStart + b.durationMin && bStart < aStart + a.durationMin;
}

export function validateBookingInput(name, phone) {
  if (!name || String(name).trim().length < 2) return 'name';
  if (!/^[+\d][\d\s-]{6,16}$/.test(String(phone ?? '').trim())) return 'phone';
  return null;
}

export const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s ?? ''));
export const isTime = (s) => /^\d{2}:\d{2}$/.test(String(s ?? ''));
export const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s ?? '').trim());
