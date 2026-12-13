/**
 * QueueLess API entry point (Vercel Node serverless function).
 * All /api/* traffic is rewritten here by vercel.json and routed
 * in api/_lib/handlers.js against PostgreSQL (DATABASE_URL).
 */
import { handleApi } from './_lib/handlers.js';

export default function handler(req, res) {
  return handleApi(req, res);
}
