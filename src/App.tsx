import { lazy, Suspense, useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  ArrowDownRight, ArrowRight, ArrowUpRight, Bell, CalendarDays, Check, ChevronDown, CircleDollarSign,
  Clock3, Compass, Copy, ExternalLink, MapPin, Menu, Plus, Search, Share2, ShieldCheck, Sparkles,
  Ticket, Users, X,
} from "lucide-react";
import { api, type Analytics, type EventItem, type NotificationItem, type Role, type Ticket as TicketItem, type User } from "./api";

type View = "explore" | "dashboard" | "tickets";
type Toast = { text: string; tone?: "success" | "error" };
const QrScanner = lazy(() => import("./QrScanner"));

function readStoredUser(): User | null {
  try {
    return JSON.parse(localStorage.getItem("eventful_user") ?? "null") as User | null;
  } catch {
    return null;
  }
}

function money(amount: number) {
  return amount === 0 ? "Free" : `₦${new Intl.NumberFormat("en-NG").format(amount)}`;
}

function dateLabel(value: string) {
  return new Intl.DateTimeFormat("en-NG", { weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(new Date(value));
}

function timeLabel(value: string) {
  return new Intl.DateTimeFormat("en-NG", { hour: "numeric", minute: "2-digit" }).format(new Date(value));
}

function initials(name: string) {
  return name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
}

function App() {
  const [user, setUser] = useState<User | null>(readStoredUser);
  const [view, setView] = useState<View>("explore");
  const [events, setEvents] = useState<EventItem[]>([]);
  const [tickets, setTickets] = useState<TicketItem[]>([]);
  const [creatorEvents, setCreatorEvents] = useState<EventItem[]>([]);
  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<"login" | "register">("register");
  const [activeEvent, setActiveEvent] = useState<EventItem | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [notificationOpen, setNotificationOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All events");
  const [toast, setToast] = useState<Toast | null>(null);
  const [busy, setBusy] = useState(false);
  const [paymentMessage, setPaymentMessage] = useState("");

  const notify = useCallback((text: string, tone: Toast["tone"] = "success") => {
    setToast({ text, tone });
    window.setTimeout(() => setToast(null), 3600);
  }, []);

  const loadEvents = useCallback(async () => {
    const result = await api.events({ q: query, category: category === "All events" ? undefined : category });
    setEvents(result.events);
  }, [category, query]);

  const loadDashboard = useCallback(async (currentUser: User) => {
    if (currentUser.role === "attendee") {
      const [ticketResponse, notificationResponse] = await Promise.all([api.tickets(), api.notifications()]);
      setTickets(ticketResponse.tickets);
      setNotifications(notificationResponse.notifications);
    } else {
      const [eventResponse, analyticsResponse] = await Promise.all([api.creatorEvents(), api.analytics()]);
      setCreatorEvents(eventResponse.events);
      setAnalytics(analyticsResponse);
    }
  }, []);

  useEffect(() => {
    void loadEvents().catch((error: Error) => notify(error.message, "error"));
  }, [loadEvents, notify]);

  useEffect(() => {
    if (!user || !localStorage.getItem("eventful_token")) return;
    void api.me().then(({ user: verified }) => {
      setUser(verified);
      localStorage.setItem("eventful_user", JSON.stringify(verified));
    }).catch(() => {
      localStorage.removeItem("eventful_token");
      localStorage.removeItem("eventful_user");
      setUser(null);
    });
  }, []);

  useEffect(() => {
    if (user) void loadDashboard(user).catch((error: Error) => notify(error.message, "error"));
  }, [user, loadDashboard, notify]);

  useEffect(() => {
    const reference = new URLSearchParams(window.location.search).get("reference");
    if (!reference || !localStorage.getItem("eventful_token")) return;
    setBusy(true);
    void api.verifyPayment(reference).then(async (result) => {
      if (result.status === "paid") {
        setPaymentMessage("Payment confirmed — your ticket is ready.");
        if (user) await loadDashboard(user);
      } else {
        setPaymentMessage("Payment is still processing. Your ticket will appear here as soon as Paystack confirms it.");
      }
      window.history.replaceState({}, "", window.location.pathname);
    }).catch((error: Error) => setPaymentMessage(error.message)).finally(() => setBusy(false));
  }, [user, loadDashboard]);

  const openAuth = (mode: "login" | "register" = "register") => {
    setAuthMode(mode);
    setAuthOpen(true);
  };

  const completeAuth = (nextUser: User, token: string) => {
    localStorage.setItem("eventful_token", token);
    localStorage.setItem("eventful_user", JSON.stringify(nextUser));
    setUser(nextUser);
    setAuthOpen(false);
    setView("explore");
    notify(`Welcome${nextUser.name ? `, ${nextUser.name.split(" ")[0]}` : ""}!`);
  };

  const signOut = () => {
    localStorage.removeItem("eventful_token");
    localStorage.removeItem("eventful_user");
    setUser(null);
    setView("explore");
    notify("You have signed out.");
  };

  const shareEvent = async (event: EventItem) => {
    const url = `${window.location.origin}/?event=${encodeURIComponent(event.id)}`;
    try {
      if (navigator.share) await navigator.share({ title: event.title, text: `Join me at ${event.title} on Eventful`, url });
      else {
        await navigator.clipboard.writeText(url);
        notify("Event link copied to clipboard.");
      }
    } catch (error) {
      if (error instanceof Error && error.name !== "AbortError") notify("Could not share this event.", "error");
    }
  };

  const bookEvent = async (event: EventItem) => {
    if (!user) {
      setActiveEvent(null);
      openAuth("register");
      return;
    }
    if (user.role !== "attendee") {
      notify("Switch to an attendee account to book tickets.", "error");
      return;
    }
    setBusy(true);
    try {
      const result = await api.book(event.id);
      if (result.authorizationUrl) {
        window.location.assign(result.authorizationUrl);
        return;
      }
      await Promise.all([loadEvents(), loadDashboard(user)]);
      setActiveEvent(null);
      notify("Your ticket is confirmed. Find it in My tickets.");
      setView("tickets");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not reserve this ticket.", "error");
    } finally {
      setBusy(false);
    }
  };

  const markRead = async (item: NotificationItem) => {
    if (!item.read_at) {
      await api.readNotification(item.id);
      setNotifications((current) => current.map((notice) => notice.id === item.id ? { ...notice, read_at: new Date().toISOString() } : notice));
    }
  };

  useEffect(() => {
    const eventId = new URLSearchParams(window.location.search).get("event");
    if (eventId && events.length) {
      const match = events.find((event) => event.id === eventId);
      if (match) setActiveEvent(match);
    }
  }, [events]);

  const unreadCount = notifications.filter((item) => !item.read_at).length;
  const categories = ["All events", "Music", "Arts & culture", "Food & drink", "Business", "Sports", "Community"];

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#" onClick={(event) => { event.preventDefault(); setView("explore"); }}>
          <span className="brand-mark"><Sparkles size={18} strokeWidth={2.5} /></span>
          <span>eventful<span className="brand-period">.</span></span>
        </a>
        <nav className={`main-nav ${menuOpen ? "nav-open" : ""}`}>
          <button className={`nav-link ${view === "explore" ? "selected" : ""}`} onClick={() => { setView("explore"); setMenuOpen(false); }}>Discover</button>
          {user && <button className={`nav-link ${view === "dashboard" ? "selected" : ""}`} onClick={() => { setView("dashboard"); setMenuOpen(false); }}>
            {user.role === "creator" ? "Organizer studio" : "Your activity"}
          </button>}
          {user?.role === "attendee" && <button className={`nav-link ${view === "tickets" ? "selected" : ""}`} onClick={() => { setView("tickets"); setMenuOpen(false); }}>My tickets</button>}
        </nav>
        <div className="top-actions">
          {user?.role === "attendee" && <button className="icon-button notification-button" aria-label="Notifications" onClick={() => setNotificationOpen(!notificationOpen)}>
            <Bell size={19} />{unreadCount > 0 && <span className="notification-dot">{unreadCount > 9 ? "9+" : unreadCount}</span>}
          </button>}
          {user ? (
            <div className="account-menu">
              <button className="avatar-button" onClick={() => setNotificationOpen(!notificationOpen)} aria-label="Open account menu">{initials(user.name)}</button>
              <button className="user-name" onClick={signOut}>{user.name.split(" ")[0]} <ChevronDown size={14} /></button>
            </div>
          ) : (
            <>
              <button className="sign-in" onClick={() => openAuth("login")}>Log in</button>
              <button className="button button-dark top-cta" onClick={() => openAuth("register")}>Get started <ArrowRight size={15} /></button>
            </>
          )}
          <button className="icon-button mobile-menu" aria-label="Toggle navigation" onClick={() => setMenuOpen(!menuOpen)}><Menu size={21} /></button>
        </div>
        {notificationOpen && user?.role === "attendee" && <div className="notification-popover">
          <div className="popover-heading"><span>Notifications</span><button className="text-button" onClick={() => setNotificationOpen(false)}>Close</button></div>
          {notifications.length === 0 ? <p className="empty-note">Your event reminders will show up here.</p> : notifications.slice(0, 5).map((item) => (
            <button className={`notice-item ${item.read_at ? "" : "unread"}`} key={item.id} onClick={() => void markRead(item)}>
              <span className="notice-icon"><Bell size={15} /></span>
              <span><strong>{item.title}</strong><small>{item.message}</small></span>
            </button>
          ))}
        </div>}
      </header>

      <main>
        {paymentMessage && <div className="payment-banner"><Check size={17} /> {paymentMessage}<button onClick={() => setPaymentMessage("")} aria-label="Dismiss"><X size={16} /></button></div>}
        {view === "explore" && <ExplorePage
          events={events} query={query} category={category} categories={categories}
          setQuery={setQuery} setCategory={setCategory} onOpen={setActiveEvent} onShare={shareEvent}
          onCreate={() => user?.role === "creator" ? setCreateOpen(true) : user ? notify("Only event organizers can create events.", "error") : openAuth()}
          user={user} onAuth={openAuth}
        />}
        {view === "dashboard" && user?.role === "creator" && <CreatorDashboard
          events={creatorEvents} analytics={analytics} onCreate={() => setCreateOpen(true)}
          onShare={shareEvent} onRefresh={() => void loadDashboard(user)}
        />}
        {view === "dashboard" && user?.role === "attendee" && <AttendeeDashboard
          user={user} tickets={tickets} onTickets={() => setView("tickets")} onExplore={() => setView("explore")}
        />}
        {view === "tickets" && user?.role === "attendee" && <TicketsPage
          tickets={tickets} onSetReminders={async (eventId, values) => { await api.reminders(eventId, values); notify("Your reminders have been updated."); }}
          notify={notify}
        />}
        {view !== "explore" && !user && <ExplorePage
          events={events} query={query} category={category} categories={categories}
          setQuery={setQuery} setCategory={setCategory} onOpen={setActiveEvent} onShare={shareEvent}
          onCreate={() => openAuth()} user={user} onAuth={openAuth}
        />}
      </main>

      <footer className="footer">
        <a className="brand footer-brand" href="#" onClick={(event) => { event.preventDefault(); setView("explore"); }}><span className="brand-mark"><Sparkles size={16} /></span><span>eventful<span className="brand-period">.</span></span></a>
        <span>Make room for a good time.</span>
        <a href="/api/docs/" target="_blank" rel="noreferrer">API documentation <ExternalLink size={13} /></a>
      </footer>

      {activeEvent && <EventDialog event={activeEvent} user={user} busy={busy} onClose={() => setActiveEvent(null)} onBook={() => void bookEvent(activeEvent)} onShare={() => void shareEvent(activeEvent)} onAuth={openAuth} />}
      {authOpen && <AuthDialog mode={authMode} setMode={setAuthMode} onClose={() => setAuthOpen(false)} onComplete={completeAuth} />}
      {createOpen && <CreateEventDialog onClose={() => setCreateOpen(false)} onCreated={async () => {
        setCreateOpen(false);
        if (user) await loadDashboard(user);
        await loadEvents();
        notify("Your event is live. Let the good times begin.");
      }} />}
      {toast && <div className={`toast ${toast.tone === "error" ? "toast-error" : ""}`}><span className="toast-icon">{toast.tone === "error" ? <X size={15} /> : <Check size={15} />}</span>{toast.text}</div>}
    </div>
  );
}

function ExplorePage(props: {
  events: EventItem[]; query: string; category: string; categories: string[];
  setQuery: (value: string) => void; setCategory: (value: string) => void;
  onOpen: (event: EventItem) => void; onShare: (event: EventItem) => void;
  onCreate: () => void; user: User | null; onAuth: (mode?: "login" | "register") => void;
}) {
  const featured = props.events[0];
  return <div className="page-wrap">
    <section className="hero">
      <div className="hero-copy">
        <div className="eyebrow"><span className="eyebrow-dot" /> YOUR CITY, YOUR MOMENT</div>
        <h1>Make a little<br />room for <em>magic.</em></h1>
        <p>Find the experiences you’ll talk about long after the night is over. Your next favourite memory starts here.</p>
        <div className="hero-actions">
          <button className="button button-light" onClick={() => document.getElementById("discover")?.scrollIntoView({ behavior: "smooth" })}>Explore events <ArrowDownRight size={16} /></button>
          <span className="host-note"><span className="host-avatars"><i>O</i><i>A</i><i>T</i></span> Experiences worth showing up for</span>
        </div>
      </div>
      <div className="hero-art">
        <div className="hero-orbit orbit-one" /><div className="hero-orbit orbit-two" />
        <div className="hero-sun" />
        <div className="hero-poster">
          <span className="poster-topline">TONIGHT IS THE NIGHT</span>
          <div className="poster-art"><span>LIVE</span><span>MUSIC</span></div>
          <div className="poster-bottom"><strong>Good things happen<br />when we show up.</strong><span>Explore your next moment&nbsp; ↗</span></div>
        </div>
        <div className="floating-pill pill-date"><CalendarDays size={15} /><span><b>Something good</b><small>is happening soon</small></span></div>
        <div className="floating-pill pill-rating"><span className="rating-star">✳</span><span><b>Find your people</b><small>and your next story</small></span></div>
      </div>
      <div className="hero-bottom-label"><span>01 — 06</span><span>GOOD TIMES ARE CLOSER THAN YOU THINK</span></div>
    </section>

    <section className="discover-section" id="discover">
      <div className="section-heading">
        <div><div className="eyebrow eyebrow-dark"><span className="eyebrow-dot" /> THE GOOD STUFF</div><h2>Find your next <em>moment.</em></h2></div>
        <div className="section-side"><span>Not just a night out.<br />A story you get to be in.</span><ArrowDownRight size={19} /></div>
      </div>
      {featured && <button className="featured-card" onClick={() => props.onOpen(featured)} style={featured.imageUrl ? { backgroundImage: `linear-gradient(90deg, rgba(20,18,28,.88), rgba(20,18,28,.15)), url("${featured.imageUrl}")` } : undefined}>
        <span className="featured-label"><Sparkles size={13} /> FIRST PICK</span>
        <span className="featured-copy"><small>{featured.category} <i /> {dateLabel(featured.startAt)}</small><strong>{featured.title}</strong><span>{featured.location} <ArrowRight size={14} /></span></span>
        <span className="featured-price">{money(featured.price)} <span>per ticket</span></span>
      </button>}

      <div className="events-toolbar">
        <div><h3>Out there, happening</h3><span>{props.events.length} good reasons to leave the house</span></div>
        <div className="toolbar-controls">
          <label className="search-field"><Search size={16} /><input value={props.query} onChange={(event) => props.setQuery(event.target.value)} placeholder="Search events, places..." /></label>
          <button className="button button-outline" onClick={props.onCreate}><Plus size={16} /> Host an event</button>
        </div>
      </div>
      <div className="category-list">
        {props.categories.map((item) => <button key={item} onClick={() => props.setCategory(item)} className={`category-chip ${props.category === item ? "category-active" : ""}`}>{item}</button>)}
      </div>
      {props.events.length ? <div className="event-grid">{props.events.map((event, index) => <EventCard key={event.id} event={event} index={index} onOpen={() => props.onOpen(event)} onShare={() => props.onShare(event)} />)}</div> : <div className="empty-events"><div className="empty-spark"><Sparkles size={22} /></div><h3>No events found (yet).</h3><p>Try another search, or be the first to create something worth showing up for.</p><button className="button button-dark" onClick={props.onCreate}>Create an event <ArrowRight size={15} /></button></div>}

      <section className="host-banner">
        <div className="host-banner-icon"><Sparkles size={22} /></div><div><h3>Have a good thing in mind?</h3><p>Bring your people together. We’ll take care of the tickets.</p></div>
        <button className="button button-light" onClick={() => props.user?.role === "creator" ? props.onCreate() : props.user ? props.onCreate() : props.onAuth("register")}>Create your event <ArrowRight size={15} /></button>
      </section>
    </section>
  </div>;
}

const cardAccents = ["accent-orange", "accent-blue", "accent-violet", "accent-green", "accent-pink", "accent-yellow"];
function EventCard({ event, index, onOpen, onShare }: { event: EventItem; index: number; onOpen: () => void; onShare: () => void }) {
  return <article className="event-card">
    <button className={`event-cover ${cardAccents[index % cardAccents.length]}`} onClick={onOpen} style={event.imageUrl ? { backgroundImage: `linear-gradient(180deg,rgba(0,0,0,.03),rgba(0,0,0,.36)),url("${event.imageUrl}")` } : undefined}>
      {!event.imageUrl && <CoverIllustration category={event.category} index={index} />}
      <span className="cover-category">{event.category}</span><span className="cover-date"><b>{new Date(event.startAt).toLocaleDateString("en-NG", { day: "2-digit" })}</b>{new Date(event.startAt).toLocaleDateString("en-NG", { month: "short" }).toUpperCase()}</span>
      <span className="cover-price">{money(event.price)}</span>
    </button>
    <div className="event-card-content">
      <button className="event-title-button" onClick={onOpen}><h4>{event.title}</h4></button>
      <div className="event-card-meta"><span><MapPin size={14} />{event.location}</span><span><Clock3 size={14} />{timeLabel(event.startAt)}</span></div>
      <div className="card-bottom"><span className="attending-note"><span className="mini-avatar">{initials(event.organizerName ?? "E")}</span> by {event.organizerName ?? "Eventful"}{typeof event.ticketsSold === "number" && event.ticketsSold > 0 ? ` · ${event.ticketsSold} going` : ""}</span><button className="card-share" aria-label={`Share ${event.title}`} onClick={onShare}><Share2 size={15} /></button></div>
    </div>
  </article>;
}

function CoverIllustration({ category, index }: { category: string; index: number }) {
  const label = category.toLowerCase();
  return <div className={`cover-illustration illustration-${index % 4}`}>
    <span className="illustration-ring ring-a" /><span className="illustration-ring ring-b" />
    <span className="illustration-type">{label.includes("music") ? "GOOD\nSOUNDS" : label.includes("food") ? "GOOD\nTASTE" : label.includes("sport") ? "GAME\nON" : label.includes("art") ? "MAKE\nBELIEVE" : "ALL\nTOGETHER"}</span>
    <span className="illustration-shape shape-a" /><span className="illustration-shape shape-b" />
    <span className="illustration-star">✳</span>
  </div>;
}

function CreatorDashboard({ events, analytics, onCreate, onShare, onRefresh }: {
  events: EventItem[]; analytics: Analytics | null; onCreate: () => void; onShare: (event: EventItem) => void; onRefresh: () => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [scanOpen, setScanOpen] = useState(false);
  const [manualCode, setManualCode] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [scanResult, setScanResult] = useState("");
  const selectedEvent = events.find((event) => event.id === selected);
  const summary = analytics?.totals ?? { attendees: 0, ticketsSold: 0, ticketsScanned: 0, revenue: 0 };

  const verify = useCallback(async (code: string) => {
    if (!selectedEvent || !code.trim()) return;
    const ticketId = code.trim().match(/^eventful:ticket:([^:]+):/)?.[1];
    if (!ticketId) {
      setScanResult("That QR code doesn’t look like an Eventful ticket.");
      return;
    }
    setVerifying(true);
    try {
      const result = await api.verifyTicket(ticketId, code.trim());
      setScanResult(result.alreadyScanned ? `${result.attendeeName} is already checked in.` : `${result.attendeeName} checked in — have a great time!`);
      setManualCode("");
      onRefresh();
    } catch (error) {
      setScanResult(error instanceof Error ? error.message : "Could not verify ticket.");
    } finally {
      setVerifying(false);
    }
  }, [selectedEvent, onRefresh]);

  return <div className="page-wrap inner-page">
    <div className="dashboard-welcome"><div><div className="eyebrow eyebrow-dark"><span className="eyebrow-dot" /> ORGANIZER STUDIO</div><h1>Your events, <em>in motion.</em></h1><p>A little snapshot of what your community is showing up for.</p></div><button className="button button-dark" onClick={onCreate}><Plus size={16} /> Create an event</button></div>
    <div className="metric-grid">
      <MetricCard icon={<Users size={18} />} label="Total attendees" value={summary.attendees.toLocaleString()} change={`${events.length} ${events.length === 1 ? "event" : "events"} hosted`} tone="mauve" />
      <MetricCard icon={<Ticket size={18} />} label="Tickets sold" value={summary.ticketsSold.toLocaleString()} change="Across all your events" tone="blue" />
      <MetricCard icon={<ShieldCheck size={18} />} label="Checked in" value={summary.ticketsScanned.toLocaleString()} change={summary.ticketsSold ? `${Math.round(summary.ticketsScanned / summary.ticketsSold * 100)}% of tickets` : "No check-ins yet"} tone="green" />
      <MetricCard icon={<CircleDollarSign size={18} />} label="Ticket revenue" value={money(summary.revenue)} change="Confirmed payments" tone="yellow" />
    </div>
    <div className="dashboard-section-heading"><div><h2>Your events</h2><p>Sales, people and check-in — all in one place.</p></div><span className="event-count">{events.length} TOTAL</span></div>
    {!events.length ? <div className="empty-dashboard"><div className="empty-spark"><CalendarDays size={22} /></div><h3>Your first event starts here.</h3><p>Create a page, sell tickets and bring your people together.</p><button className="button button-dark" onClick={onCreate}><Plus size={15} /> Create your first event</button></div> : (
      <div className="creator-event-list">{events.map((event) => <div className="creator-event" key={event.id}>
        <div className={`creator-date ${cardAccents[events.indexOf(event) % cardAccents.length]}`}><strong>{new Date(event.startAt).toLocaleDateString("en-NG", { day: "2-digit" })}</strong><span>{new Date(event.startAt).toLocaleDateString("en-NG", { month: "short" }).toUpperCase()}</span></div>
        <div className="creator-event-name"><span>{event.category}</span><h3>{event.title}</h3><p><MapPin size={13} />{event.location} <i /> {timeLabel(event.startAt)}</p></div>
        <div className="creator-event-stats"><span><Ticket size={15} />{event.ticketsSold ?? 0}<small>sold</small></span><span><ShieldCheck size={15} />{event.ticketsScanned ?? 0}<small>checked in</small></span><strong>{money((event.ticketsSold ?? 0) * event.price)}</strong></div>
        <div className="creator-event-actions"><button className="button button-outline button-small" onClick={() => { setSelected(event.id); setScanOpen(true); setScanResult(""); }}><ShieldCheck size={14} /> Scan tickets</button><button className="icon-button share-small" onClick={() => onShare(event)} aria-label="Share event"><Share2 size={16} /></button></div>
        <div className="creator-attendee-list"><span>RECENT TICKETS</span>{event.attendees?.length ? event.attendees.slice(0, 4).map((attendee) => <div className="attendee-row" key={attendee.ticket_id}><span className="attendee-avatar">{initials(attendee.name)}</span><span className="attendee-info"><b>{attendee.name}</b><small>{attendee.email}</small></span><span className={`ticket-status status-${attendee.status}`}>{attendee.status}</span><span className={`scan-status ${attendee.scanned_at ? "scan-yes" : ""}`}>{attendee.scanned_at ? "Checked in" : "Not checked in"}</span></div>) : <p className="empty-attendees">No ticket holders yet. Share your event to get the word out.</p>}</div>
      </div>)}</div>
    )}
    {analytics && analytics.events.length > 0 && <div className="sales-panel"><div className="dashboard-section-heading"><div><h2>Sales at a glance</h2><p>Ticket sales by event.</p></div><ArrowUpRight size={19} /></div><div className="sales-bars">{analytics.events.slice(0, 6).map((item) => {
      const max = Math.max(...analytics.events.map((event) => event.tickets_sold), 1);
      return <div className="sales-row" key={item.id}><span>{item.title}</span><div className="sales-track"><i style={{ width: `${Math.max(3, item.tickets_sold / max * 100)}%` }} /></div><b>{item.tickets_sold}</b></div>;
    })}</div></div>}
    {scanOpen && selectedEvent && <Modal onClose={() => setScanOpen(false)} title="Check in your guests" eyebrow={selectedEvent.title} className="scanner-modal">
      <div className="scanner-instructions">Scan a guest’s Eventful QR ticket with your camera, or paste its code below.</div>
      <Suspense fallback={<div className="qr-camera camera-error"><div className="camera-overlay">Loading camera scanner…</div></div>}>
        <QrScanner onScan={verify} />
      </Suspense>
      <div className="scanner-divider"><span>OR ENTER CODE</span></div>
      <div className="scanner-manual"><input value={manualCode} onChange={(event) => setManualCode(event.target.value)} placeholder="eventful:ticket:…" /><button className="button button-dark" disabled={verifying || !manualCode.trim()} onClick={() => void verify(manualCode)}>Check</button></div>
      {scanResult && <div className={`scan-result ${scanResult.includes("checked in —") ? "scan-result-success" : "scan-result-error"}`}><ShieldCheck size={17} />{scanResult}</div>}
    </Modal>}
  </div>;
}

function MetricCard({ icon, label, value, change, tone }: { icon: ReactNode; label: string; value: string; change: string; tone: string }) {
  return <div className="metric-card"><div className={`metric-icon ${tone}`}>{icon}</div><span className="metric-label">{label}</span><strong>{value}</strong><small>{change}</small></div>;
}

function AttendeeDashboard({ user, tickets, onTickets, onExplore }: { user: User; tickets: TicketItem[]; onTickets: () => void; onExplore: () => void }) {
  const upcoming = tickets.filter((ticket) => ticket.status === "paid" && new Date(ticket.event.startAt).getTime() > Date.now());
  return <div className="page-wrap inner-page attendee-dashboard">
    <div className="dashboard-welcome"><div><div className="eyebrow eyebrow-dark"><span className="eyebrow-dot" /> YOUR EVENTFUL LIFE</div><h1>Good to see you, <em>{user.name.split(" ")[0]}.</em></h1><p>There’s a whole world of moments waiting to happen.</p></div><button className="button button-dark" onClick={onExplore}><Compass size={16} /> Find an event</button></div>
    <div className="attendee-summary"><div className="summary-art"><span>✳</span><div>Great things<br />are <em>on the calendar.</em></div><small>Make a little room for them.</small></div><div className="summary-stats"><div><strong>{upcoming.length.toString().padStart(2, "0")}</strong><span>UPCOMING MOMENTS</span></div><div><strong>{tickets.filter((item) => item.status === "paid").length.toString().padStart(2, "0")}</strong><span>MEMORIES BOOKED</span></div><button className="button button-outline" onClick={onTickets}>See your tickets <ArrowRight size={15} /></button></div></div>
    <div className="dashboard-section-heading"><div><h2>Coming up for you</h2><p>Your next good time is on the books.</p></div><button className="text-button" onClick={onTickets}>All tickets <ArrowRight size={14} /></button></div>
    {upcoming.length ? <div className="upcoming-list">{upcoming.slice(0, 3).map((ticket) => <div className="upcoming-card" key={ticket.id}><div className="upcoming-date"><b>{new Date(ticket.event.startAt).toLocaleDateString("en-NG", { day: "2-digit" })}</b><span>{new Date(ticket.event.startAt).toLocaleDateString("en-NG", { month: "short" })}</span></div><div><span className="upcoming-eyebrow">IT’S ALMOST TIME</span><h3>{ticket.event.title}</h3><p><MapPin size={13} />{ticket.event.location}</p></div><span className="upcoming-time"><Clock3 size={14} />{timeLabel(ticket.event.startAt)}</span><Ticket size={20} className="upcoming-ticket" /></div>)}</div> : <div className="empty-dashboard"><div className="empty-spark"><Sparkles size={22} /></div><h3>Your calendar has room for something good.</h3><p>Find a concert, a new favourite spot or an experience you can’t stop talking about.</p><button className="button button-dark" onClick={onExplore}>Explore what’s on <ArrowRight size={15} /></button></div>}
  </div>;
}

function TicketsPage({ tickets, onSetReminders, notify }: { tickets: TicketItem[]; onSetReminders: (eventId: string, offsets: number[]) => Promise<void>; notify: (text: string, tone?: Toast["tone"]) => void }) {
  const [qr, setQr] = useState<{ ticketId: string; dataUrl: string; qrData: string } | null>(null);
  const [reminderTicket, setReminderTicket] = useState<TicketItem | null>(null);
  const [reminderOffsets, setReminderOffsets] = useState<number[]>([1440]);
  const paidTickets = tickets.filter((ticket) => ticket.status === "paid");
  const showQr = async (ticket: TicketItem) => {
    try {
      const result = await api.qr(ticket.id);
      setQr({ ticketId: ticket.id, dataUrl: result.dataUrl, qrData: result.qrData });
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not load QR code.", "error");
    }
  };
  return <div className="page-wrap inner-page">
    <div className="dashboard-welcome"><div><div className="eyebrow eyebrow-dark"><span className="eyebrow-dot" /> YOUR POCKET FULL OF PLANS</div><h1>All your <em>good times.</em></h1><p>Tickets, details and the little things you need before you head out.</p></div><span className="event-count">{paidTickets.length} CONFIRMED</span></div>
    {tickets.length ? <div className="ticket-list">{tickets.map((ticket) => <div className="ticket-card" key={ticket.id}>
      <div className={`ticket-decoration ${ticket.status === "paid" ? "ticket-confirmed" : "ticket-pending"}`}><Ticket size={24} /><span>{ticket.status === "paid" ? "CONFIRMED" : "PAYMENT PENDING"}</span></div>
      <div className="ticket-info"><span>{dateLabel(ticket.event.startAt)} <i /> {timeLabel(ticket.event.startAt)}</span><h3>{ticket.event.title}</h3><p><MapPin size={14} />{ticket.event.location}</p><small>Hosted by {ticket.event.organizerName ?? "Eventful"} · {money(ticket.amount)}</small></div>
      <div className="ticket-actions">{ticket.status === "paid" && <>
        <button className="button button-dark button-small" onClick={() => void showQr(ticket)}><ShieldCheck size={14} /> Show ticket QR</button>
        {new Date(ticket.event.startAt).getTime() > Date.now() && <button className="button button-outline button-small" onClick={() => { setReminderTicket(ticket); setReminderOffsets([1440]); }}>Set reminder</button>}
      </>}</div>
    </div>)}</div> : <div className="empty-dashboard"><div className="empty-spark"><Ticket size={22} /></div><h3>Nothing in your pocket just yet.</h3><p>Book a ticket and this is where your upcoming experiences will live.</p><a className="button button-dark" href="/" onClick={(event) => { event.preventDefault(); window.location.assign("/"); }}>Discover events <ArrowRight size={15} /></a></div>}
    {qr && <Modal onClose={() => setQr(null)} title="You’re on the list." eyebrow="YOUR EVENTFUL TICKET" className="qr-ticket-modal">
      <div className="qr-event-name">{tickets.find((ticket) => ticket.id === qr.ticketId)?.event.title}</div>
      <p className="qr-help">Show this code at the door. It’s yours, so keep it safe.</p>
      <img className="ticket-qr-image" src={qr.dataUrl} alt="Your event ticket QR code" />
      <div className="qr-ticket-foot"><ShieldCheck size={15} /> One scan. One unforgettable night.</div>
      <button className="button button-outline qr-copy-button" onClick={() => { void navigator.clipboard.writeText(qr.qrData).then(() => notify("Ticket code copied.")); }}><Copy size={14} /> Copy ticket code</button>
    </Modal>}
    {reminderTicket && <Modal onClose={() => setReminderTicket(null)} title="We’ll give you a nudge." eyebrow="REMIND ME ABOUT THIS" className="reminder-modal">
      <p className="reminder-event-name">{reminderTicket.event.title}</p>
      <ReminderOptions values={reminderOffsets} onChange={setReminderOffsets} />
      <button className="button button-dark modal-submit" onClick={() => void onSetReminders(reminderTicket.event.id, reminderOffsets).then(() => setReminderTicket(null)).catch((error: Error) => notify(error.message, "error"))}><Bell size={15} /> Save my reminders</button>
    </Modal>}
  </div>;
}

function ReminderOptions({ values, onChange }: { values: number[]; onChange: (values: number[]) => void }) {
  const choices = [{ value: 60, text: "1 hour before" }, { value: 1440, text: "1 day before" }, { value: 10080, text: "1 week before" }];
  const toggle = (value: number) => onChange(values.includes(value) ? values.filter((item) => item !== value) : [...values, value]);
  const [customAmount, setCustomAmount] = useState("2");
  const [customUnit, setCustomUnit] = useState("hours");
  const customValue = Number(customAmount) * (customUnit === "days" ? 1440 : customUnit === "weeks" ? 10080 : 60);
  return <div className="reminder-options">
    <span className="form-label">Choose when you’d like a reminder</span>
    {choices.map((choice) => <label className="reminder-choice" key={choice.value}><input type="checkbox" checked={values.includes(choice.value)} onChange={() => toggle(choice.value)} /><span className="custom-checkbox"><Check size={12} /></span>{choice.text}</label>)}
    <div className="custom-reminder"><span>Or choose your own:</span><input aria-label="Custom reminder amount" type="number" min="1" max="30" value={customAmount} onChange={(event) => setCustomAmount(event.target.value)} /><select aria-label="Custom reminder unit" value={customUnit} onChange={(event) => setCustomUnit(event.target.value)}><option value="hours">hours</option><option value="days">days</option><option value="weeks">weeks</option></select><button className="text-button" disabled={!customValue || values.includes(customValue)} onClick={() => toggle(customValue)}>Add</button></div>
  </div>;
}

function AuthDialog({ mode, setMode, onClose, onComplete }: { mode: "login" | "register"; setMode: (mode: "login" | "register") => void; onClose: () => void; onComplete: (user: User, token: string) => void }) {
  const [role, setRole] = useState<Role>("attendee");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      const result = mode === "register"
        ? await api.register({ name, email, password, role })
        : await api.login({ email, password });
      onComplete(result.user, result.token);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not sign you in.");
    } finally {
      setBusy(false);
    }
  };
  return <Modal onClose={onClose} title={mode === "register" ? "The good stuff starts here." : "Welcome back."} eyebrow={mode === "register" ? "JOIN EVENTFUL" : "SIGN IN"} className="auth-modal">
    <p className="modal-description">{mode === "register" ? "Make room for new stories, new people and your next favourite night." : "Pick up where you left off. Your next moment is waiting."}</p>
    <form onSubmit={(event) => void submit(event)} className="form-stack">
      {mode === "register" && <>
        <div className="role-picker"><button type="button" className={role === "attendee" ? "role-active" : ""} onClick={() => setRole("attendee")}><Ticket size={17} /><span><b>I’m here to go</b><small>Find and book experiences</small></span></button><button type="button" className={role === "creator" ? "role-active" : ""} onClick={() => setRole("creator")}><Sparkles size={17} /><span><b>I’m here to host</b><small>Create and manage events</small></span></button></div>
        <label className="form-field"><span>Your name</span><input value={name} onChange={(event) => setName(event.target.value)} placeholder="What should we call you?" required minLength={2} maxLength={80} autoComplete="name" /></label>
      </>}
      <label className="form-field"><span>Email address</span><input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" required autoComplete="email" /></label>
      <label className="form-field"><span>Password</span><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="At least 8 characters" minLength={8} required autoComplete={mode === "register" ? "new-password" : "current-password"} /></label>
      {error && <div className="form-error"><X size={14} />{error}</div>}
      <button type="submit" className="button button-dark modal-submit" disabled={busy}>{busy ? "One moment..." : mode === "register" ? "Create your account" : "Log in"} <ArrowRight size={15} /></button>
    </form>
    <div className="auth-switch">{mode === "register" ? "Already found us?" : "New around here?"} <button className="text-button" onClick={() => setMode(mode === "register" ? "login" : "register")}>{mode === "register" ? "Log in" : "Create an account"}</button></div>
  </Modal>;
}

function CreateEventDialog({ onClose, onCreated }: { onClose: () => void; onCreated: () => Promise<void> }) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("Music");
  const [location, setLocation] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [startAt, setStartAt] = useState("");
  const [endAt, setEndAt] = useState("");
  const [price, setPrice] = useState("0");
  const [capacity, setCapacity] = useState("");
  const [reminders, setReminders] = useState<number[]>([1440]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.createEvent({
        title, description, category, location, imageUrl,
        startAt: new Date(startAt).toISOString(), endAt: new Date(endAt).toISOString(),
        price: Number(price), capacity: capacity ? Number(capacity) : null, remindersBefore: reminders,
      });
      await onCreated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create this event.");
    } finally {
      setBusy(false);
    }
  };
  return <Modal onClose={onClose} title="Bring your people together." eyebrow="MAKE SOMETHING HAPPEN" className="create-modal">
    <form className="form-stack create-form" onSubmit={(event) => void submit(event)}>
      <label className="form-field"><span>Give your event a name</span><input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="A night to remember..." required minLength={3} maxLength={120} /></label>
      <label className="form-field"><span>Tell people what to expect</span><textarea value={description} onChange={(event) => setDescription(event.target.value)} placeholder="What makes this one special?" required minLength={10} maxLength={5000} rows={3} /></label>
      <div className="form-row"><label className="form-field"><span>Category</span><select value={category} onChange={(event) => setCategory(event.target.value)}>{["Music", "Arts & culture", "Food & drink", "Business", "Sports", "Community", "Theatre"].map((item) => <option key={item}>{item}</option>)}</select></label><label className="form-field"><span>Ticket price (₦)</span><input type="number" min="0" step="1" value={price} onChange={(event) => setPrice(event.target.value)} required /></label></div>
      <label className="form-field"><span>Where is it happening?</span><input value={location} onChange={(event) => setLocation(event.target.value)} placeholder="Venue, city or address" required maxLength={200} /></label>
      <label className="form-field"><span>Cover image URL <small>optional</small></span><input type="url" value={imageUrl} onChange={(event) => setImageUrl(event.target.value)} placeholder="https://..." /></label>
      <div className="form-row"><label className="form-field"><span>Starts</span><input type="datetime-local" value={startAt} onChange={(event) => setStartAt(event.target.value)} required /></label><label className="form-field"><span>Ends</span><input type="datetime-local" value={endAt} onChange={(event) => setEndAt(event.target.value)} required /></label></div>
      <label className="form-field"><span>Ticket capacity <small>leave empty for unlimited</small></span><input type="number" min="1" value={capacity} onChange={(event) => setCapacity(event.target.value)} placeholder="Unlimited" /></label>
      <div className="creator-reminder-setting"><span className="form-label">Remind attendees before the event</span><p>Attendees can also choose their own reminders.</p><ReminderOptions values={reminders} onChange={setReminders} /></div>
      {error && <div className="form-error"><X size={14} />{error}</div>}
      <button type="submit" className="button button-dark modal-submit" disabled={busy}>{busy ? "Creating your event..." : "Publish event"} <ArrowRight size={15} /></button>
    </form>
  </Modal>;
}

function EventDialog({ event, user, busy, onClose, onBook, onShare, onAuth }: {
  event: EventItem; user: User | null; busy: boolean; onClose: () => void; onBook: () => void; onShare: () => void; onAuth: (mode?: "login" | "register") => void;
}) {
  const isFull = event.capacity !== null && (event.ticketsSold ?? 0) >= event.capacity;
  return <Modal onClose={onClose} title={event.title} eyebrow={event.category} className="event-dialog">
    <div className={`event-dialog-cover ${cardAccents[Math.abs(event.title.length) % cardAccents.length]}`} style={event.imageUrl ? { backgroundImage: `linear-gradient(0deg,rgba(12,14,20,.62),transparent),url("${event.imageUrl}")` } : undefined}>
      {!event.imageUrl && <CoverIllustration category={event.category} index={event.title.length} />}
      <span><CalendarDays size={14} />{dateLabel(event.startAt)}</span><span><Clock3 size={14} />{timeLabel(event.startAt)}–{timeLabel(event.endAt)}</span>
    </div>
    <div className="event-detail-meta"><span><MapPin size={15} />{event.location}</span><span><Users size={15} />{event.ticketsSold ?? 0}{event.capacity ? ` / ${event.capacity}` : ""} going</span></div>
    <p className="event-description">{event.description}</p>
    <div className="organizer-line"><span className="organizer-avatar">{initials(event.organizerName ?? "E")}</span><span>Hosted by <b>{event.organizerName ?? "Eventful"}</b></span><button className="text-button share-detail" onClick={onShare}><Share2 size={15} /> Share</button></div>
    <div className="event-booking-bar"><span><small>YOUR TICKET</small><strong>{money(event.price)}</strong></span><button className="button button-dark" disabled={busy || isFull} onClick={() => user ? onBook() : onAuth("register")}>{isFull ? "Sold out" : busy ? "One moment..." : event.price ? "Get tickets" : "Reserve my spot"} <ArrowRight size={15} /></button></div>
  </Modal>;
}

function Modal({ children, onClose, title, eyebrow, className = "" }: { children: ReactNode; onClose: () => void; title: string; eyebrow: string; className?: string }) {
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", handleKey);
    document.body.classList.add("modal-open");
    return () => { document.removeEventListener("keydown", handleKey); document.body.classList.remove("modal-open"); };
  }, [onClose]);
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className={`modal-panel ${className}`} role="dialog" aria-modal="true" aria-label={title}>
      <button className="modal-close" onClick={onClose} aria-label="Close dialog"><X size={18} /></button>
      <div className="modal-eyebrow">{eyebrow}</div><h2>{title}</h2>{children}
    </section>
  </div>;
}

export default App;
