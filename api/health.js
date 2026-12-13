/** GET /api/health — liveness probe for the demo API. */
export default function handler(req, res) {
  return res.status(200).json({ ok: true, service: 'queueless-api', demo: true, time: new Date().toISOString() });
}
