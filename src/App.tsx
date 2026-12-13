import { useEffect, useMemo, useRef, useState } from 'react';
import {
  type AppState, type Booking, type Lang, type Provider,
  book, callNext, cancelBooking, computeStats, dayOfWeek, estimateWaitMin,
  joinWaitlist, peopleAhead, queueFor, rateBooking, reschedule, setStatus,
  slotStates, todayStr, uid, validateBookingInput,
} from './lib/logic';
import { dict } from './lib/i18n';
import { DEMO_CLIENT, DEMO_PROVIDER, seedState } from './lib/seed';

type View = 'home' | 'book' | 'mine' | 'dashboard' | 'stats';
const LS_STATE = 'queueless-v1';
const LS_LANG = 'queueless-lang';
const LS_AUTH = 'queueless-auth';
const LS_REMINDED = 'queueless-reminded';

function loadState(): AppState {
  try {
    const raw = localStorage.getItem(LS_STATE);
    if (raw) {
      const parsed = JSON.parse(raw) as AppState;
      if (parsed.providers?.length && Array.isArray(parsed.bookings)) return parsed;
    }
  } catch { /* fall through to seed */ }
  return seedState();
}

export default function App() {
  const [lang, setLang] = useState<Lang>(() => (localStorage.getItem(LS_LANG) === 'en' ? 'en' : 'ar'));
  const [state, setState] = useState<AppState>(loadState);
  const [view, setView] = useState<View>('home');
  const [auth, setAuth] = useState<boolean>(() => localStorage.getItem(LS_AUTH) === 'provider');
  const [drawer, setDrawer] = useState(false);
  const [bookProvider, setBookProvider] = useState<string>('clinic');
  const t = dict[lang];
  const ar = lang === 'ar';

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = ar ? 'rtl' : 'ltr';
    localStorage.setItem(LS_LANG, lang);
  }, [lang, ar]);

  useEffect(() => {
    try { localStorage.setItem(LS_STATE, JSON.stringify(state)); } catch { /* storage full/blocked */ }
  }, [state]);

  const notify = (s: AppState, kind: AppState['notifications'][number]['kind'], textAr: string, textEn: string, mine = true): AppState => ({
    ...s,
    notifications: [{ id: uid(), at: Date.now(), kind, textAr, textEn, read: false, mine }, ...s.notifications].slice(0, 60),
  });

  /* Reminder simulation: in-app nudge when a "mine" booking with
     reminder on starts within 2 hours (checked on load + every minute). */
  const stateRef = useRef(state);
  stateRef.current = state;
  useEffect(() => {
    const check = () => {
      const reminded: string[] = JSON.parse(localStorage.getItem(LS_REMINDED) ?? '[]');
      const now = Date.now();
      const due = stateRef.current.bookings.filter((b) => {
        if (!b.mine || !b.reminder || b.status !== 'confirmed' || reminded.includes(b.id)) return false;
        const start = new Date(`${b.date}T${b.time}:00`).getTime();
        return start - now > 0 && start - now <= 2 * 3600_000;
      });
      if (!due.length) return;
      localStorage.setItem(LS_REMINDED, JSON.stringify([...reminded, ...due.map((b) => b.id)]));
      setState((s) => due.reduce(
        (acc, b) => notify(acc, 'reminder',
          `تذكير: موعدك ${b.ticket} اليوم الساعة ${b.time}. سجّل وصولك عند الحضور.`,
          `Reminder: your appointment ${b.ticket} is today at ${b.time}. Check in on arrival.`),
        s,
      ));
    };
    check();
    const id = setInterval(check, 60_000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const unread = state.notifications.filter((n) => n.mine && !n.read).length;
  const goBook = (providerId: string) => { setBookProvider(providerId); setView('book'); window.scrollTo({ top: 0 }); };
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
          <span className="demo-badge">{t.demoBadge}</span>
          <nav className="main" aria-label={ar ? 'التنقل الرئيسي' : 'Main navigation'}>
            {([['home', t.navHome], ['book', t.navBook], ['mine', t.navMine], ['dashboard', t.navDashboard], ['stats', t.navStats]] as [View, string][]).map(([v, label]) => (
              <button key={v} onClick={() => nav(v)} aria-current={view === v ? 'page' : undefined}>{label}</button>
            ))}
          </nav>
          <button className="icon-btn" onClick={() => setDrawer(true)} aria-label={`${t.notifications} (${unread})`}>
            🔔{unread > 0 && <span className="badge-dot" aria-hidden="true">{unread}</span>}
          </button>
          <button className="icon-btn" onClick={() => setLang(ar ? 'en' : 'ar')} lang={ar ? 'en' : 'ar'}>
            {t.langToggle}
          </button>
        </div>
      </header>

      <main id="main" className="wrap">
        {view === 'home' && <Home state={state} lang={lang} onBook={goBook} onQueue={() => document.getElementById('board')?.scrollIntoView({ behavior: 'smooth' })} />}
        {view === 'book' && (
          <BookView
            key={bookProvider}
            state={state} lang={lang} initialProvider={bookProvider}
            onChange={(s, note) => setState(note ? notify(s, note.kind, note.ar, note.en) : s)}
            onDone={() => nav('mine')}
          />
        )}
        {view === 'mine' && <Mine state={state} lang={lang} setState={setState} notify={notify} onBook={() => nav('book')} />}
        {view === 'dashboard' && (
          auth
            ? <Dashboard state={state} lang={lang} setState={setState} notify={notify}
                onLogout={() => { setAuth(false); localStorage.removeItem(LS_AUTH); }} />
            : <Login lang={lang} onLogin={() => { setAuth(true); localStorage.setItem(LS_AUTH, 'provider'); }} />
        )}
        {view === 'stats' && <Stats state={state} lang={lang} />}
      </main>

      <footer>
        <div className="wrap">
          <p>{t.footerNote}</p>
          <p className="mono" dir="ltr">QueueLess · React + TypeScript + Node.js serverless · AR/EN RTL</p>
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
              onClick={() => setState((s) => ({ ...s, notifications: s.notifications.map((n) => ({ ...n, read: true })) }))}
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

type NotifyFn = (s: AppState, kind: AppState['notifications'][number]['kind'], a: string, e: string, mine?: boolean) => AppState;
const pname = (p: Provider, lang: Lang) => (lang === 'ar' ? p.nameAr : p.nameEn);
const sname = (p: Provider, serviceId: string, lang: Lang) => {
  const s = p.services.find((x) => x.id === serviceId);
  return s ? (lang === 'ar' ? s.nameAr : s.nameEn) : serviceId;
};
function statusLabel(status: Booking['status'], lang: Lang): string {
  const t = dict[lang];
  return { confirmed: t.statusConfirmed, waiting: t.statusWaiting, 'in-service': t.statusInService, completed: t.statusCompleted, cancelled: t.statusCancelled, 'no-show': t.statusNoShow }[status];
}

/* ---------------- Home ---------------- */

function Home({ state, lang, onBook, onQueue }: { state: AppState; lang: Lang; onBook: (id: string) => void; onQueue: () => void }) {
  const t = dict[lang];
  const [boardProvider, setBoardProvider] = useState('clinic');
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
            <button className="btn primary" onClick={() => onBook('clinic')}>{t.heroCta} 🎟️</button>
            <button className="btn" onClick={onQueue}>{t.heroCta2}</button>
          </div>
          <p style={{ fontWeight: 700, color: 'var(--ink-2)' }}>{t.tagline}</p>
        </div>
        <div className="board" id="board" aria-label={t.liveBoard}>
          <h2>
            <span><span className="live-dot" aria-hidden="true" /> {t.liveBoard}</span>
            <label className="sr-only" htmlFor="board-provider">{t.providersTitle}</label>
            <select id="board-provider" value={boardProvider} onChange={(e) => setBoardProvider(e.target.value)}>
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
        <div className="grid providers">
          {state.providers.map((p) => {
            const closed = p.settings.daysOff.includes(dayOfWeek(today));
            const q = queueFor(state.bookings, p.id, today).filter((b) => b.status === 'waiting');
            return (
              <article key={p.id} className="card provider-card">
                <div className="kind">{lang === 'ar' ? p.kindAr : p.kindEn} · {lang === 'ar' ? p.areaAr : p.areaEn}</div>
                <h3>{pname(p, lang)}</h3>
                <div className="meta-row">
                  <span className="chip">⭐ {p.rating} {t.rating}</span>
                  <span className={`chip ${closed ? 'warn' : 'ok'}`}>{closed ? t.closedToday : t.openToday}</span>
                  <span className="chip mono" dir="ltr">{p.settings.openTime}–{p.settings.closeTime}</span>
                  <span className="chip">{q.length} {t.waitingCount}</span>
                  {p.settings.delayMin > 0 && <span className="chip warn">+{p.settings.delayMin} {t.minutes}</span>}
                </div>
                <ul style={{ margin: '0 0 14px', paddingInlineStart: 20, color: 'var(--ink-2)', fontWeight: 600 }}>
                  {p.services.map((s) => (
                    <li key={s.id}>{lang === 'ar' ? s.nameAr : s.nameEn} — {s.durationMin} {t.duration} · {s.price} {t.currency}</li>
                  ))}
                </ul>
                <button className="btn primary small" onClick={() => onBook(p.id)}>{t.book} ←</button>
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

function BookView({ state, lang, initialProvider, onChange, onDone }: {
  state: AppState; lang: Lang; initialProvider: string;
  onChange: (s: AppState, note?: { kind: AppState['notifications'][number]['kind']; ar: string; en: string }) => void;
  onDone: () => void;
}) {
  const t = dict[lang];
  const [providerId, setProviderId] = useState(initialProvider);
  const provider = state.providers.find((p) => p.id === providerId) ?? state.providers[0];
  const [serviceId, setServiceId] = useState(provider.services[0].id);
  const service = provider.services.find((s) => s.id === serviceId) ?? provider.services[0];
  const [date, setDate] = useState(todayStr());
  const [time, setTime] = useState<string>('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [reminder, setReminder] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState<Booking | null>(null);
  const [waitlisted, setWaitlisted] = useState(false);

  const slots = useMemo(() => slotStates(provider, state.bookings, date, service.durationMin), [provider, state.bookings, date, service.durationMin]);
  const selectedSlot = slots.find((s) => s.time === time);
  const days = Array.from({ length: 7 }, (_, i) => todayStr(i));

  const submit = (asWaitlist: boolean) => {
    setError(''); setWaitlisted(false);
    if (!time) { setError(t.pickSlot); return; }
    const invalid = validateBookingInput(name, phone);
    if (invalid === 'name') { setError(t.nameError); return; }
    if (invalid === 'phone') { setError(t.phoneError); return; }
    if (asWaitlist) {
      const { state: next } = joinWaitlist(state, {
        providerId, serviceId: service.id, customerName: name.trim(), phone: phone.trim(), date, time, mine: true,
      });
      onChange(next, {
        kind: 'booked',
        ar: `انضممت لقائمة انتظار ${pname(provider, 'ar')} يوم ${date} الساعة ${time}. هنرقّيك تلقائيًا لو فضي الموعد.`,
        en: `You joined the waitlist at ${pname(provider, 'en')} on ${date} at ${time}. Auto-promotion is on.`,
      });
      setWaitlisted(true);
      return;
    }
    const res = book(state, { providerId, serviceId: service.id, customerName: name, phone, date, time, reminder, mine: true });
    if (!res.ok) { setError(res.error === 'slot-taken' ? t.slotTakenError : t.pickSlot); return; }
    onChange(res.state, {
      kind: 'booked',
      ar: `تم حجز موعدك ${res.booking.ticket} في ${pname(provider, 'ar')} يوم ${date} الساعة ${time}.${reminder ? ' التذكير مفعّل قبلها بساعتين.' : ''}`,
      en: `Booked ${res.booking.ticket} at ${pname(provider, 'en')} on ${date} at ${time}.${reminder ? ' Reminder set for 2 hours before.' : ''}`,
    });
    setSuccess(res.booking);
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
      <p className="lead">{t.guestNote} {t.clientDemo}: <span className="mono" dir="ltr">{DEMO_CLIENT.email} / {DEMO_CLIENT.password}</span></p>
      <form className="panel" onSubmit={(e) => { e.preventDefault(); submit(!!selectedSlot && !selectedSlot.free); }} noValidate>
        <p className="step-title">{t.step1}</p>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="bk-provider">{t.providersTitle}</label>
            <select id="bk-provider" value={providerId} onChange={(e) => {
              const p = state.providers.find((x) => x.id === e.target.value)!;
              setProviderId(p.id); setServiceId(p.services[0].id); setTime('');
            }}>
              {state.providers.map((p) => <option key={p.id} value={p.id}>{pname(p, lang)}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="bk-service">{t.service}</label>
            <select id="bk-service" value={service.id} onChange={(e) => { setServiceId(e.target.value); setTime(''); }}>
              {provider.services.map((s) => (
                <option key={s.id} value={s.id}>{lang === 'ar' ? s.nameAr : s.nameEn} · {s.durationMin} {t.duration} · {s.price} {t.currency}</option>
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
        <button type="submit" className="btn primary">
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

function Mine({ state, lang, setState, notify, onBook }: {
  state: AppState; lang: Lang; setState: React.Dispatch<React.SetStateAction<AppState>>; notify: NotifyFn; onBook: () => void;
}) {
  const t = dict[lang];
  const [rescheduling, setRescheduling] = useState<Booking | null>(null);
  const mine = state.bookings.filter((b) => b.mine)
    .sort((a, b) => `${b.date}${b.time}`.localeCompare(`${a.date}${a.time}`));
  const myWaitlist = state.waitlist.filter((w) => w.mine);

  const doCancel = (b: Booking) => {
    const { state: next, promoted } = cancelBooking(state, b.id);
    let s = notify(next, 'cancelled',
      `ألغيت حجزك ${b.ticket} يوم ${b.date} الساعة ${b.time}.`,
      `You cancelled booking ${b.ticket} on ${b.date} at ${b.time}.`);
    if (promoted) {
      s = notify(s, 'promoted',
        `الموعد الفاضي اتملأ تلقائيًا من قائمة الانتظار: ${promoted.ticket}.`,
        `The freed slot was auto-filled from the waitlist: ${promoted.ticket}.`, !!promoted.mine);
    }
    setState(s);
  };

  return (
    <section className="block">
      <h2 className="title">{t.myBookings}</h2>
      {mine.length === 0 && (
        <div className="empty">
          <div className="big" aria-hidden="true">🎟️</div>
          <p>{t.myEmpty}</p>
          <button className="btn primary" onClick={onBook}>{t.heroCta}</button>
        </div>
      )}
      <div className="grid" style={{ marginTop: 16 }}>
        {mine.map((b) => (
          <TicketCard key={b.id} state={state} booking={b} lang={lang}>
            <div className="ticket-actions">
              {b.status === 'confirmed' && b.date === todayStr() && (
                <button className="btn small dark" onClick={() => {
                  setState(notify(setStatus(state, b.id, 'waiting'), 'called',
                    `سجّلت وصولك، تذكرتك ${b.ticket} دخلت الطابور.`,
                    `Checked in — ticket ${b.ticket} joined the queue.`));
                }}>📍 {t.checkIn}</button>
              )}
              {['confirmed', 'waiting'].includes(b.status) && (
                <>
                  <button className="btn small" onClick={() => setRescheduling(b)}>↔️ {t.reschedule}</button>
                  <button className="btn small" onClick={() => doCancel(b)}>✕ {t.cancel}</button>
                </>
              )}
            </div>
            {b.status === 'completed' && !b.rating && (
              <div>
                <p style={{ fontWeight: 800, margin: '12px 0 2px' }}>{t.rateTitle}</p>
                <div className="stars" role="group" aria-label={t.rateTitle}>
                  {[1, 2, 3, 4, 5].map((r) => (
                    <button key={r} aria-label={`${r}/5`} aria-pressed={false}
                      onClick={() => setState(notify(rateBooking(state, b.id, r), 'completed',
                        `شكرًا! قيّمت الخدمة ${r}/5.`, `Thanks! You rated the service ${r}/5.`))}>★</button>
                  ))}
                </div>
              </div>
            )}
            {b.status === 'completed' && b.rating && <p className="ok-msg" style={{ marginTop: 10 }}>{t.rateThanks}</p>}
          </TicketCard>
        ))}
      </div>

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
                    <button className="btn small" onClick={() => setState((s) => ({ ...s, waitlist: s.waitlist.filter((x) => x.id !== w.id) }))}>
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
          onSave={(date, time) => {
            const res = reschedule(state, rescheduling.id, date, time);
            if (!res.ok) return t.slotTakenError;
            setState(notify(res.state, 'rescheduled',
              `أعدت جدولة ${rescheduling.ticket} إلى ${date} الساعة ${time}.`,
              `Rescheduled ${rescheduling.ticket} to ${date} at ${time}.`));
            setRescheduling(null);
            return '';
          }}
        />
      )}
    </section>
  );
}

function RescheduleModal({ state, booking, lang, onClose, onSave }: {
  state: AppState; booking: Booking; lang: Lang; onClose: () => void; onSave: (date: string, time: string) => string;
}) {
  const t = dict[lang];
  const provider = state.providers.find((p) => p.id === booking.providerId)!;
  const [date, setDate] = useState(booking.date >= todayStr() ? booking.date : todayStr());
  const [time, setTime] = useState('');
  const [error, setError] = useState('');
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
        <button className="btn primary" disabled={!time} onClick={() => setError(onSave(date, time))}>{t.save}</button>
      </div>
    </div>
  );
}

/* ---------------- Provider login + dashboard ---------------- */

function Login({ lang, onLogin }: { lang: Lang; onLogin: () => void }) {
  const t = dict[lang];
  const [email, setEmail] = useState(DEMO_PROVIDER.email);
  const [password, setPassword] = useState(DEMO_PROVIDER.password);
  const [error, setError] = useState('');
  return (
    <section className="block" style={{ maxWidth: 520, margin: '0 auto' }}>
      <h2 className="title">🔐 {t.loginTitle}</h2>
      <p className="lead">{t.loginSub}<br />
        <span className="mono" dir="ltr">{DEMO_PROVIDER.email} / {DEMO_PROVIDER.password}</span>
      </p>
      <form className="panel" onSubmit={(e) => {
        e.preventDefault();
        if (email.trim() === DEMO_PROVIDER.email && password === DEMO_PROVIDER.password) onLogin();
        else setError(t.loginError);
      }}>
        <div className="field">
          <label htmlFor="li-email">{t.email}</label>
          <input id="li-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} dir="ltr" autoComplete="username" />
        </div>
        <div className="field">
          <label htmlFor="li-pass">{t.password}</label>
          <input id="li-pass" type="password" value={password} onChange={(e) => setPassword(e.target.value)} dir="ltr" autoComplete="current-password" />
        </div>
        {error && <p className="err-msg" role="alert">{error}</p>}
        <button type="submit" className="btn primary" style={{ width: '100%', justifyContent: 'center' }}>{t.login}</button>
      </form>
    </section>
  );
}

function Dashboard({ state, lang, setState, notify, onLogout }: {
  state: AppState; lang: Lang; setState: React.Dispatch<React.SetStateAction<AppState>>; notify: NotifyFn; onLogout: () => void;
}) {
  const t = dict[lang];
  const [providerId, setProviderId] = useState('clinic');
  const provider = state.providers.find((p) => p.id === providerId) ?? state.providers[0];
  const today = todayStr();
  const dayBookings = state.bookings
    .filter((b) => b.providerId === providerId && b.date === today)
    .sort((a, b) => a.time.localeCompare(b.time));
  const queue = queueFor(state.bookings, providerId, today);
  const serving = queue.find((b) => b.status === 'in-service');
  const [delay, setDelay] = useState(provider.settings.delayMin);
  const [msg, setMsg] = useState('');
  const [form, setForm] = useState(provider.settings);

  useEffect(() => { setForm(provider.settings); setDelay(provider.settings.delayMin); }, [providerId]); // eslint-disable-line react-hooks/exhaustive-deps

  const patchProvider = (s: AppState, patch: Partial<Provider['settings']>): AppState => ({
    ...s,
    providers: s.providers.map((p) => (p.id === providerId ? { ...p, settings: { ...p.settings, ...patch } } : p)),
  });

  return (
    <section className="block">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <h2 className="title">🛎️ {t.dashTitle}</h2>
        <button className="btn small" onClick={onLogout}>{t.logout}</button>
      </div>

      <div className="toolbar">
        <div className="field">
          <label htmlFor="dash-provider">{t.providersTitle}</label>
          <select id="dash-provider" value={providerId} onChange={(e) => setProviderId(e.target.value)}>
            {state.providers.map((p) => <option key={p.id} value={p.id}>{pname(p, lang)}</option>)}
          </select>
        </div>
        <button className="btn primary" onClick={() => {
          const { state: next, called } = callNext(state, providerId, today);
          if (!called) { setMsg(t.queueEmpty); return; }
          setState(notify(next, 'called',
            `تمت مناداة التذكرة ${called.ticket} في ${pname(provider, 'ar')}.`,
            `Ticket ${called.ticket} was called at ${pname(provider, 'en')}.`, !!called.mine));
          setMsg(`${t.nowServing}: ${called.ticket}`);
        }}>📣 {t.callNext}</button>
        {serving && <span className="chip ok">{t.nowServing}: <strong className="mono" dir="ltr">{serving.ticket}</strong></span>}
      </div>
      {msg && <p className="ok-msg" role="status">{msg}</p>}

      <h3>{t.daySchedule} — {today}</h3>
      <div className="table-wrap">
        <table>
          <thead>
            <tr><th>{t.ticketNo}</th><th>{t.name}</th><th>{t.service}</th><th>{t.date}</th><th>{t.position}</th><th>{t.estWait}</th><th>—</th></tr>
          </thead>
          <tbody>
            {dayBookings.map((b) => (
              <tr key={b.id}>
                <td className="mono" dir="ltr"><strong>{b.ticket}</strong></td>
                <td>{b.customerName}<br /><span className="mono" dir="ltr" style={{ color: 'var(--ink-2)', fontSize: '0.85rem' }}>{b.phone}</span></td>
                <td>{sname(provider, b.serviceId, lang)}<br /><span className="mono" dir="ltr">{b.time}</span></td>
                <td><span className={`status st-${b.status}`}>{statusLabel(b.status, lang)}</span></td>
                <td className="mono">{['waiting', 'confirmed'].includes(b.status) ? peopleAhead(state.bookings, b) + 1 : '—'}</td>
                <td className="mono">{['waiting', 'confirmed'].includes(b.status) ? `${estimateWaitMin(state, b)} ${t.minutes}` : '—'}</td>
                <td>
                  <div className="row-actions">
                    {b.status === 'confirmed' && (
                      <button className="btn small" onClick={() => setState(setStatus(state, b.id, 'waiting'))}>📍 {t.checkIn}</button>
                    )}
                    {b.status === 'in-service' && (
                      <button className="btn small dark" onClick={() => setState(notify(setStatus(state, b.id, 'completed'), 'completed',
                        `اكتملت خدمة التذكرة ${b.ticket}. قيّم تجربتك من «تذاكري».`,
                        `Ticket ${b.ticket} completed. Rate your visit from My tickets.`, !!b.mine))}>✓ {t.complete}</button>
                    )}
                    {['confirmed', 'waiting'].includes(b.status) && (
                      <>
                        <button className="btn small" onClick={() => setState(setStatus(state, b.id, 'no-show'))}>{t.noShowBtn}</button>
                        <button className="btn small" onClick={() => {
                          const { state: next, promoted } = cancelBooking(state, b.id);
                          let s = notify(next, 'cancelled',
                            `أُلغي حجزك ${b.ticket} من مقدم الخدمة.`,
                            `Your booking ${b.ticket} was cancelled by the provider.`, !!b.mine);
                          if (promoted) s = notify(s, 'promoted',
                            `مبروك! اترقّيت من قائمة الانتظار لحجز مؤكد ${promoted.ticket} الساعة ${promoted.time}.`,
                            `Promoted from the waitlist to confirmed booking ${promoted.ticket} at ${promoted.time}.`, !!promoted.mine);
                          setState(s);
                          if (promoted) setMsg(`📋 ${promoted.ticket}`);
                        }}>✕ {t.cancel}</button>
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

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(300px,1fr))', marginTop: 24 }}>
        <form className="panel" onSubmit={(e) => {
          e.preventDefault();
          const d = Math.max(0, Math.min(180, Number(delay) || 0));
          setState(notify(patchProvider(state, { delayMin: d }), 'delay',
            `تنبيه تأخير من ${pname(provider, 'ar')}: حوالي ${d} دقيقة إضافية اليوم.`,
            `Delay notice from ${pname(provider, 'en')}: about ${d} extra minutes today.`));
          setMsg(`⚠️ +${d} ${t.minutes}`);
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
          setState(patchProvider(state, form));
          setMsg(t.settingsSaved);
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

/* ---------------- Statistics ---------------- */

function Stats({ state, lang }: { state: AppState; lang: Lang }) {
  const t = dict[lang];
  const [providerId, setProviderId] = useState('');
  const s = computeStats(state, providerId || undefined);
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
