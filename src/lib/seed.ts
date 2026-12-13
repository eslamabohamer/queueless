import type { AppState, Booking, Provider } from './logic';
import { todayStr, uid } from './logic';

/**
 * In-memory fixture mirroring the catalog the API seeds into
 * PostgreSQL (api/_lib/seed-data.js). Used by unit tests only —
 * the running app reads everything from the API.
 */

const providers: Provider[] = [
  {
    id: 'clinic',
    nameAr: 'عيادة النور لطب الأسنان',
    nameEn: 'Al-Noor Dental Clinic',
    kindAr: 'عيادة أسنان',
    kindEn: 'Dental clinic',
    areaAr: 'مدينة نصر',
    areaEn: 'Nasr City',
    rating: 4.8,
    services: [
      { id: 'checkup', nameAr: 'كشف وفحص', nameEn: 'Checkup & exam', durationMin: 30, price: 300 },
      { id: 'cleaning', nameAr: 'تنظيف وتلميع', nameEn: 'Cleaning & polish', durationMin: 30, price: 450 },
      { id: 'filling', nameAr: 'حشو تجميلي', nameEn: 'Cosmetic filling', durationMin: 60, price: 900 },
    ],
    settings: { openTime: '10:00', closeTime: '22:00', breakStart: '15:00', breakEnd: '16:00', slotMin: 30, daysOff: [5], delayMin: 10 },
  },
  {
    id: 'physio',
    nameAr: 'مركز الحركة للعلاج الطبيعي',
    nameEn: 'Motion Physio Center',
    kindAr: 'علاج طبيعي',
    kindEn: 'Physiotherapy',
    areaAr: 'المعادي',
    areaEn: 'Maadi',
    rating: 4.9,
    services: [
      { id: 'session', nameAr: 'جلسة علاج طبيعي', nameEn: 'Physio session', durationMin: 60, price: 500 },
      { id: 'assessment', nameAr: 'تقييم أولي', nameEn: 'Initial assessment', durationMin: 30, price: 350 },
    ],
    settings: { openTime: '09:00', closeTime: '21:00', breakStart: '14:00', breakEnd: '15:00', slotMin: 30, daysOff: [5, 6], delayMin: 0 },
  },
  {
    id: 'auto',
    nameAr: 'مركز الصيانة السريعة للسيارات',
    nameEn: 'FastFix Auto Service',
    kindAr: 'صيانة سيارات',
    kindEn: 'Auto maintenance',
    areaAr: '٦ أكتوبر',
    areaEn: '6th of October',
    rating: 4.6,
    services: [
      { id: 'oil', nameAr: 'تغيير زيت وفلاتر', nameEn: 'Oil & filters', durationMin: 30, price: 650 },
      { id: 'inspection', nameAr: 'فحص شامل', nameEn: 'Full inspection', durationMin: 60, price: 800 },
      { id: 'brakes', nameAr: 'صيانة فرامل', nameEn: 'Brake service', durationMin: 60, price: 1200 },
    ],
    settings: { openTime: '09:00', closeTime: '20:00', breakStart: '13:00', breakEnd: '14:00', slotMin: 30, daysOff: [0], delayMin: 15 },
  },
  {
    id: 'mobile',
    nameAr: 'مركز إصلاح الهواتف',
    nameEn: 'PhoneCare Repair Center',
    kindAr: 'صيانة هواتف',
    kindEn: 'Phone repair',
    areaAr: 'وسط البلد',
    areaEn: 'Downtown',
    rating: 4.7,
    services: [
      { id: 'screen', nameAr: 'تغيير شاشة', nameEn: 'Screen replacement', durationMin: 60, price: 1500 },
      { id: 'battery', nameAr: 'تغيير بطارية', nameEn: 'Battery replacement', durationMin: 30, price: 700 },
      { id: 'diagnosis', nameAr: 'تشخيص عطل', nameEn: 'Fault diagnosis', durationMin: 30, price: 150 },
    ],
    settings: { openTime: '11:00', closeTime: '23:00', breakStart: '', breakEnd: '', slotMin: 30, daysOff: [], delayMin: 0 },
  },
];

const names = [
  'سارة محمود', 'عمر خالد', 'منى حسن', 'كريم عادل', 'هبة سامي',
  'يوسف ناصر', 'نور الهدى', 'طارق فؤاد', 'ريم وليد', 'حسام الدين',
  'دينا أشرف', 'زياد عمرو',
];

function mk(
  providerId: string,
  serviceId: string,
  i: number,
  date: string,
  time: string,
  durationMin: number,
  ticket: string,
  status: Booking['status'],
  rating?: number,
): Booking {
  return {
    id: uid(),
    providerId,
    serviceId,
    customerName: `${names[i % names.length]}`,
    phone: `0100-000-00${String(10 + i)}`,
    date,
    time,
    durationMin,
    ticket,
    status,
    createdAt: Date.now() - i * 3600_000,
    reminder: i % 2 === 0,
    rating,
    mine: false,
  };
}

export function seedState(): AppState {
  const today = todayStr(0);
  const tomorrow = todayStr(1);
  const yesterday = todayStr(-1);
  const bookings: Booking[] = [
    // Clinic — a living queue right now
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
    // Physio
    mk('physio', 'session', 1, today, '09:00', 60, 'P-101', 'completed', 5),
    mk('physio', 'assessment', 2, today, '10:00', 30, 'P-102', 'in-service'),
    mk('physio', 'session', 3, today, '10:30', 60, 'P-103', 'waiting'),
    mk('physio', 'session', 4, today, '12:00', 60, 'P-104', 'confirmed'),
    mk('physio', 'assessment', 5, tomorrow, '09:30', 30, 'P-101', 'confirmed'),
    // Auto
    mk('auto', 'oil', 6, today, '09:00', 30, 'A-101', 'completed', 4),
    mk('auto', 'inspection', 7, today, '09:30', 60, 'A-102', 'in-service'),
    mk('auto', 'oil', 8, today, '10:30', 30, 'A-103', 'waiting'),
    mk('auto', 'brakes', 9, today, '14:00', 60, 'A-104', 'confirmed'),
    // Mobile
    mk('mobile', 'diagnosis', 10, today, '11:00', 30, 'M-101', 'in-service'),
    mk('mobile', 'battery', 11, today, '11:30', 30, 'M-102', 'waiting'),
    mk('mobile', 'screen', 0, today, '12:00', 60, 'M-103', 'confirmed'),
    // The demo client's own visit history (completed / cancelled),
    // so "My visit history + Book again" has something to show.
    { ...mk('clinic', 'cleaning', 3, yesterday, '11:00', 30, 'C-098', 'completed', 5),
      customerName: 'عميل تجريبي', phone: '0100-000-0001', mine: true },
    { ...mk('physio', 'session', 4, todayStr(-2), '10:00', 60, 'P-099', 'completed', 5),
      customerName: 'عميل تجريبي', phone: '0100-000-0001', mine: true },
    { ...mk('auto', 'oil', 5, todayStr(-3), '09:30', 30, 'A-099', 'cancelled'),
      customerName: 'عميل تجريبي', phone: '0100-000-0001', mine: true },
  ];
  return {
    providers,
    bookings,
    waitlist: [
      {
        id: uid(),
        providerId: 'clinic',
        serviceId: 'checkup',
        customerName: 'ليلى إبراهيم',
        phone: '0100-000-0099',
        date: today,
        time: '11:30',
        createdAt: Date.now() - 1800_000,
        mine: false,
      },
    ],
    notifications: [],
    ticketSeq: {
      [`clinic|${today}`]: 108,
      [`physio|${today}`]: 104,
      [`auto|${today}`]: 104,
      [`mobile|${today}`]: 103,
      [`clinic|${tomorrow}`]: 101,
      [`physio|${tomorrow}`]: 101,
    },
  };
}

export const DEMO_PROVIDER = { email: 'provider@queueless.demo', password: 'demo1234' };
export const DEMO_CLIENT = { email: 'client@queueless.demo', password: 'demo1234' };
