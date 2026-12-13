import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type AppState, type Booking, type ClientHistory, type Lang, type Provider, type RebookPlan, type Service, type Stats as StatsData,
  activeServices, bookingIcsFilename, buildBookingIcs, buildDayScheduleCsv, computeStats,
  dayOfWeek, dayScheduleCsvFilename, estimateWaitMin, isCalendarExportable,
  isServiceActive, peopleAhead, queueFor, rebookPlan, slotStates, todayStr, validateBookingInput, visitHistory,
} from './lib/logic';
import { dict } from './lib/i18n';
import {
  ApiError, DEMO_CLIENT, DEMO_PROVIDER, api, loadSession, saveSession,
  type Session,
} from './lib/api';

type View = 'home' | 'book' | 'mine' | 'dashboard' | 'stats' | 'auth' | 'profile';
const LS_LANG = 'queueless-lang';

const emptyState: AppState = { providers: [], bookings: [], waitlist: [], notifications: [], ticketSeq: {} };

export default function App() {
  const [lang, setLang] = useState<Lang>(() => (localStorage.getItem(LS_LANG) === 'en' ? 'en' : 'ar'));
  const [state, setState] = useState<AppState>(emptyState);
  const [session, setSession] = useState<Session | null>(loadSession);
  const [view, setView] = useState<View>('home');
  const [drawer, setDrawer] = useState(false);
  const [bookProvider, setBookProvider] = useState<string>('clinic');
  const [bookPrefill, setBookPrefill] = useState<(RebookPlan & { nonce: number }) | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [resetToken, setResetToken] = useState<string | null>(null);
  const [verifyState, setVerifyState] = useState<'verifying' | 'ok' | 'err' | null>(null);
  const [authNotice, setAuthNotice] = useState<'sent' | 'queued' | null>(null);
  const deepLinkHandled = useRef(false);
  const t = dict[lang];
  const ar = lang === 'ar';
  const sessionRef = useRef(session);
  sessionRef.current = session;

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = ar ? 'rtl' : 'ltr';
    localStorage.setItem(LS_LANG, lang);
  }, [lang, ar]);

  const refresh = useCallback(async () => {
    try {
      const data = await api.state(sessionRef.current?.token);
      setState({
        providers: data.providers, bookings: data.bookings,
        waitlist: data.waitlist, notifications: data.notifications, ticketSeq: {},
      });
      // Keep the stored session in sync with the server (name, role,
      // email-verification state); a token the server no longer
      // recognises (e.g. revoked by a password reset) signs us out.
      const current = sessionRef.current;
      if (current && !data.user) {
        setSession(null);
        saveSession(null);
      } else if (current && data.user && JSON.stringify(current.user) !== JSON.stringify(data.user)) {
        const synced = { token: current.token, user: { ...current.user, ...data.user } };
        setSession(synced);
        saveSession(synced);
      }
      setLoadError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setSession(null);
        saveSession(null);
      }
      setLoadError(err instanceof ApiError ? err : new ApiError(0, 'network-error'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh, session?.token]);

  /* Shareable provider links: #/provider/<id> opens booking for them. */
  useEffect(() => {
    const match = /^#\/provider\/([\w-]+)$/.exec(window.location.hash);
    if (match) { setBookProvider(match[1]); setView('book'); }
  }, []);

  /* Email deep links: ?verify_token=… confirms the address on load;
     ?reset_token=… opens the new-password form. Tokens are stripped
     from the URL immediately so they do not linger in history. */
  useEffect(() => {
    if (deepLinkHandled.current) return;
    deepLinkHandled.current = true;
    const params = new URLSearchParams(window.location.search);
    const verifyToken = params.get('verify_token');
    const reset = params.get('reset_token');
    if (!verifyToken && !reset) return;
    params.delete('verify_token');
    params.delete('reset_token');
    const qs = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`);
    if (reset) {
      setResetToken(reset);
      setView('auth');
    }
    if (verifyToken) {
      setVerifyState('verifying');
      api.verifyEmail(verifyToken)
        .then(() => {
          setVerifyState('ok');
          const current = sessionRef.current;
          if (current) {
            const synced = { ...current, user: { ...current.user, emailVerified: true } };
            setSession(synced);
            saveSession(synced);
          }
        })
        .catch(() => setVerifyState('err'));
    }
  }, []);

  /* Live queue: poll the API so positions/waits stay current and
     bookings made from another device appear here. */
  useEffect(() => {
    const id = setInterval(() => { if (!document.hidden) void refresh(); }, 20_000);
    return () => clearInterval(id);
  }, [refresh]);

  const onAuth = (s: Session, verificationEmail?: string) => {
    setSession(s);
    saveSession(s);
    setResetToken(null);
    if (verificationEmail) setAuthNotice(verificationEmail === 'sent' ? 'sent' : 'queued');
    setView(s.user.role === 'provider' ? 'dashboard' : 'mine');
    window.scrollTo({ top: 0 });
  };
  const onLogout = async () => {
    if (session) { try { await api.logout(session.token); } catch { /* stateless JWT */ } }
    setSession(null);
    saveSession(null);
    setView('home');
  };

  const unread = state.notifications.filter((n) => n.mine && !n.read).length;
  const goBook = (providerId: string) => { setBookPrefill(null); setBookProvider(providerId); setView('book'); window.scrollTo({ top: 0 }); };
  const goRebook = (plan: RebookPlan) => {
    setBookProvider(plan.providerId);
    setBookPrefill({ ...plan, nonce: Date.now() });
    setView('book'); window.scrollTo({ top: 0 });
  };
  const nav = (v: View) => { setView(v); window.scrollTo({ top: 0 }); };

  return (
    <>
      <a className="skip" href="#main">{t.skipToContent}</a>
      <header className="top">
        <div className="wrap top-in">
          <a className="logo" href="#" onClick={(e) => { e.preventDefault(); nav('home'); }} aria-label="QueueLess">
            <span className="logo-badge" aria-hidden="true">Q</span>
            QueueLess
          </a>
          <span className="demo-badge">{t.liveBadge}</span>
          <nav className="main" aria-label={ar ? 'التنقل الرئيسي' : 'Main navigation'}>
            {([['home', t.navHome], ['book', t.navBook], ['mine', t.navMine], ['dashboard', t.navDashboard], ['stats', t.navStats]] as [View, string][]).map(([v, label]) => (
              <button key={v} onClick={() => nav(v)} aria-current={view === v ? 'page' : undefined}>{label}</button>
            ))}
          </nav>
          {session
            ? (
              <span className="chip ok" title={session.user.email}>
                {t.welcomeBack}، {session.user.name}
                <button className="btn small" style={{ marginInlineStart: 8 }} onClick={() => nav('profile')}>👤 {t.profile}</button>
                <button className="btn small" style={{ marginInlineStart: 8 }} onClick={() => void onLogout()}>{t.logout}</button>
              </span>
            )
            : <button className="btn small primary" onClick={() => nav('auth')}>🔐 {t.login}</button>}
          <button className="icon-btn" onClick={() => setDrawer(true)} aria-label={`${t.notifications} (${unread})`}>
            🔔{unread > 0 && <span className="badge-dot" aria-hidden="true">{unread}</span>}
          </button>
          <button className="icon-btn" onClick={() => setLang(ar ? 'en' : 'ar')} lang={ar ? 'en' : 'ar'}>
            {t.langToggle}
          </button>
        </div>
      </header>

      <main id="main" className="wrap">
        {verifyState && (
          <div className={verifyState === 'err' ? 'err-msg auth-banner' : 'ok-msg auth-banner'}
            role={verifyState === 'err' ? 'alert' : 'status'} aria-live="polite">
            <span>{verifyState === 'verifying' ? `⏳ ${t.verifyingEmail}` : verifyState === 'ok' ? `✅ ${t.verifySuccess}` : `⚠️ ${t.verifyInvalid}`}</span>
            {verifyState !== 'verifying' && (
              <button type="button" className="btn small" aria-label={t.dismiss} onClick={() => setVerifyState(null)}>✕</button>
            )}
          </div>
        )}
        {authNotice && (
          <div className="ok-msg auth-banner" role="status" aria-live="polite">
            <span>✉️ {authNotice === 'sent' ? t.verificationSentNotice : t.verificationQueuedNotice}</span>
            <button type="button" className="btn small" aria-label={t.dismiss} onClick={() => setAuthNotice(null)}>✕</button>
          </div>
        )}
        {session && session.user.emailVerified === false && (
          <UnverifiedBanner
            lang={lang} session={session}
            onVerified={() => {
              const synced = { ...session, user: { ...session.user, emailVerified: true } };
              setSession(synced);
              saveSession(synced);
            }}
          />
        )}
        {view === 'auth' && (
          <AuthView
            key={resetToken ? 'reset' : 'auth'}
            lang={lang} onAuth={onAuth} resetToken={resetToken}
            onResetDone={() => setResetToken(null)}
          />
        )}
        {view !== 'auth' && loading && state.providers.length === 0 && (
          <section className="block"><div className="empty"><div className="big" aria-hidden="true">⏳</div><p>{t.loading}</p></div></section>
        )}
        {view !== 'auth' && !loading && loadError && state.providers.length === 0 && (
          <section className="block">
            <div className="empty" role="alert">
              <div className="big" aria-hidden="true">⚠️</div>
              <p>{loadError.code === 'database-not-configured' ? t.dbPending : t.loadError}</p>
              <button className="btn primary" onClick={() => { setLoading(true); void refresh(); }}>{t.retry}</button>
            </div>
          </section>
        )}
        {state.providers.length > 0 && (
          <>
            {view === 'home' && <Home state={state} lang={lang} onBook={goBook} onQueue={() => document.getElementById('board')?.scrollIntoView({ behavior: 'smooth' })} />}
            {view === 'book' && (
              <BookView
                key={bookPrefill ? `rebook-${bookPrefill.nonce}` : bookProvider}
                state={state} lang={lang} session={session} initialProvider={bookProvider}
                prefill={bookPrefill ?? undefined}
                refresh={refresh} onDone={() => nav('mine')} onAuth={() => nav('auth')}
              />
            )}
            {view === 'mine' && (
              session
                ? <Mine state={state} lang={lang} session={session} refresh={refresh} onBook={() => nav('book')} onRebook={goRebook} />
                : <SignInPrompt lang={lang} text={t.signInToView} onAuth={() => nav('auth')} />
            )}
            {view === 'dashboard' && (
              !session
                ? <SignInPrompt lang={lang} text={t.signInToView} onAuth={() => nav('auth')} />
                : session.user.role !== 'provider' || !session.user.providerId
                  ? <section className="block"><div className="empty"><div className="big" aria-hidden="true">🛎️</div><p>{t.providerOnly}</p></div></section>
                  : <Dashboard state={state} lang={lang} session={session} refresh={refresh} onLogout={() => void onLogout()} />
            )}
            {view === 'stats' && <Stats state={state} lang={lang} />}
            {view === 'profile' && session && (
              <ProfileView lang={lang} session={session} onSaved={(s2) => { setSession(s2); saveSession(s2); }} />
            )}
          </>
        )}
      </main>

      <footer>
        <div className="wrap">
          <p>{t.footerNote}</p>
          <p className="mono" dir="ltr">QueueLess · React + TypeScript + Node.js + PostgreSQL · AR/EN RTL</p>
        </div>
      </footer>

      {drawer && (
        <>
          <div className="drawer-backdrop" onClick={() => setDrawer(false)} aria-hidden="true" />
          <aside className="drawer" role="dialog" aria-modal="true" aria-label={t.notifications}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={{ margin: 0 }}>{t.notifications}</h2>
              <button className="icon-btn" onClick={() => setDrawer(false)} aria-label={t.close}>✕</button>
            </div>
            <button
              className="btn small" style={{ margin: '14px 0' }}
              disabled={!session}
              onClick={async () => { if (session) { await api.markNotificationsRead(session.token); await refresh(); } }}
            >{t.markRead}</button>
            {state.notifications.filter((n) => n.mine).length === 0 && <p>{t.noNotifications}</p>}
            {state.notifications.filter((n) => n.mine).map((n) => (
              <article key={n.id} className={`notif${n.read ? '' : ' unread'}`}>
                <div>{ar ? n.textAr : n.textEn}</div>
                <time dateTime={new Date(n.at).toISOString()}>
                  {new Date(n.at).toLocaleString(ar ? 'ar-EG' : 'en-GB', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })}
                </time>
              </article>
            ))}
          </aside>
        </>
      )}
    </>
  );
}

const pname = (p: Provider, lang: Lang) => (lang === 'ar' ? p.nameAr : p.nameEn);
const sname = (p: Provider, serviceId: string, lang: Lang) => {
  const s = p.services.find((x) => x.id === serviceId);
  return s ? (lang === 'ar' ? s.nameAr : s.nameEn) : serviceId;
};
function statusLabel(status: Booking['status'], lang: Lang): string {
  const t = dict[lang];
  return { confirmed: t.statusConfirmed, waiting: t.statusWaiting, 'in-service': t.statusInService, completed: t.statusCompleted, cancelled: t.statusCancelled, 'no-show': t.statusNoShow }[status];
}

function printWithMode(mode: 'ticket' | 'schedule', target?: Element | null) {
  target?.classList.add('print-target');
  document.body.dataset.print = mode;
  const cleanup = () => {
    target?.classList.remove('print-target');
    delete document.body.dataset.print;
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup);
  window.print();
}

function SignInPrompt({ lang, text, onAuth }: { lang: Lang; text: string; onAuth: () => void }) {
  const t = dict[lang];
  return (
    <section className="block">
      <div className="empty">
        <div className="big" aria-hidden="true">🔐</div>
        <p>{text}</p>
        <p className="mono" dir="ltr">{DEMO_CLIENT.email} / {DEMO_CLIENT.password}</p>
        <button className="btn primary" onClick={onAuth}>{t.login}</button>
      </div>
    </section>
  );
}

/* ---------------- Auth ---------------- */

function UnverifiedBanner({ lang, session, onVerified }: {
  lang: Lang; session: Session; onVerified: () => void;
}) {
  const t = dict[lang];
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <div className="err-msg auth-banner" role="status">
      <span>✉️ {t.unverifiedBanner}</span>
      <button
        type="button" className="btn small" disabled={busy}
        onClick={async () => {
          setBusy(true); setMsg(''); setError('');
          try {
            const res = await api.resendVerification(session.token);
            if (res.alreadyVerified) { setMsg(t.alreadyVerified); onVerified(); }
            else setMsg(res.verificationEmail === 'sent' ? t.verificationResent : t.verificationQueued);
          } catch (err) {
            setError(err instanceof ApiError && err.code === 'too-many-attempts' ? t.tooManyAttempts : t.genericError);
          } finally { setBusy(false); }
        }}
      >{t.resendVerification}</button>
      <span aria-live="polite">{msg && `✅ ${msg}`}{error && `⚠️ ${error}`}</span>
    </div>
  );
}

function AuthView({ lang, onAuth, resetToken, onResetDone }: {
  lang: Lang;
  onAuth: (s: Session, verificationEmail?: string) => void;
  resetToken?: string | null;
  onResetDone?: () => void;
}) {
  const t = dict[lang];
  const [mode, setMode] = useState<'login' | 'register' | 'forgot' | 'reset'>(resetToken ? 'reset' : 'login');
  const [email, setEmail] = useState(DEMO_CLIENT.email);
  const [password, setPassword] = useState(resetToken ? '' : DEMO_CLIENT.password);
  const [confirmPassword, setConfirmPassword] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<'client' | 'provider'>('client');
  const [businessName, setBusinessName] = useState('');
  const [kind, setKind] = useState('');
  const [area, setArea] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const switchMode = (m: typeof mode) => { setMode(m); setError(''); setNotice(''); };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(''); setNotice(''); setBusy(true);
    try {
      if (mode === 'forgot') {
        // Enumeration-safe on the server: same answer either way.
        await api.requestPasswordReset(email.trim());
        setNotice(t.resetLinkSent);
      } else if (mode === 'reset') {
        if (!resetToken) { setError(t.resetInvalid); return; }
        if (password.length < 6) { setError(t.weakPassword); return; }
        if (password !== confirmPassword) { setError(t.passwordsMismatch); return; }
        await api.resetPassword(resetToken, password);
        onResetDone?.();
        setPassword(''); setConfirmPassword('');
        setMode('login');
        setNotice(t.resetSuccess);
      } else {
        const res = mode === 'login'
          ? await api.login(email.trim(), password)
          : await api.register({
              email: email.trim(), password, name: name.trim(), phone: phone.trim(), role,
              businessNameAr: businessName.trim(), businessNameEn: businessName.trim(),
              kindAr: kind.trim(), kindEn: kind.trim(), areaAr: area.trim(), areaEn: area.trim(),
            });
        onAuth({ token: res.token, user: res.user },
          (res as { verificationEmail?: string }).verificationEmail);
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid-credentials') setError(t.loginError);
      else if (err instanceof ApiError && err.code === 'email-taken') setError(t.emailTaken);
      else if (err instanceof ApiError && err.code === 'weak-password') setError(t.weakPassword);
      else if (err instanceof ApiError && err.code === 'invalid-or-expired-token') setError(t.resetInvalid);
      else if (err instanceof ApiError && err.code === 'too-many-attempts') setError(t.tooManyAttempts);
      else setError(t.genericError);
    } finally {
      setBusy(false);
    }
  };

  const title = mode === 'login' ? t.loginTitle
    : mode === 'register' ? t.registerTitle
    : mode === 'forgot' ? t.forgotTitle : t.resetTitle;
  const sub = mode === 'forgot' ? t.forgotSub : mode === 'reset' ? t.resetSub : t.loginSub;

  return (
    <section className="block" style={{ maxWidth: 560, margin: '0 auto' }}>
      <h2 className="title">🔐 {title}</h2>
      <p className="lead">{sub}</p>
      {(mode === 'login' || mode === 'register') && (
        <div className="cta-row" style={{ marginBottom: 16 }}>
          <button type="button" className="btn small" onClick={() => { setMode('login'); setEmail(DEMO_CLIENT.email); setPassword(DEMO_CLIENT.password); }}>
            👤 {t.clientDemo}: <span className="mono" dir="ltr">{DEMO_CLIENT.email} / {DEMO_CLIENT.password}</span>
          </button>
          <button type="button" className="btn small" onClick={() => { setMode('login'); setEmail(DEMO_PROVIDER.email); setPassword(DEMO_PROVIDER.password); }}>
            🛎️ {t.providerDemo}: <span className="mono" dir="ltr">{DEMO_PROVIDER.email} / {DEMO_PROVIDER.password}</span>
          </button>
        </div>
      )}
      <form className="panel" onSubmit={submit}>
        {mode === 'register' && (
          <>
            <div className="field">
              <label htmlFor="au-name">{t.name}</label>
              <input id="au-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required />
            </div>
            <div className="field">
              <label htmlFor="au-phone">{t.phone}</label>
              <input id="au-phone" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="tel" dir="ltr" />
            </div>
            <fieldset style={{ border: '2px dashed var(--line)', borderRadius: 12, marginBottom: 16 }}>
              <legend style={{ fontWeight: 800, padding: '0 8px' }}>{t.registerTitle}</legend>
              <label className="check"><input type="radio" name="role" checked={role === 'client'} onChange={() => setRole('client')} /><span>{t.roleClient}</span></label>
              <label className="check"><input type="radio" name="role" checked={role === 'provider'} onChange={() => setRole('provider')} /><span>{t.roleProvider}</span></label>
            </fieldset>
            {role === 'provider' && (
              <>
                <div className="field">
                  <label htmlFor="au-biz">{t.businessName}</label>
                  <input id="au-biz" value={businessName} onChange={(e) => setBusinessName(e.target.value)} placeholder={t.businessNamePh} required />
                </div>
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="au-kind">{t.kindLabel}</label>
                    <input id="au-kind" value={kind} onChange={(e) => setKind(e.target.value)} />
                  </div>
                  <div className="field">
                    <label htmlFor="au-area">{t.areaLabel}</label>
                    <input id="au-area" value={area} onChange={(e) => setArea(e.target.value)} />
                  </div>
                </div>
              </>
            )}
          </>
        )}
        {mode !== 'reset' && (
          <div className="field">
            <label htmlFor="au-email">{t.email}</label>
            <input id="au-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} dir="ltr" autoComplete="username" required />
          </div>
        )}
        {(mode === 'login' || mode === 'register') && (
          <div className="field">
            <label htmlFor="au-pass">{t.password}</label>
            <input id="au-pass" type="password" value={password} onChange={(e) => setPassword(e.target.value)} dir="ltr"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required />
          </div>
        )}
        {mode === 'reset' && (
          <>
            <div className="field">
              <label htmlFor="au-new-pass">{t.resetNewPassword}</label>
              <input id="au-new-pass" type="password" value={password} onChange={(e) => setPassword(e.target.value)} dir="ltr"
                autoComplete="new-password" required />
            </div>
            <div className="field">
              <label htmlFor="au-confirm-pass">{t.confirmPassword}</label>
              <input id="au-confirm-pass" type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} dir="ltr"
                autoComplete="new-password" required />
            </div>
          </>
        )}
        {notice && <p className="ok-msg" role="status" aria-live="polite">✅ {notice}</p>}
        {error && <p className="err-msg" role="alert" aria-live="assertive">{error}</p>}
        <button type="submit" className="btn primary" disabled={busy} style={{ width: '100%', justifyContent: 'center' }}>
          {mode === 'login' ? t.login : mode === 'register' ? t.register
            : mode === 'forgot' ? t.sendResetLink : t.resetPasswordBtn}
        </button>
        {mode === 'login' && (
          <button type="button" className="btn small" style={{ marginTop: 12 }}
            onClick={() => switchMode('forgot')}>
            {t.forgotPassword}
          </button>
        )}
        {(mode === 'login' || mode === 'register') && (
          <button type="button" className="btn small" style={{ marginTop: 12, marginInlineStart: 8 }}
            onClick={() => switchMode(mode === 'login' ? 'register' : 'login')}>
            {mode === 'login' ? t.noAccount : t.haveAccount}
          </button>
        )}
        {(mode === 'forgot' || mode === 'reset') && (
          <button type="button" className="btn small" style={{ marginTop: 12 }}
            onClick={() => { onResetDone?.(); switchMode('login'); }}>
            {t.backToLogin}
          </button>
        )}
      </form>
    </section>
  );
}

/* ---------------- Profile ---------------- */

function ProfileView({ lang, session, onSaved }: { lang: Lang; session: Session; onSaved: (s: Session) => void }) {
  const t = dict[lang];
  const [name, setName] = useState(session.user.name);
  const [phone, setPhone] = useState(session.user.phone ?? '');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  return (
    <section className="block" style={{ maxWidth: 560, margin: '0 auto' }}>
      <h2 className="title">👤 {t.profile}</h2>
      <p className="lead"><span className="mono" dir="ltr">{session.user.email}</span> · {session.user.role === 'provider' ? t.roleProvider : t.roleClient}</p>
      <form className="panel" onSubmit={async (e) => {
        e.preventDefault(); setMsg(''); setError('');
        try {
          const res = await api.updateProfile(session.token, {
            name: name.trim(), phone: phone.trim(),
            ...(newPassword ? { currentPassword, newPassword } : {}),
          });
          onSaved({ token: res.token, user: res.user });
          setCurrentPassword(''); setNewPassword('');
          setMsg(t.profileSaved);
        } catch (err) {
          setError(err instanceof ApiError && err.code === 'weak-password' ? t.weakPassword
            : err instanceof ApiError && err.status === 401 ? t.loginError : t.genericError);
        }
      }}>
        <div className="field">
          <label htmlFor="pf-name">{t.name}</label>
          <input id="pf-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required />
        </div>
        <div className="field">
          <label htmlFor="pf-phone">{t.phone}</label>
          <input id="pf-phone" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="tel" dir="ltr" />
        </div>
        <div className="field">
          <label htmlFor="pf-current">{t.currentPassword}</label>
          <input id="pf-current" type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} dir="ltr" autoComplete="current-password" />
        </div>
        <div className="field">
          <label htmlFor="pf-new">{t.newPassword}</label>
          <input id="pf-new" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} dir="ltr" autoComplete="new-password" />
        </div>
        {msg && <p className="ok-msg" role="status">✅ {msg}</p>}
        {error && <p className="err-msg" role="alert">{error}</p>}
        <button type="submit" className="btn primary">{t.save}</button>
      </form>
    </section>
  );
}

/* ---------------- Home ---------------- */

function Home({ state, lang, onBook, onQueue }: { state: AppState; lang: Lang; onBook: (id: string) => void; onQueue: () => void }) {
  const t = dict[lang];
  const [search, setSearch] = useState('');
  const [foundIds, setFoundIds] = useState<string[] | null>(null);
  const [copied, setCopied] = useState('');
  useEffect(() => {
    if (!search.trim()) { setFoundIds(null); return; }
    const id = setTimeout(() => {
      api.searchProviders(search.trim())
        .then((res) => setFoundIds(res.providers.map((p) => p.id)))
        .catch(() => setFoundIds(null));
    }, 300);
    return () => clearTimeout(id);
  }, [search]);
  const visibleProviders = foundIds ? state.providers.filter((p) => foundIds.includes(p.id)) : state.providers;
  const [boardProvider, setBoardProvider] = useState(state.providers[0]?.id ?? 'clinic');
  const provider = state.providers.find((p) => p.id === boardProvider) ?? state.providers[0];
  const today = todayStr();
  const queue = queueFor(state.bookings, provider.id, today);
  const serving = queue.find((b) => b.status === 'in-service');
  const next = queue.find((b) => b.status === 'waiting') ?? queue.find((b) => b.status === 'confirmed');
  const waiting = queue.filter((b) => b.status === 'waiting' || b.status === 'confirmed');
  const lastWait = waiting.length ? estimateWaitMin(state, waiting[waiting.length - 1]) : 0;

  const features = [
    ['🛡️', t.f1t, t.f1d], ['🎟️', t.f2t, t.f2d], ['⏱️', t.f3t, t.f3d],
    ['📋', t.f4t, t.f4d], ['🔔', t.f5t, t.f5d], ['⭐', t.f6t, t.f6d],
  ] as const;

  return (
    <>
      <div className="hero">
        <div>
          <p className="kicker">{t.heroKicker}</p>
          <h1>{t.heroTitleA} <span className="strike">{t.heroTitleB}</span></h1>
          <p className="sub">{t.heroSub}</p>
          <div className="cta-row">
            <button className="btn primary" onClick={() => onBook(provider.id)}>{t.heroCta} 🎟️</button>
            <button className="btn" onClick={onQueue}>{t.heroCta2}</button>
          </div>
          <p style={{ fontWeight: 700, color: 'var(--ink-2)' }}>{t.tagline}</p>
        </div>
        <div className="board" id="board" aria-label={t.liveBoard}>
          <h2>
            <span><span className="live-dot" aria-hidden="true" /> {t.liveBoard}</span>
            <label className="sr-only" htmlFor="board-provider">{t.providersTitle}</label>
            <select id="board-provider" value={provider.id} onChange={(e) => setBoardProvider(e.target.value)}>
              {state.providers.map((p) => <option key={p.id} value={p.id}>{pname(p, lang)}</option>)}
            </select>
          </h2>
          <div className="lbl">{t.nowServing}</div>
          <div className="now">
            <span className="num" dir="ltr">{serving ? serving.ticket : '—'}</span>
            {serving && <span>{sname(provider, serving.serviceId, lang)} · <span className="mono" dir="ltr">{serving.time}</span></span>}
          </div>
          <div className="board-rows">
            <div className="board-row"><span>{t.nextUp}</span><span className="mono" dir="ltr">{next ? next.ticket : '—'}</span></div>
            <div className="board-row"><span>{t.waitingCount}</span><span className="mono">{waiting.length}</span></div>
            <div className="board-row"><span>{t.estWait} ({t.minutes})</span><span className="mono">{lastWait}</span></div>
            {provider.settings.delayMin > 0 && (
              <div className="board-row"><span>⚠️ {t.delayNotice}</span><span className="mono">+{provider.settings.delayMin} {t.minutes}</span></div>
            )}
          </div>
          {queue.length === 0 && <p>{t.queueEmpty}</p>}
        </div>
      </div>

      <section className="block" aria-labelledby="providers-h">
        <h2 className="title" id="providers-h">{t.providersTitle}</h2>
        <p className="lead">{t.providersSub}</p>
        <div className="field" style={{ maxWidth: 480 }}>
          <label className="sr-only" htmlFor="provider-search">{t.searchProviders}</label>
          <input id="provider-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)}
            placeholder={`🔎 ${t.searchProviders}`} />
        </div>
        {copied && <p className="ok-msg" role="status">🔗 {t.linkCopied}</p>}
        {visibleProviders.length === 0 && <p>{t.noProvidersFound}</p>}
        <div className="grid providers">
          {visibleProviders.map((p) => {
            const closed = p.settings.daysOff.includes(dayOfWeek(today));
            const q = queueFor(state.bookings, p.id, today).filter((b) => b.status === 'waiting');
            return (
              <article key={p.id} className="card provider-card">
                <div className="kind">{lang === 'ar' ? p.kindAr : p.kindEn} · {lang === 'ar' ? p.areaAr : p.areaEn}</div>
                <h3>{pname(p, lang)}</h3>
                <div className="meta-row">
                  {p.rating > 0 && <span className="chip">⭐ {p.rating} {t.rating}</span>}
                  <span className={`chip ${closed ? 'warn' : 'ok'}`}>{closed ? t.closedToday : t.openToday}</span>
                  <span className="chip mono" dir="ltr">{p.settings.openTime}–{p.settings.closeTime}</span>
                  <span className="chip">{q.length} {t.waitingCount}</span>
                  {p.settings.delayMin > 0 && <span className="chip warn">+{p.settings.delayMin} {t.minutes}</span>}
                </div>
                {activeServices(p).length === 0
                  ? <p style={{ margin: '0 0 14px', color: 'var(--ink-2)', fontWeight: 600 }}>{t.noActiveServices}</p>
                  : (
                    <ul style={{ margin: '0 0 14px', paddingInlineStart: 20, color: 'var(--ink-2)', fontWeight: 600 }}>
                      {activeServices(p).map((s) => (
                        <li key={s.id}>{lang === 'ar' ? s.nameAr : s.nameEn} — {s.durationMin} {t.duration}{s.price > 0 ? ` · ${s.price} ${t.currency}` : ''}</li>
                      ))}
                    </ul>
                  )}
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button className="btn primary small" onClick={() => onBook(p.id)}>{t.book} ←</button>
                  <button className="btn small" aria-label={`${t.shareProvider}: ${pname(p, lang)}`}
                    onClick={async () => {
                      const url = `${window.location.origin}${window.location.pathname}#/provider/${p.id}`;
                      try { await navigator.clipboard.writeText(url); setCopied(p.id); } catch { window.prompt(t.shareProvider, url); }
                    }}>🔗 {t.shareProvider}</button>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <section className="block" aria-labelledby="features-h">
        <h2 className="title" id="features-h">{t.featuresTitle}</h2>
        <div className="grid features" style={{ marginTop: 18 }}>
          {features.map(([ic, title, desc]) => (
            <article key={title} className="card feature">
              <div className="ic" aria-hidden="true">{ic}</div>
              <h3>{title}</h3><p>{desc}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="block" aria-labelledby="how-h">
        <h2 className="title" id="how-h">{t.howTitle}</h2>
        <div className="how" style={{ marginTop: 26 }}>
          {[t.how1, t.how2, t.how3].map((s) => <div key={s} className="card"><strong>{s}</strong></div>)}
        </div>
      </section>
    </>
  );
}

/* ---------------- Booking ---------------- */

function BookView({ state, lang, session, initialProvider, prefill, refresh, onDone, onAuth }: {
  state: AppState; lang: Lang; session: Session | null; initialProvider: string; prefill?: RebookPlan;
  refresh: () => Promise<void>; onDone: () => void; onAuth: () => void;
}) {
  const t = dict[lang];
  const [providerId, setProviderId] = useState(prefill?.providerId ?? initialProvider);
  const provider = state.providers.find((p) => p.id === providerId) ?? state.providers[0];
  // Only active catalog entries are bookable; deactivated ones stay
  // in state for history display but never appear here.
  const bookable = activeServices(provider);
  const [serviceId, setServiceId] = useState(prefill?.serviceId ?? bookable[0]?.id ?? '');
  const service = bookable.find((s) => s.id === serviceId) ?? bookable[0];
  const [date, setDate] = useState(prefill?.date ?? todayStr());
  const [time, setTime] = useState<string>(prefill?.time ?? '');
  const [name, setName] = useState(prefill?.customerName ?? session?.user.name ?? '');
  const [phone, setPhone] = useState(prefill?.phone ?? session?.user.phone ?? '');
  const [reminder, setReminder] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState<Booking | null>(null);
  const [waitlisted, setWaitlisted] = useState(false);

  const slots = useMemo(() => (service ? slotStates(provider, state.bookings, date, service.durationMin) : []), [provider, state.bookings, date, service]);
  const selectedSlot = slots.find((s) => s.time === time);
  const days = Array.from({ length: 7 }, (_, i) => todayStr(i));

  const submit = async (asWaitlist: boolean) => {
    setError(''); setWaitlisted(false);
    if (!session) { setError(t.signInToBook); return; }
    if (!service) { setError(t.noActiveServices); return; }
    if (!time) { setError(t.pickSlot); return; }
    const invalid = validateBookingInput(name, phone);
    if (invalid === 'name') { setError(t.nameError); return; }
    if (invalid === 'phone') { setError(t.phoneError); return; }
    setBusy(true);
    try {
      if (asWaitlist) {
        await api.joinWaitlist(session.token, {
          providerId, serviceId: service.id, customerName: name.trim(), phone: phone.trim(), date, time,
        });
        await refresh();
        setWaitlisted(true);
      } else {
        const res = await api.book(session.token, {
          providerId, serviceId: service.id, customerName: name.trim(), phone: phone.trim(), date, time, reminder,
        });
        await refresh();
        setSuccess(res.booking);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setError(t.slotTakenError);
        await refresh();
      } else if (err instanceof ApiError && err.code === 'service-inactive') {
        setError(t.serviceInactiveError);
        await refresh();
      } else if (err instanceof ApiError && err.status === 401) {
        setError(t.signInToBook);
      } else {
        setError(t.genericError);
      }
    } finally {
      setBusy(false);
    }
  };

  if (success) {
    return (
      <section className="block">
        <h2 className="title">✅ {t.bookedOk}</h2>
        <p className="lead">{reminder ? t.reminderSet : ''}</p>
        <TicketCard state={state} booking={success} lang={lang} />
        <div className="cta-row"><button className="btn primary" onClick={onDone}>{t.myBookings}</button></div>
      </section>
    );
  }

  return (
    <section className="block">
      <h2 className="title">{t.navBook}</h2>
      {session
        ? <p className="lead">{t.welcomeBack}، {session.user.name} — {t.providersSub}</p>
        : (
          <p className="lead">
            {t.guestNote}{' '}
            <button className="btn small primary" onClick={onAuth}>🔐 {t.login}</button>{' '}
            {t.clientDemo}: <span className="mono" dir="ltr">{DEMO_CLIENT.email} / {DEMO_CLIENT.password}</span>
          </p>
        )}
      {prefill && <p className="ok-msg" role="status">↻ {t.rebookPrefilled} <strong>{prefill.date} · <span className="mono" dir="ltr">{prefill.time}</span></strong></p>}
      <form className="panel" onSubmit={(e) => { e.preventDefault(); void submit(!!selectedSlot && !selectedSlot.free); }} noValidate>
        <p className="step-title">{t.step1}</p>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="bk-provider">{t.providersTitle}</label>
            <select id="bk-provider" value={providerId} onChange={(e) => {
              const p = state.providers.find((x) => x.id === e.target.value)!;
              setProviderId(p.id); setServiceId(activeServices(p)[0]?.id ?? ''); setTime('');
            }}>
              {state.providers.map((p) => <option key={p.id} value={p.id}>{pname(p, lang)}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="bk-service">{t.service}</label>
            <select id="bk-service" value={service?.id ?? ''} disabled={!service} onChange={(e) => { setServiceId(e.target.value); setTime(''); }}>
              {bookable.map((s) => (
                <option key={s.id} value={s.id}>{lang === 'ar' ? s.nameAr : s.nameEn} · {s.durationMin} {t.duration}{s.price > 0 ? ` · ${s.price} ${t.currency}` : ''}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="bk-date">{t.date}</label>
            <select id="bk-date" value={date} onChange={(e) => { setDate(e.target.value); setTime(''); }}>
              {days.map((d, i) => (
                <option key={d} value={d}>
                  {i === 0 ? t.today : i === 1 ? t.tomorrow : t.days[dayOfWeek(d)]} — {d}
                  {provider.settings.daysOff.includes(dayOfWeek(d)) ? ` (${t.closedToday})` : ''}
                </option>
              ))}
            </select>
          </div>
        </div>

        {!service && <p className="err-msg" role="status">{t.noActiveServices}</p>}
        <p className="step-title">{t.step2}</p>
        {slots.length === 0
          ? <p className="err-msg">{t.closedToday} — {t.days[dayOfWeek(date)]}</p>
          : (
            <div className="slots" role="group" aria-label={t.step2}>
              {slots.map((s) => (
                <button
                  key={s.time} type="button"
                  className={`slot${s.past ? ' past' : s.free ? '' : ' taken'}`}
                  aria-pressed={time === s.time}
                  disabled={s.past}
                  onClick={() => setTime(s.time)}
                  aria-label={`${s.time} — ${s.past ? t.slotPast : s.free ? t.slotFree : t.slotTaken}`}
                >
                  <span dir="ltr">{s.time}</span>
                  <small>{s.past ? t.slotPast : s.free ? t.slotFree : t.slotTaken}</small>
                </button>
              ))}
            </div>
          )}
        {selectedSlot && !selectedSlot.free && !selectedSlot.past && <p className="err-msg" role="status">{t.waitlistHint}</p>}

        <p className="step-title">{t.step3}</p>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="bk-name">{t.name}</label>
            <input id="bk-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t.namePh} autoComplete="name"
              aria-invalid={error === t.nameError} />
          </div>
          <div className="field">
            <label htmlFor="bk-phone">{t.phone}</label>
            <input id="bk-phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder={t.phonePh}
              inputMode="tel" autoComplete="tel" dir="ltr" style={{ textAlign: lang === 'ar' ? 'right' : 'left' }}
              aria-invalid={error === t.phoneError} />
          </div>
        </div>
        <label className="check">
          <input type="checkbox" checked={reminder} onChange={(e) => setReminder(e.target.checked)} />
          <span>{t.reminder}</span>
        </label>
        {error && <p className="err-msg" role="alert">{error}</p>}
        {waitlisted && <p className="ok-msg" role="status">📋 {t.waitlistJoined}</p>}
        <button type="submit" className="btn primary" disabled={busy || !service}>
          {selectedSlot && !selectedSlot.free ? `📋 ${t.joinWaitlist}` : `🎟️ ${t.confirmBooking}`}
        </button>
      </form>
    </section>
  );
}

/* ---------------- Ticket card + My bookings ---------------- */

function TicketCard({ state, booking, lang, children }: { state: AppState; booking: Booking; lang: Lang; children?: React.ReactNode }) {
  const t = dict[lang];
  const provider = state.providers.find((p) => p.id === booking.providerId);
  const ahead = peopleAhead(state.bookings, booking);
  const wait = estimateWaitMin(state, booking);
  const active = ['confirmed', 'waiting', 'in-service'].includes(booking.status);
  return (
    <article className="ticket" aria-label={`${t.ticketNo} ${booking.ticket}`}>
      <div className="ticket-main">
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <strong>{provider ? pname(provider, lang) : booking.providerId}</strong>
          <span className={`status st-${booking.status}`}>{statusLabel(booking.status, lang)}</span>
        </div>
        <p style={{ margin: '6px 0 0', color: 'var(--ink-2)', fontWeight: 700 }}>
          {provider ? sname(provider, booking.serviceId, lang) : ''} · {booking.date} · <span className="mono" dir="ltr">{booking.time}</span>
          {' '}· {booking.customerName}
        </p>
        {active && booking.date === todayStr() && (
          <div className="queue-meter" role="status">
            {booking.status === 'in-service'
              ? `🟢 ${t.beingServed}`
              : ahead === 0
                ? `🔔 ${t.youAreNext}`
                : <>{t.position}: <strong>{ahead + 1}</strong> · {ahead} {t.peopleAhead} · {t.estWait}: <strong>{wait}</strong> {t.minutes}</>}
          </div>
        )}
        {booking.rating && <p aria-label={`${t.rating}: ${booking.rating}/5`}>{'⭐'.repeat(booking.rating)}</p>}
        {children}
        <div className="ticket-actions no-print">
          <button
            className="btn small"
            aria-label={`${t.printTicket} ${booking.ticket}`}
            onClick={(e) => printWithMode('ticket', e.currentTarget.closest('.ticket'))}
          >🖨️ {t.printTicket}</button>
        </div>
      </div>
      <div className="ticket-stub">
        <div>
          <div style={{ fontWeight: 800, color: 'var(--ink-2)', fontSize: '0.85rem' }}>{t.ticketNo}</div>
          <div className="ticket-no" dir="ltr">{booking.ticket}</div>
          <div className="mono" dir="ltr" aria-hidden="true">||||| || |||||</div>
        </div>
      </div>
    </article>
  );
}

function Mine({ state, lang, session, refresh, onBook, onRebook }: {
  state: AppState; lang: Lang; session: Session; refresh: () => Promise<void>;
  onBook: () => void; onRebook: (plan: RebookPlan) => void;
}) {
  const t = dict[lang];
  const [rescheduling, setRescheduling] = useState<Booking | null>(null);
  const [rebookError, setRebookError] = useState('');
  const [calendarMsg, setCalendarMsg] = useState('');
  const [actionError, setActionError] = useState('');
  const { upcoming, history } = visitHistory(state.bookings);
  const myWaitlist = state.waitlist.filter((w) => w.mine);

  const run = async (fn: () => Promise<unknown>) => {
    setActionError('');
    try {
      await fn();
      await refresh();
    } catch (err) {
      setActionError(err instanceof ApiError && err.status === 409 ? t.slotTakenError : t.genericError);
      await refresh();
    }
  };

  const doRebook = (b: Booking) => {
    const plan = rebookPlan(state, b.id);
    if (!plan) {
      const svc = state.providers.find((p) => p.id === b.providerId)?.services.find((x) => x.id === b.serviceId);
      setRebookError(svc && !isServiceActive(svc) ? t.serviceInactiveError : t.rebookNone);
      return;
    }
    setRebookError('');
    onRebook(plan);
  };

  const doAddToCalendar = (b: Booking) => {
    const ics = buildBookingIcs(state, b.id, lang, { ticketNo: t.ticketNo, note: t.icsNote });
    if (!ics) return;
    const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = bookingIcsFilename(b.ticket, b.date);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setCalendarMsg(`📅 ${t.calendarExported}`);
  };

  const providerOf = (b: Booking) => state.providers.find((p) => p.id === b.providerId);
  const calendarLabel = (b: Booking) => {
    const p = providerOf(b);
    return `${t.addToCalendar}: ${p ? `${pname(p, lang)} — ${sname(p, b.serviceId, lang)}` : b.ticket} — ${b.date} ${b.time} — ${b.ticket}`;
  };
  const rebookLabel = (b: Booking) => {
    const p = providerOf(b);
    return `${t.rebook}: ${p ? `${pname(p, lang)} — ${sname(p, b.serviceId, lang)}` : b.ticket}`;
  };

  const renderCard = (b: Booking, isHistory: boolean) => (
    <TicketCard key={b.id} state={state} booking={b} lang={lang}>
      <div className="ticket-actions">
        {!isHistory && b.status === 'confirmed' && b.date === todayStr() && (
          <button className="btn small dark" onClick={() => void run(() => api.checkinBooking(session.token, b.id))}>
            📍 {t.checkIn}
          </button>
        )}
        {!isHistory && ['confirmed', 'waiting'].includes(b.status) && (
          <>
            <button className="btn small" onClick={() => setRescheduling(b)}>↔️ {t.reschedule}</button>
            <button className="btn small" onClick={() => { if (window.confirm(t.confirmCancel)) void run(() => api.cancelBooking(session.token, b.id)); }}>✕ {t.cancel}</button>
          </>
        )}
        {!isHistory && isCalendarExportable(b) && (
          <button className="btn small" onClick={() => doAddToCalendar(b)}
            aria-label={calendarLabel(b)} title={t.addToCalendarHint}>📅 {t.addToCalendar}</button>
        )}
        {isHistory && (
          <button className="btn small primary" onClick={() => doRebook(b)}
            aria-label={rebookLabel(b)} title={t.rebookHint}>↻ {t.rebook}</button>
        )}
      </div>
      {b.status === 'completed' && !b.rating && (
        <div>
          <p style={{ fontWeight: 800, margin: '12px 0 2px' }}>{t.rateTitle}</p>
          <div className="stars" role="group" aria-label={t.rateTitle}>
            {[1, 2, 3, 4, 5].map((r) => (
              <button key={r} aria-label={`${r}/5`} aria-pressed={false}
                onClick={() => void run(() => api.rateBooking(session.token, b.id, r))}>★</button>
            ))}
          </div>
        </div>
      )}
      {b.status === 'completed' && b.rating && <p className="ok-msg" style={{ marginTop: 10 }}>{t.rateThanks}</p>}
    </TicketCard>
  );

  return (
    <section className="block">
      <h2 className="title">{t.myBookings}</h2>
      {actionError && <p className="err-msg" role="alert">{actionError}</p>}
      {upcoming.length === 0 && history.length === 0 && (
        <div className="empty">
          <div className="big" aria-hidden="true">🎟️</div>
          <p>{t.myEmpty}</p>
          <button className="btn primary" onClick={onBook}>{t.heroCta}</button>
        </div>
      )}

      {upcoming.length > 0 && (
        <section aria-labelledby="upcoming-h">
          <h3 id="upcoming-h" style={{ marginTop: 22 }}>{t.upcomingTitle} ({upcoming.length})</h3>
          {calendarMsg && <p className="ok-msg" role="status">{calendarMsg}</p>}
          <div className="grid" style={{ marginTop: 16 }}>
            {upcoming.map((b) => renderCard(b, false))}
          </div>
        </section>
      )}

      <section aria-labelledby="history-h">
        <h3 id="history-h" style={{ marginTop: 34 }}>🕘 {t.historyTitle} ({history.length})</h3>
        <p className="lead" style={{ marginBottom: 14 }}>{t.historySub}</p>
        {rebookError && <p className="err-msg" role="alert">{rebookError}</p>}
        {history.length === 0
          ? <p>{t.historyEmpty}</p>
          : (
            <div className="grid">
              {history.map((b) => renderCard(b, true))}
            </div>
          )}
      </section>

      {myWaitlist.length > 0 && (
        <>
          <h3 style={{ marginTop: 30 }}>{t.myWaitlist}</h3>
          <div className="grid">
            {myWaitlist.map((w) => {
              const p = state.providers.find((x) => x.id === w.providerId);
              return (
                <article key={w.id} className="card">
                  📋 <strong>{p ? pname(p, lang) : w.providerId}</strong> · {w.date} · <span className="mono" dir="ltr">{w.time}</span>
                  <div style={{ marginTop: 10 }}>
                    <button className="btn small" onClick={() => void run(() => api.leaveWaitlist(session.token, w.id))}>
                      ✕ {t.cancel}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}

      {rescheduling && (
        <RescheduleModal
          state={state} booking={rescheduling} lang={lang}
          onClose={() => setRescheduling(null)}
          onSave={async (date, time) => {
            try {
              await api.rescheduleBooking(session.token, rescheduling.id, date, time);
              await refresh();
              setRescheduling(null);
              return '';
            } catch (err) {
              await refresh();
              return err instanceof ApiError && err.status === 409 ? t.slotTakenError : t.genericError;
            }
          }}
        />
      )}
    </section>
  );
}

function RescheduleModal({ state, booking, lang, onClose, onSave }: {
  state: AppState; booking: Booking; lang: Lang; onClose: () => void;
  onSave: (date: string, time: string) => Promise<string>;
}) {
  const t = dict[lang];
  const provider = state.providers.find((p) => p.id === booking.providerId)!;
  const [date, setDate] = useState(booking.date >= todayStr() ? booking.date : todayStr());
  const [time, setTime] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const slots = slotStates(provider, state.bookings, date, booking.durationMin)
    .filter((s) => !(date === booking.date && s.time === booking.time));
  const days = Array.from({ length: 7 }, (_, i) => todayStr(i));
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={`${t.reschedule} ${booking.ticket}`}
        onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0 }}>↔️ {t.reschedule} · <span className="mono" dir="ltr">{booking.ticket}</span></h3>
          <button className="icon-btn" onClick={onClose} aria-label={t.close}>✕</button>
        </div>
        <div className="field" style={{ marginTop: 16 }}>
          <label htmlFor="rs-date">{t.date}</label>
          <select id="rs-date" value={date} onChange={(e) => { setDate(e.target.value); setTime(''); }}>
            {days.map((d, i) => (
              <option key={d} value={d}>{i === 0 ? t.today : i === 1 ? t.tomorrow : t.days[dayOfWeek(d)]} — {d}</option>
            ))}
          </select>
        </div>
        <div className="slots" role="group" aria-label={t.step2}>
          {slots.map((s) => (
            <button key={s.time} type="button" disabled={s.past || !s.free}
              className={`slot${s.past ? ' past' : s.free ? '' : ' taken'}`}
              aria-pressed={time === s.time} onClick={() => setTime(s.time)}>
              <span dir="ltr">{s.time}</span><small>{s.past ? t.slotPast : s.free ? t.slotFree : t.slotTaken}</small>
            </button>
          ))}
        </div>
        {error && <p className="err-msg" role="alert">{error}</p>}
        <button className="btn primary" disabled={!time || busy} onClick={async () => {
          setBusy(true);
          setError(await onSave(date, time));
          setBusy(false);
        }}>{t.save}</button>
      </div>
    </div>
  );
}


/* ---------------- Provider service catalog ---------------- */

function ServiceCatalog({ provider, lang, session, refresh }: {
  provider: Provider; lang: Lang; session: Session; refresh: () => Promise<void>;
}) {
  const t = dict[lang];
  const [editingId, setEditingId] = useState<string | null>(null);
  const [nameAr, setNameAr] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [duration, setDuration] = useState('30');
  const [price, setPrice] = useState('0');
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const services = provider.services;
  const hasActive = services.some(isServiceActive);

  const resetForm = () => {
    setEditingId(null); setNameAr(''); setNameEn(''); setDuration('30'); setPrice('0');
  };
  const startEdit = (svc: Service) => {
    setEditingId(svc.id); setNameAr(svc.nameAr); setNameEn(svc.nameEn);
    setDuration(String(svc.durationMin)); setPrice(String(svc.price));
    setError(''); setMsg('');
  };

  const run = async (fn: () => Promise<unknown>, okMsg: string) => {
    setError(''); setMsg(''); setBusy(true);
    try {
      await fn();
      await refresh();
      setMsg(okMsg);
      return true;
    } catch (err) {
      // Server validation codes map back to the same local messages.
      const code = err instanceof ApiError ? err.code : '';
      setError(
        code.startsWith('invalid-service-name') ? t.serviceNameError
          : code === 'invalid-service-duration' ? t.serviceDurationError
            : code === 'invalid-service-price' ? t.servicePriceError
              : t.genericError,
      );
      await refresh();
      return false;
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    const body = {
      nameAr: nameAr.trim(), nameEn: nameEn.trim(),
      durationMin: Number(duration), price: Number(price),
    };
    if (body.nameAr.length < 2 || body.nameAr.length > 80 || body.nameEn.length < 2 || body.nameEn.length > 80) {
      setError(t.serviceNameError); return;
    }
    if (!Number.isInteger(body.durationMin) || body.durationMin < 5 || body.durationMin > 480) {
      setError(t.serviceDurationError); return;
    }
    if (price.trim() === '' || !Number.isInteger(body.price) || body.price < 0) {
      setError(t.servicePriceError); return;
    }
    const ok = editingId
      ? await run(() => api.updateService(session.token, provider.id, editingId, body), t.serviceSaved)
      : await run(() => api.createService(session.token, provider.id, body), t.serviceAdded);
    if (ok) resetForm();
  };

  return (
    <section className="panel no-print" aria-labelledby="catalog-h" style={{ marginTop: 24 }}>
      <h3 id="catalog-h" style={{ marginTop: 0 }}>🧾 {t.catalogTitle}</h3>
      <p style={{ color: 'var(--ink-2)', fontWeight: 600 }}>{t.catalogSub}</p>
      {msg && <p className="ok-msg" role="status">{msg}</p>}
      {error && <p className="err-msg" role="alert">{error}</p>}
      {services.length === 0
        ? <div className="empty"><div className="big" aria-hidden="true">🧾</div><p>{t.catalogEmpty}</p></div>
        : (
          <>
            {!hasActive && <p className="err-msg" role="status">{t.noActiveServices}</p>}
            <div className="table-wrap" style={{ marginBottom: 20 }}>
              <table>
                <thead>
                  <tr><th>{t.service}</th><th>{t.serviceDuration}</th><th>{t.servicePrice}</th><th>{t.colStatus}</th><th>—</th></tr>
                </thead>
                <tbody>
                  {services.map((svc) => {
                    const active = isServiceActive(svc);
                    const label = lang === 'ar' ? svc.nameAr : svc.nameEn;
                    return (
                      <tr key={svc.id} style={active ? undefined : { opacity: 0.65 }}>
                        <td><strong>{label}</strong><br /><span style={{ color: 'var(--ink-2)', fontSize: '0.85rem' }}>{lang === 'ar' ? svc.nameEn : svc.nameAr}</span></td>
                        <td className="mono">{svc.durationMin} {t.duration}</td>
                        <td className="mono">{svc.price} {t.currency}</td>
                        <td><span className={`chip ${active ? 'ok' : 'warn'}`}>{active ? t.serviceActive : t.serviceInactive}</span></td>
                        <td>
                          <div className="row-actions">
                            <button type="button" className="btn small" disabled={busy}
                              aria-label={`${t.editService}: ${label}`} onClick={() => startEdit(svc)}>
                              ✏️ {t.editService}
                            </button>
                            {active
                              ? (
                                <button type="button" className="btn small" disabled={busy}
                                  aria-label={`${t.deactivateService}: ${label}`}
                                  onClick={() => {
                                    if (!window.confirm(t.confirmDeactivateService)) return;
                                    void run(() => api.deactivateService(session.token, provider.id, svc.id), t.serviceDeactivated);
                                  }}>
                                  ⏸️ {t.deactivateService}
                                </button>
                              )
                              : (
                                <button type="button" className="btn small" disabled={busy}
                                  aria-label={`${t.reactivateService}: ${label}`}
                                  onClick={() => void run(() => api.reactivateService(session.token, provider.id, svc.id), t.serviceReactivated)}>
                                  ▶️ {t.reactivateService}
                                </button>
                              )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate
        aria-label={editingId ? t.editService : t.addService}>
        <p className="step-title">{editingId ? `✏️ ${t.editService}` : `➕ ${t.addService}`}</p>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="svc-name-ar">{t.serviceNameAr}</label>
            <input id="svc-name-ar" value={nameAr} maxLength={80} dir="rtl"
              onChange={(e) => setNameAr(e.target.value)} aria-invalid={error === t.serviceNameError} />
          </div>
          <div className="field">
            <label htmlFor="svc-name-en">{t.serviceNameEn}</label>
            <input id="svc-name-en" value={nameEn} maxLength={80} dir="ltr"
              onChange={(e) => setNameEn(e.target.value)} aria-invalid={error === t.serviceNameError} />
          </div>
          <div className="field">
            <label htmlFor="svc-duration">{t.serviceDuration}</label>
            <input id="svc-duration" type="number" min={5} max={480} step={1} value={duration}
              onChange={(e) => setDuration(e.target.value)} aria-describedby="svc-duration-hint"
              aria-invalid={error === t.serviceDurationError} />
            <small id="svc-duration-hint" style={{ color: 'var(--ink-2)', fontWeight: 600 }}>{t.serviceDurationHint}</small>
          </div>
          <div className="field">
            <label htmlFor="svc-price">{t.servicePrice}</label>
            <input id="svc-price" type="number" min={0} step={1} value={price}
              onChange={(e) => setPrice(e.target.value)} aria-invalid={error === t.servicePriceError} />
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="submit" className="btn primary" disabled={busy}>
            {editingId ? t.save : t.addService}
          </button>
          {editingId && (
            <button type="button" className="btn" disabled={busy} onClick={() => { resetForm(); setError(''); }}>
              {t.cancelEdit}
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

/* ---------------- Client no-show history (own provider only) ---------------- */

function ClientHistorySection({ lang, history, failed }: {
  lang: Lang; history: ClientHistory | null; failed: boolean;
}) {
  const t = dict[lang];
  const repeat = history?.repeatClients ?? [];
  return (
    <section className="panel no-print" aria-labelledby="client-history-h" style={{ marginTop: 24 }}>
      <h3 id="client-history-h" style={{ marginTop: 0 }}>⚠️ {t.clientHistoryTitle}</h3>
      <p style={{ color: 'var(--ink-2)', fontWeight: 600 }}>{t.clientHistorySub}</p>
      {failed
        ? <p className="err-msg" role="alert">{t.clientHistoryError}</p>
        : !history
          ? <p role="status">{t.loading}</p>
          : repeat.length === 0
            ? <div className="empty"><div className="big" aria-hidden="true">✅</div><p>{t.clientHistoryEmpty}</p></div>
            : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t.name}</th><th>{t.colNoShowCount}</th><th>{t.statCompleted}</th>
                      <th>{t.statCancelled}</th><th>{t.lastNoShow}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {repeat.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <strong>{c.customerName}</strong>{' '}
                          <span className="chip warn">⚠️ {t.repeatNoShowBadge} ×{c.noShow}</span>
                          <br />
                          <span className="mono" dir="ltr" style={{ color: 'var(--ink-2)', fontSize: '0.85rem' }}>{c.phone}</span>{' '}
                          <span style={{ color: 'var(--ink-2)', fontSize: '0.85rem' }}>
                            {c.kind === 'registered' ? t.registeredClient : t.guestClient}
                          </span>
                        </td>
                        <td className="mono">{c.noShow}</td>
                        <td className="mono">{c.completed}</td>
                        <td className="mono">{c.cancelled}</td>
                        <td className="mono" dir="ltr">
                          {c.lastNoShowDate ?? '—'}{c.lastNoShowTime ? ` ${c.lastNoShowTime}` : ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
    </section>
  );
}

/* ---------------- Provider dashboard ---------------- */

function Dashboard({ state, lang, session, refresh, onLogout }: {
  state: AppState; lang: Lang; session: Session; refresh: () => Promise<void>; onLogout: () => void;
}) {
  const t = dict[lang];
  const providerId = session.user.providerId!;
  const provider = state.providers.find((p) => p.id === providerId) ?? state.providers[0];
  const today = todayStr();
  const dayBookings = state.bookings
    .filter((b) => b.providerId === provider.id && b.date === today)
    .sort((a, b) => a.time.localeCompare(b.time));
  const queue = queueFor(state.bookings, provider.id, today);
  const serving = queue.find((b) => b.status === 'in-service');
  const [delay, setDelay] = useState(provider.settings.delayMin);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [form, setForm] = useState(provider.settings);
  const [history, setHistory] = useState<ClientHistory | null>(null);
  const [historyFailed, setHistoryFailed] = useState(false);
  const warningByBooking = useMemo(
    () => new Map((history?.warnings ?? []).map((w) => [w.bookingId, w])),
    [history],
  );

  // Repeat-no-show warnings/history come from the provider-only API
  // (own bookings only); refetch after every schedule refresh so
  // marking a no-show updates badges and counts immediately.
  useEffect(() => {
    let cancelled = false;
    api.clientHistory(session.token, provider.id)
      .then((data) => { if (!cancelled) { setHistory(data); setHistoryFailed(false); } })
      .catch(() => { if (!cancelled) setHistoryFailed(true); });
    return () => { cancelled = true; };
  }, [provider.id, session.token, state.bookings]);

  useEffect(() => { setForm(provider.settings); setDelay(provider.settings.delayMin); }, [provider.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (fn: () => Promise<unknown>, okMsg?: string) => {
    setError('');
    try {
      await fn();
      await refresh();
      if (okMsg) setMsg(okMsg);
    } catch {
      setError(t.genericError);
      await refresh();
    }
  };

  const exportCsv = () => {
    const csv = buildDayScheduleCsv(state, provider.id, today, lang, {
      date: t.date, time: t.colTime, ticket: t.ticketNo, customer: t.name,
      service: t.service, status: t.colStatus, durationMin: t.colDuration,
      statusLabels: {
        confirmed: statusLabel('confirmed', lang), waiting: statusLabel('waiting', lang),
        'in-service': statusLabel('in-service', lang), completed: statusLabel('completed', lang),
        cancelled: statusLabel('cancelled', lang), 'no-show': statusLabel('no-show', lang),
      },
    });
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = dayScheduleCsvFilename(provider.id, today);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMsg(`⬇️ ${t.exportDone}`);
  };

  return (
    <section className="block">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <h2 className="title">🛎️ {t.dashTitle} — {pname(provider, lang)}</h2>
        <button className="btn small" onClick={onLogout}>{t.logout}</button>
      </div>

      <div className="toolbar">
        <button className="btn primary" onClick={() => void run(async () => {
          const res = await api.callNext(session.token, provider.id);
          setMsg(res.called ? `${t.nowServing}: ${res.called.ticket}` : t.queueEmpty);
        })}>📣 {t.callNext}</button>
        {serving && <span className="chip ok">{t.nowServing}: <strong className="mono" dir="ltr">{serving.ticket}</strong></span>}
        <button
          className="btn" onClick={exportCsv} disabled={dayBookings.length === 0}
          title={t.exportCsvHint} aria-label={`${t.exportCsv} — ${pname(provider, lang)} — ${today}`}
        >⬇️ {t.exportCsv}</button>
        <button
          className="btn" onClick={() => printWithMode('schedule')} disabled={dayBookings.length === 0}
          aria-label={`${t.printSchedule} — ${pname(provider, lang)} — ${today}`}
        >🖨️ {t.printSchedule}</button>
      </div>
      <p className="no-print" style={{ color: 'var(--ink-2)', fontWeight: 600, margin: '0 0 14px' }}>{t.exportCsvHint}</p>
      {msg && <p className="ok-msg no-print" role="status">{msg}</p>}
      {error && <p className="err-msg no-print" role="alert">{error}</p>}

      <div className="print-schedule">
        <h3>{t.daySchedule} — {pname(provider, lang)} — {today}</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>{t.ticketNo}</th><th>{t.name}</th><th>{t.service}</th><th>{t.date}</th><th>{t.position}</th><th>{t.estWait}</th><th>—</th></tr>
            </thead>
            <tbody>
              {dayBookings.map((b) => (
                <tr key={b.id}>
                  <td className="mono" dir="ltr"><strong>{b.ticket}</strong></td>
                  <td>{b.customerName}
                    {warningByBooking.has(b.id) && (
                      <>
                        {' '}
                        <span className="chip warn" role="note"
                          aria-label={`${t.repeatNoShowBadge}: ${warningByBooking.get(b.id)!.noShow} ${t.priorNoShows}`}
                          title={`${warningByBooking.get(b.id)!.noShow} ${t.priorNoShows}`}>
                          ⚠️ {t.repeatNoShowBadge} ×{warningByBooking.get(b.id)!.noShow}
                        </span>
                      </>
                    )}
                    <br /><span className="mono" dir="ltr" style={{ color: 'var(--ink-2)', fontSize: '0.85rem' }}>{b.phone}</span></td>
                  <td>{sname(provider, b.serviceId, lang)}<br /><span className="mono" dir="ltr">{b.time}</span></td>
                  <td><span className={`status st-${b.status}`}>{statusLabel(b.status, lang)}</span></td>
                  <td className="mono">{['waiting', 'confirmed'].includes(b.status) ? peopleAhead(state.bookings, b) + 1 : '—'}</td>
                  <td className="mono">{['waiting', 'confirmed'].includes(b.status) ? `${estimateWaitMin(state, b)} ${t.minutes}` : '—'}</td>
                  <td>
                    <div className="row-actions">
                      {b.status === 'confirmed' && (
                        <button className="btn small" onClick={() => void run(() => api.checkinBooking(session.token, b.id))}>📍 {t.checkIn}</button>
                      )}
                      {b.status === 'in-service' && (
                        <button className="btn small dark" onClick={() => void run(() => api.setBookingStatus(session.token, b.id, 'completed'))}>✓ {t.complete}</button>
                      )}
                      {['confirmed', 'waiting'].includes(b.status) && (
                        <>
                          <button className="btn small" onClick={() => void run(() => api.setBookingStatus(session.token, b.id, 'no-show'))}>{t.noShowBtn}</button>
                          <button className="btn small" onClick={() => { if (!window.confirm(t.confirmCancel)) return; void run(async () => {
                            const res = await api.cancelBooking(session.token, b.id);
                            if (res.promoted) setMsg(`📋 ${res.promoted.ticket}`);
                          }); }}>✕ {t.cancel}</button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {dayBookings.length === 0 && <tr><td colSpan={7} className="empty">{t.queueEmpty}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <ClientHistorySection lang={lang} history={history} failed={historyFailed} />

      <ServiceCatalog provider={provider} lang={lang} session={session} refresh={refresh} />

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(300px,1fr))', marginTop: 24 }}>
        <form className="panel" onSubmit={(e) => {
          e.preventDefault();
          const d = Math.max(0, Math.min(180, Number(delay) || 0));
          void run(() => api.broadcastDelay(session.token, provider.id, d), `⚠️ +${d} ${t.minutes}`);
        }}>
          <h3 style={{ marginTop: 0 }}>⚠️ {t.broadcastDelay}</h3>
          <div className="field">
            <label htmlFor="delay-min">{t.delayMinLabel}</label>
            <input id="delay-min" type="number" min={0} max={180} value={delay} onChange={(e) => setDelay(Number(e.target.value))} />
          </div>
          <button type="submit" className="btn dark">{t.send}</button>
        </form>

        <form className="panel" onSubmit={(e) => {
          e.preventDefault();
          void run(() => api.updateSettings(session.token, provider.id, { ...form, delayMin: provider.settings.delayMin }), t.settingsSaved);
        }}>
          <h3 style={{ marginTop: 0 }}>🕘 {t.settings}</h3>
          <div className="form-grid">
            <div className="field"><label htmlFor="set-open">{t.openTime}</label>
              <input id="set-open" type="time" value={form.openTime} onChange={(e) => setForm({ ...form, openTime: e.target.value })} /></div>
            <div className="field"><label htmlFor="set-close">{t.closeTime}</label>
              <input id="set-close" type="time" value={form.closeTime} onChange={(e) => setForm({ ...form, closeTime: e.target.value })} /></div>
            <div className="field"><label htmlFor="set-bs">{t.breakStart}</label>
              <input id="set-bs" type="time" value={form.breakStart} onChange={(e) => setForm({ ...form, breakStart: e.target.value })} /></div>
            <div className="field"><label htmlFor="set-be">{t.breakEnd}</label>
              <input id="set-be" type="time" value={form.breakEnd} onChange={(e) => setForm({ ...form, breakEnd: e.target.value })} /></div>
            <div className="field"><label htmlFor="set-slot">{t.slotLength}</label>
              <select id="set-slot" value={form.slotMin} onChange={(e) => setForm({ ...form, slotMin: Number(e.target.value) })}>
                {[15, 20, 30, 45, 60].map((n) => <option key={n} value={n}>{n}</option>)}
              </select></div>
          </div>
          <fieldset style={{ border: '2px dashed var(--line)', borderRadius: 12, marginBottom: 16 }}>
            <legend style={{ fontWeight: 800, padding: '0 8px' }}>{t.daysOff}</legend>
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              {t.days.map((d, i) => (
                <label key={d} className="check" style={{ margin: 0 }}>
                  <input type="checkbox" checked={form.daysOff.includes(i)}
                    onChange={(e) => setForm({ ...form, daysOff: e.target.checked ? [...form.daysOff, i] : form.daysOff.filter((x) => x !== i) })} />
                  <span>{d}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <button type="submit" className="btn dark">{t.saveSettings}</button>
        </form>
      </div>
    </section>
  );
}

/* ---------------- Statistics (from the API / database) ---------------- */

function Stats({ state, lang }: { state: AppState; lang: Lang }) {
  const t = dict[lang];
  const [providerId, setProviderId] = useState('');
  const [remote, setRemote] = useState<StatsData | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.stats(providerId || undefined)
      .then((res) => { if (!cancelled) setRemote(res.stats); })
      .catch(() => { if (!cancelled) setRemote(null); });
    return () => { cancelled = true; };
  }, [providerId, state.bookings.length]);

  const s = remote ?? computeStats(state, providerId || undefined);
  const maxHour = Math.max(1, ...s.byHour.map((h) => h.count));
  const cards: [string, string][] = [
    [String(s.total), t.statTotal],
    [String(s.today), t.statToday],
    [String(s.completed), t.statCompleted],
    [String(s.cancelled), t.statCancelled],
    [String(s.noShow), t.statNoShow],
    [String(s.uniqueCustomers), t.statCustomers],
    [`${s.revenue.toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US')} ${t.currency}`, t.statRevenue],
    [`${s.completionRate}%`, t.statCompletion],
    [s.avgRating ? `${s.avgRating} ⭐` : '—', t.statAvgRating],
    [String(s.waitingNow), `${t.waitingCount} (${t.today})`],
  ];
  return (
    <section className="block">
      <h2 className="title">📊 {t.statsTitle}</h2>
      <div className="toolbar">
        <div className="field">
          <label htmlFor="stats-provider">{t.providersTitle}</label>
          <select id="stats-provider" value={providerId} onChange={(e) => setProviderId(e.target.value)}>
            <option value="">{t.allProviders}</option>
            {state.providers.map((p) => <option key={p.id} value={p.id}>{pname(p, lang)}</option>)}
          </select>
        </div>
      </div>
      <div className="stat-grid">
        {cards.map(([v, k]) => (
          <div key={k} className="stat"><div className="v">{v}</div><div className="k">{k}</div></div>
        ))}
      </div>
      <div className="panel" style={{ marginTop: 22 }}>
        <h3 style={{ marginTop: 0 }}>{t.peakHours}</h3>
        <div className="bars">
          {s.byHour.map((h) => (
            <div key={h.hour} className="bar-row">
              <span className="mono" dir="ltr">{h.hour}</span>
              <div className="bar-track" role="img" aria-label={`${h.hour}: ${h.count}`}>
                <div className="bar-fill" style={{ width: `${(h.count / maxHour) * 100}%` }} />
              </div>
              <span className="mono">{h.count}</span>
            </div>
          ))}
          {s.byHour.length === 0 && <p>{t.queueEmpty}</p>}
        </div>
        <div className="meta-row" style={{ marginTop: 16 }}>
          {(Object.keys(s.byStatus) as Booking['status'][]).map((st) => (
            <span key={st} className={`chip status st-${st}`}>{statusLabel(st, lang)}: {s.byStatus[st]}</span>
          ))}
        </div>
      </div>
    </section>
  );
}
