/**
 * QueueLess API client. All data lives in PostgreSQL behind
 * /api/*; localStorage holds only the session token and the
 * language preference.
 */
import type { AppState, Booking, ClientHistory, Provider, Service, WaitlistEntry } from './logic';
import type { Stats } from './logic';

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  phone?: string;
  role: 'provider' | 'client';
  providerId: string | null;
  emailVerified?: boolean;
}

export interface Session {
  token: string;
  user: SessionUser;
}

const LS_SESSION = 'queueless-session';

export function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem(LS_SESSION);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Session;
    return parsed.token && parsed.user ? parsed : null;
  } catch {
    return null;
  }
}

export function saveSession(session: Session | null) {
  try {
    if (session) localStorage.setItem(LS_SESSION, JSON.stringify(session));
    else localStorage.removeItem(LS_SESSION);
  } catch { /* storage blocked */ }
}

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message?: string) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, opts: { method?: string; body?: unknown; token?: string | null } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/${path}`, {
      method: opts.method ?? 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  } catch {
    throw new ApiError(0, 'network-error', 'Network error');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'error', data.message);
  return data as T;
}

export interface StateResponse {
  providers: Provider[];
  bookings: Booking[];
  waitlist: WaitlistEntry[];
  notifications: AppState['notifications'];
  user: SessionUser | null;
}

export const api = {
  health: () => request<{ ok: boolean; database: string; seeded: boolean; mailProviderConfigured?: boolean }>('health'),
  state: (token?: string | null) => request<StateResponse>('state', { token }),
  stats: (providerId?: string) =>
    request<{ stats: Stats }>(`stats${providerId ? `?providerId=${encodeURIComponent(providerId)}` : ''}`),
  register: (body: Record<string, unknown>) =>
    request<{ token: string; user: SessionUser; verificationEmail?: string }>('auth/register', { method: 'POST', body }),
  login: (email: string, password: string) =>
    request<{ token: string; user: SessionUser }>('auth/login', { method: 'POST', body: { email, password } }),
  requestPasswordReset: (email: string) =>
    request<{ ok: boolean }>('auth/request-password-reset', { method: 'POST', body: { email } }),
  resetPassword: (token: string, newPassword: string) =>
    request<{ ok: boolean }>('auth/reset-password', { method: 'POST', body: { token, newPassword } }),
  verifyEmail: (token: string) =>
    request<{ ok: boolean; emailVerified: boolean }>('auth/verify-email', { method: 'POST', body: { token } }),
  resendVerification: (token: string) =>
    request<{ ok: boolean; alreadyVerified?: boolean; verificationEmail?: string }>(
      'auth/resend-verification', { method: 'POST', token, body: {} }),
  logout: (token: string) => request('auth/logout', { method: 'POST', token, body: {} }),
  updateProfile: (token: string, body: Record<string, unknown>) =>
    request<{ token: string; user: SessionUser }>('auth/profile', { method: 'PUT', token, body }),
  searchProviders: (q: string) =>
    request<{ providers: Provider[] }>(`providers?q=${encodeURIComponent(q)}`),
  book: (token: string, body: Record<string, unknown>) =>
    request<{ booking: Booking }>('bookings', { method: 'POST', token, body }),
  cancelBooking: (token: string, id: string) =>
    request<{ promoted: Booking | null }>(`bookings/${id}/cancel`, { method: 'POST', token, body: {} }),
  rescheduleBooking: (token: string, id: string, date: string, time: string) =>
    request(`bookings/${id}/reschedule`, { method: 'POST', token, body: { date, time } }),
  checkinBooking: (token: string, id: string) =>
    request(`bookings/${id}/checkin`, { method: 'POST', token, body: {} }),
  rateBooking: (token: string, id: string, rating: number) =>
    request(`bookings/${id}/rate`, { method: 'POST', token, body: { rating } }),
  setBookingStatus: (token: string, id: string, status: 'completed' | 'no-show') =>
    request(`bookings/${id}/status`, { method: 'POST', token, body: { status } }),
  joinWaitlist: (token: string, body: Record<string, unknown>) =>
    request<{ entry: WaitlistEntry }>('waitlist', { method: 'POST', token, body }),
  leaveWaitlist: (token: string, id: string) =>
    request(`waitlist/${id}`, { method: 'DELETE', token }),
  updateSettings: (token: string, providerId: string, settings: Provider['settings']) =>
    request(`providers/${providerId}/settings`, { method: 'PUT', token, body: settings }),
  broadcastDelay: (token: string, providerId: string, delayMin: number) =>
    request(`providers/${providerId}/delay`, { method: 'POST', token, body: { delayMin } }),
  callNext: (token: string, providerId: string) =>
    request<{ called: Booking | null }>(`providers/${providerId}/call-next`, { method: 'POST', token, body: {} }),
  clientHistory: (token: string, providerId: string) =>
    request<ClientHistory>(`providers/${providerId}/client-history`, { token }),
  createService: (token: string, providerId: string, body: Omit<Service, 'id' | 'active'>) =>
    request<{ service: Service }>(`providers/${providerId}/services`, { method: 'POST', token, body }),
  updateService: (token: string, providerId: string, serviceId: string, body: Omit<Service, 'id' | 'active'>) =>
    request<{ service: Service }>(`providers/${providerId}/services/${serviceId}`, { method: 'PUT', token, body }),
  deactivateService: (token: string, providerId: string, serviceId: string) =>
    request<{ service: Service }>(`providers/${providerId}/services/${serviceId}/deactivate`, { method: 'POST', token, body: {} }),
  reactivateService: (token: string, providerId: string, serviceId: string) =>
    request<{ service: Service }>(`providers/${providerId}/services/${serviceId}/reactivate`, { method: 'POST', token, body: {} }),
  markNotificationsRead: (token: string) =>
    request('notifications/read', { method: 'POST', token, body: {} }),
};

export const DEMO_PROVIDER = { email: 'provider@queueless.demo', password: 'demo1234' };
export const DEMO_CLIENT = { email: 'client@queueless.demo', password: 'demo1234' };
