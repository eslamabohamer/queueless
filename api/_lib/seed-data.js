/**
 * Initial catalog seeded into PostgreSQL exactly once (guarded by
 * the queueless.meta 'seeded' flag). Real rows in the database —
 * providers can change their hours/delay and every booking made
 * against them is stored permanently.
 */

export const DEMO_PROVIDER = { email: 'provider@queueless.demo', password: 'demo1234', name: 'مدير عيادة النور' };
export const DEMO_CLIENT = { email: 'client@queueless.demo', password: 'demo1234', name: 'عميل تجريبي', phone: '0100-000-0001' };

export const SEED_PROVIDERS = [
  {
    id: 'clinic',
    nameAr: 'عيادة النور لطب الأسنان', nameEn: 'Al-Noor Dental Clinic',
    kindAr: 'عيادة أسنان', kindEn: 'Dental clinic',
    areaAr: 'مدينة نصر', areaEn: 'Nasr City', rating: 4.8,
    services: [
      { id: 'checkup', nameAr: 'كشف وفحص', nameEn: 'Checkup & exam', durationMin: 30, price: 300 },
      { id: 'cleaning', nameAr: 'تنظيف وتلميع', nameEn: 'Cleaning & polish', durationMin: 30, price: 450 },
      { id: 'filling', nameAr: 'حشو تجميلي', nameEn: 'Cosmetic filling', durationMin: 60, price: 900 },
    ],
    settings: { openTime: '10:00', closeTime: '22:00', breakStart: '15:00', breakEnd: '16:00', slotMin: 30, daysOff: [5], delayMin: 10 },
  },
  {
    id: 'physio',
    nameAr: 'مركز الحركة للعلاج الطبيعي', nameEn: 'Motion Physio Center',
    kindAr: 'علاج طبيعي', kindEn: 'Physiotherapy',
    areaAr: 'المعادي', areaEn: 'Maadi', rating: 4.9,
    services: [
      { id: 'session', nameAr: 'جلسة علاج طبيعي', nameEn: 'Physio session', durationMin: 60, price: 500 },
      { id: 'assessment', nameAr: 'تقييم أولي', nameEn: 'Initial assessment', durationMin: 30, price: 350 },
    ],
    settings: { openTime: '09:00', closeTime: '21:00', breakStart: '14:00', breakEnd: '15:00', slotMin: 30, daysOff: [5, 6], delayMin: 0 },
  },
  {
    id: 'auto',
    nameAr: 'مركز الصيانة السريعة للسيارات', nameEn: 'FastFix Auto Service',
    kindAr: 'صيانة سيارات', kindEn: 'Auto maintenance',
    areaAr: '٦ أكتوبر', areaEn: '6th of October', rating: 4.6,
    services: [
      { id: 'oil', nameAr: 'تغيير زيت وفلاتر', nameEn: 'Oil & filters', durationMin: 30, price: 650 },
      { id: 'inspection', nameAr: 'فحص شامل', nameEn: 'Full inspection', durationMin: 60, price: 800 },
      { id: 'brakes', nameAr: 'صيانة فرامل', nameEn: 'Brake service', durationMin: 60, price: 1200 },
    ],
    settings: { openTime: '09:00', closeTime: '20:00', breakStart: '13:00', breakEnd: '14:00', slotMin: 30, daysOff: [0], delayMin: 15 },
  },
  {
    id: 'mobile',
    nameAr: 'مركز إصلاح الهواتف', nameEn: 'PhoneCare Repair Center',
    kindAr: 'صيانة هواتف', kindEn: 'Phone repair',
    areaAr: 'وسط البلد', areaEn: 'Downtown', rating: 4.7,
    services: [
      { id: 'screen', nameAr: 'تغيير شاشة', nameEn: 'Screen replacement', durationMin: 60, price: 1500 },
      { id: 'battery', nameAr: 'تغيير بطارية', nameEn: 'Battery replacement', durationMin: 30, price: 700 },
      { id: 'diagnosis', nameAr: 'تشخيص عطل', nameEn: 'Fault diagnosis', durationMin: 30, price: 150 },
    ],
    settings: { openTime: '11:00', closeTime: '23:00', breakStart: '', breakEnd: '', slotMin: 30, daysOff: [], delayMin: 0 },
  },
];

const NAMES = [
  'سارة محمود', 'عمر خالد', 'منى حسن', 'كريم عادل', 'هبة سامي',
  'يوسف ناصر', 'نور الهدى', 'طارق فؤاد', 'ريم وليد', 'حسام الدين',
  'دينا أشرف', 'زياد عمرو',
];

export function dateStr(offsetDays = 0, now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Seed bookings relative to the seed day so the live queue, stats
 * and the demo client's visit history have real rows to show.
 * `clientId` owns the history rows; the rest are walk-in customers.
 */
export function seedBookings(clientId, now = new Date()) {
  const today = dateStr(0, now);
  const tomorrow = dateStr(1, now);
  const yesterday = dateStr(-1, now);
  const mk = (providerId, serviceId, i, date, time, durationMin, ticket, status, rating) => ({
    providerId, serviceId, userId: null,
    customerName: NAMES[i % NAMES.length],
    phone: `0100-000-00${String(10 + i)}`,
    date, time, durationMin, ticket, status,
    reminder: i % 2 === 0, rating: rating ?? null,
    createdAt: now.getTime() - i * 3600_000,
  });
  const rows = [
    mk('clinic', 'checkup', 0, today, '10:00', 30, 'C-101', 'completed', 5),
    mk('clinic', 'cleaning', 1, today, '10:30', 30, 'C-102', 'completed', 4),
    mk('clinic', 'checkup', 2, today, '11:00', 30, 'C-103', 'in-service'),
    mk('clinic', 'filling', 3, today, '11:30', 60, 'C-104', 'waiting'),
    mk('clinic', 'checkup', 4, today, '12:30', 30, 'C-105', 'waiting'),
    mk('clinic', 'cleaning', 5, today, '13:00', 30, 'C-106', 'confirmed'),
    mk('clinic', 'checkup', 6, today, '16:00', 30, 'C-107', 'confirmed'),
    mk('clinic', 'checkup', 7, today, '16:30', 30, 'C-108', 'cancelled'),
    mk('clinic', 'cleaning', 8, tomorrow, '10:00', 30, 'C-101', 'confirmed'),
    mk('clinic', 'checkup', 9, yesterday, '12:00', 30, 'C-099', 'completed', 5),
    mk('clinic', 'checkup', 10, yesterday, '13:00', 30, 'C-100', 'no-show'),
    mk('physio', 'session', 1, today, '09:00', 60, 'P-101', 'completed', 5),
    mk('physio', 'assessment', 2, today, '10:00', 30, 'P-102', 'in-service'),
    mk('physio', 'session', 3, today, '10:30', 60, 'P-103', 'waiting'),
    mk('physio', 'session', 4, today, '12:00', 60, 'P-104', 'confirmed'),
    mk('physio', 'assessment', 5, tomorrow, '09:30', 30, 'P-101', 'confirmed'),
    mk('auto', 'oil', 6, today, '09:00', 30, 'A-101', 'completed', 4),
    mk('auto', 'inspection', 7, today, '09:30', 60, 'A-102', 'in-service'),
    mk('auto', 'oil', 8, today, '10:30', 30, 'A-103', 'waiting'),
    mk('auto', 'brakes', 9, today, '14:00', 60, 'A-104', 'confirmed'),
    mk('mobile', 'diagnosis', 10, today, '11:00', 30, 'M-101', 'in-service'),
    mk('mobile', 'battery', 11, today, '11:30', 30, 'M-102', 'waiting'),
    mk('mobile', 'screen', 0, today, '12:00', 60, 'M-103', 'confirmed'),
    // Demo client's own visit history (rebooking + ratings have real rows).
    { ...mk('clinic', 'cleaning', 3, yesterday, '11:00', 30, 'C-098', 'completed', 5), userId: clientId, customerName: DEMO_CLIENT.name, phone: DEMO_CLIENT.phone },
    { ...mk('physio', 'session', 4, dateStr(-2, now), '10:00', 60, 'P-099', 'completed', 5), userId: clientId, customerName: DEMO_CLIENT.name, phone: DEMO_CLIENT.phone },
    { ...mk('auto', 'oil', 5, dateStr(-3, now), '09:30', 30, 'A-099', 'cancelled'), userId: clientId, customerName: DEMO_CLIENT.name, phone: DEMO_CLIENT.phone },
  ];
  const waitlist = [{
    providerId: 'clinic', serviceId: 'checkup', userId: null,
    customerName: 'ليلى إبراهيم', phone: '0100-000-0099',
    date: today, time: '11:30', createdAt: now.getTime() - 1800_000,
  }];
  const ticketSeq = [
    ['clinic', today, 108], ['physio', today, 104], ['auto', today, 104], ['mobile', today, 103],
    ['clinic', tomorrow, 101], ['physio', tomorrow, 101],
  ];
  return { rows, waitlist, ticketSeq };
}
