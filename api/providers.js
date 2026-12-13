/**
 * GET /api/providers — demo provider catalog (fictional data).
 * The SPA keeps its working state in localStorage; this endpoint
 * shows the Node.js serverless layer a production build would use.
 */
const providers = [
  { id: 'clinic', nameEn: 'Al-Noor Dental Clinic (demo)', kind: 'Dental clinic', rating: 4.8, open: '10:00', close: '22:00', daysOff: [5] },
  { id: 'physio', nameEn: 'Motion Physio Center (demo)', kind: 'Physiotherapy', rating: 4.9, open: '09:00', close: '21:00', daysOff: [5, 6] },
  { id: 'auto', nameEn: 'FastFix Auto Service (demo)', kind: 'Auto maintenance', rating: 4.6, open: '09:00', close: '20:00', daysOff: [0] },
  { id: 'mobile', nameEn: 'PhoneCare Repair Center (demo)', kind: 'Phone repair', rating: 4.7, open: '11:00', close: '23:00', daysOff: [] },
];

export default function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'method-not-allowed' });
  return res.status(200).json({ demo: true, providers });
}
