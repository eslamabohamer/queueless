/**
 * POST /api/book — server-side double-booking guard (demo).
 * Body: { providerId, date, time, durationMin, customerName }
 * Returns 201 with a ticket, or 409 when the slot overlaps an
 * existing active booking. Storage is in-memory per instance —
 * a production build would swap this for a database with a
 * unique/overlap constraint. All data is fictional demo data.
 */
const bookings = globalThis.__queuelessBookings ?? (globalThis.__queuelessBookings = []);
let seq = 200;

const toMin = (t) => {
  const [h, m] = String(t).split(':').map(Number);
  return h * 60 + m;
};

export default function handler(req, res) {
  if (req.method === 'GET') {
    return res.status(200).json({ demo: true, count: bookings.length, bookings });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'method-not-allowed' });

  const { providerId, date, time, durationMin = 30, customerName } = req.body ?? {};
  if (!providerId || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? '') || !/^\d{2}:\d{2}$/.test(time ?? '') || !customerName) {
    return res.status(400).json({ error: 'invalid-input', hint: 'providerId, date (YYYY-MM-DD), time (HH:MM), customerName required' });
  }
  const start = toMin(time);
  const clash = bookings.some(
    (b) => b.providerId === providerId && b.date === date &&
      start < toMin(b.time) + b.durationMin && toMin(b.time) < start + durationMin,
  );
  if (clash) return res.status(409).json({ error: 'slot-taken', message: 'Double-booking prevented: slot overlaps an existing booking.' });

  seq += 1;
  const booking = {
    id: `api-${seq}`,
    ticket: `${String(providerId).charAt(0).toUpperCase()}-${seq}`,
    providerId, date, time, durationMin, customerName, status: 'confirmed', demo: true,
  };
  bookings.push(booking);
  return res.status(201).json({ ok: true, booking });
}
