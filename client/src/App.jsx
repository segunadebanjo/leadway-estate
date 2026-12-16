import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { Link, Navigate, NavLink, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { homeFor, useAuth } from './auth.jsx';
import { api, qs } from './api.js';
import { Loading, useDebounced } from './components/ui.jsx';
import { Icon } from './components/icons.jsx';
import { unitName, useUnit } from './unit.jsx';
import { Login, ForgotPassword, ResetPassword, ChangePassword } from './pages/Auth.jsx';
const Receipt = lazy(() => import('./pages/Receipt.jsx'));
const Notifications = lazy(() => import('./pages/Notifications.jsx'));
const Documents = lazy(() => import('./pages/Documents.jsx'));
const Account = lazy(() => import('./pages/Account.jsx'));
const Dashboard = lazy(() => import('./pages/admin/Dashboard.jsx'));
const Residents = lazy(() => import('./pages/admin/Residents.jsx'));
const ResidentDetail = lazy(() => import('./pages/admin/ResidentDetail.jsx'));
const ReceivePayment = lazy(() => import('./pages/admin/ReceivePayment.jsx'));
const Ledger = lazy(() => import('./pages/admin/Ledger.jsx'));
const Expenses = lazy(() => import('./pages/admin/Expenses.jsx'));
const accounts = () => import('./pages/admin/Accounts.jsx');
const Journals = lazy(() => accounts().then((m) => ({ default: m.Journals })));
const ChartOfAccounts = lazy(() => accounts().then((m) => ({ default: m.ChartOfAccounts })));
const TrialBalance = lazy(() => accounts().then((m) => ({ default: m.TrialBalance })));
const IncomeStatement = lazy(() => accounts().then((m) => ({ default: m.IncomeStatement })));
const BalanceSheet = lazy(() => accounts().then((m) => ({ default: m.BalanceSheet })));
const AccountLedger = lazy(() => accounts().then((m) => ({ default: m.AccountLedger })));
const AccountsSetup = lazy(() => accounts().then((m) => ({ default: m.AccountsSetup })));
const Assets = lazy(() => import('./pages/admin/Assets.jsx'));
const Reports = lazy(() => import('./pages/admin/Reports.jsx'));
const Broadcast = lazy(() => import('./pages/admin/Broadcast.jsx'));
const AuditLog = lazy(() => import('./pages/admin/AuditLog.jsx'));
const Home = lazy(() => import('./pages/resident/Home.jsx'));
const MyPayments = lazy(() => import('./pages/resident/MyPayments.jsx'));
const Statement = lazy(() => import('./pages/resident/Statement.jsx'));
const MyVisitors = lazy(() => import('./pages/resident/MyVisitors.jsx'));
const PayCallback = lazy(() => import('./pages/resident/PayCallback.jsx'));
const Gate = lazy(() => import('./pages/security/Gate.jsx'));
const Reminders = lazy(() => import('./pages/admin/Reminders.jsx'));
const Plans = lazy(() => import('./pages/admin/Plans.jsx'));
const Settings = lazy(() => import('./pages/admin/Settings.jsx'));
const Community = lazy(() => import('./pages/Community.jsx'));
const Household = lazy(() => import('./pages/Household.jsx'));
const Units = lazy(() => import('./pages/Units.jsx'));
const MyHome = lazy(() => import('./pages/resident/MyHome.jsx'));
const WorkOrders = lazy(() => import('./pages/WorkOrders.jsx'));
const Amenities = lazy(() => import('./pages/Amenities.jsx'));
const Incidents = lazy(() => import('./pages/Incidents.jsx'));
const Handovers = lazy(() => import('./pages/Handovers.jsx'));
const Contacts = lazy(() => import('./pages/Contacts.jsx'));
const Utilities = lazy(() => import('./pages/admin/Utilities.jsx'));
const DebitNoteView = lazy(() => import('./pages/DebitNotes.jsx').then((m) => ({ default: m.DebitNoteView })));
const DebitNotesAdmin = lazy(() => import('./pages/DebitNotes.jsx').then((m) => ({ default: m.DebitNotesAdmin })));
const MyDebitNotes = lazy(() => import('./pages/DebitNotes.jsx').then((m) => ({ default: m.MyDebitNotes })));

const M = ['RESIDENT', 'LANDLORD'];
const STAFF = ['ADMIN', 'FACILITY_MANAGER', 'SECURITY'];

// One menu for everyone; each item says which roles see it. `mobile` items fill the phone bottom bar.
const NAV = [
  { section: 'Overview', roles: ['ADMIN'] },
  { to: '/admin', label: 'Dashboard', icon: 'chart', end: true, roles: ['ADMIN'], mobile: true },
  { to: '/', label: 'Summary', icon: 'home', end: true, roles: M, mobile: true },
  { to: '/my-home', label: 'My home', icon: 'building', roles: M },
  { section: 'Money', roles: ['ADMIN', ...M] },
  { to: '/payments', label: 'Payments & receipts', short: 'Payments', icon: 'wallet', roles: M, mobile: true },
  { to: '/debit-notes', label: 'Debit notes', icon: 'file', roles: M },
  { to: '/statement', label: 'Statement', icon: 'receipt', roles: M },
  { to: '/admin/residents', label: 'Residents', icon: 'users', roles: ['ADMIN'], mobile: true },
  { to: '/admin/receive-payment', label: 'Receive payment', icon: 'card', roles: ['ADMIN'] },
  { to: '/admin/debit-notes', label: 'Debit notes', icon: 'file', roles: ['ADMIN'] },
  { to: '/admin/utilities', label: 'Utility billing', icon: 'bolt', roles: ['ADMIN'] },
  { to: '/admin/ledger', label: 'Ledger', icon: 'list', roles: ['ADMIN'] },
  { to: '/admin/reminders', label: 'Reminders', icon: 'clock', roles: ['ADMIN'] },
  { to: '/admin/plans', label: 'Payment plans', icon: 'calendar', roles: ['ADMIN'] },
  { to: '/admin/reports', label: 'Reports', icon: 'chart', roles: ['ADMIN'] },
  { section: 'Accounts', roles: ['ADMIN'] },
  { to: '/admin/expenses', label: 'Expenses', icon: 'receipt', roles: ['ADMIN'] },
  { to: '/accounts/journals', label: 'Journals', icon: 'list', roles: ['ADMIN'] },
  { to: '/accounts/income-expenditure', label: 'Income & expenditure', icon: 'chart', roles: ['ADMIN'] },
  { to: '/accounts/balance-sheet', label: 'Balance sheet', icon: 'file', roles: ['ADMIN'] },
  { to: '/accounts/trial-balance', label: 'Trial balance', icon: 'list', roles: ['ADMIN'] },
  { to: '/accounts/ledger', label: 'General ledger & cash book', short: 'Ledger', icon: 'wallet', roles: ['ADMIN'] },
  { to: '/accounts/chart', label: 'Chart of accounts', icon: 'box', roles: ['ADMIN'] },
  { to: '/accounts/months', label: 'Months & setup', icon: 'calendar', roles: ['ADMIN'] },
  { section: 'Estate', roles: ['ADMIN', 'FACILITY_MANAGER', ...M] },
  { to: '/units', label: 'Units & occupancy', icon: 'building', roles: STAFF },
  { to: '/work-orders', label: 'Work orders', short: 'Repairs', icon: 'wrench', count: 'work', roles: ['ADMIN', 'FACILITY_MANAGER', ...M], mobile: true },
  { to: '/amenities', label: 'Amenities', icon: 'calendar', roles: ['ADMIN', 'FACILITY_MANAGER', ...M] },
  { to: '/admin/assets', label: 'Assets', icon: 'box', roles: ['ADMIN'] },
  { section: 'Security', roles: ['ADMIN', 'SECURITY', ...M] },
  { to: '/gate', label: 'Gate', icon: 'shield', roles: ['ADMIN', 'SECURITY'], mobile: true },
  { to: '/visitors', label: 'Visitor passes', short: 'Visitors', icon: 'key', roles: M, mobile: true },
  { to: '/household', label: 'Household & vehicles', icon: 'users', roles: M },
  { to: '/incidents', label: 'Incidents', icon: 'alert', count: 'incidents', roles: ['ADMIN', 'SECURITY', 'FACILITY_MANAGER', ...M], mobile: ['SECURITY'] },
  { to: '/handovers', label: 'Shift handover', short: 'Handover', icon: 'clock', roles: ['ADMIN', 'SECURITY'], mobile: ['SECURITY'] },
  { to: '/contacts', label: 'Emergency contacts', icon: 'phone', roles: null },
  { section: 'Community', roles: null },
  { to: '/admin/broadcast', label: 'Notices', icon: 'megaphone', roles: ['ADMIN'] },
  { to: '/community', label: 'Meetings & polls', icon: 'users', roles: ['ADMIN', ...M] },
  { to: '/documents', label: 'Documents', icon: 'file', roles: null },
  { section: 'Admin', roles: ['ADMIN'] },
  { to: '/admin/settings', label: 'Settings', icon: 'settings', roles: ['ADMIN'] },
  { to: '/admin/audit', label: 'Audit log', icon: 'list', roles: ['ADMIN'] },
];

const navFor = (role) => {
  const items = NAV.filter((i) => !i.roles || i.roles.includes(role));
  // Drop section headings with nothing under them.
  return items.filter((i, k) => !i.section || (items[k + 1] && !items[k + 1].section));
};
const ROLE_LABEL = { ADMIN: 'Estate admin', RESIDENT: 'Resident', LANDLORD: 'Landlord', FACILITY_MANAGER: 'Facility manager', SECURITY: 'Security' };

function useCounts(user) {
  const location = useLocation();
  const [counts, setCounts] = useState({});
  useEffect(() => {
    if (!user) return;
    let live = true;
    (async () => {
      const next = {};
      const tasks = [api.get('/api/me/notifications').then((r) => (next.notifications = r.unread))];
      if (['ADMIN', 'FACILITY_MANAGER'].includes(user.role)) tasks.push(api.get('/api/work-orders?status=OPEN&pageSize=1').then((r) => (next.work = r.counts?.OPEN || 0)));
      if (['ADMIN', 'SECURITY'].includes(user.role)) tasks.push(api.get('/api/security/incidents?status=OPEN&pageSize=1').then((r) => (next.incidents = r.total)));
      await Promise.allSettled(tasks); // counts are best-effort
      if (live) setCounts(next);
    })();
    return () => {
      live = false;
    };
  }, [user, location.pathname]);
  return counts;
}

// Sections become the header's tabs; items before the first heading form "Home".
const areasFor = (items) => {
  const areas = [];
  for (const item of items) {
    if (item.section) areas.push({ name: item.section, items: [] });
    else {
      if (!areas.length) areas.push({ name: 'Home', items: [] });
      areas[areas.length - 1].items.push(item);
    }
  }
  return areas.filter((a) => a.items.length);
};
const matches = (item, path) => path === item.to || (!item.end && item.to !== '/' && path.startsWith(item.to + '/'));
// The area holding the page you are on: the longest matching link wins (/admin/ledger over /admin).
const areaOf = (areas, path) => {
  let best = null;
  for (const area of areas) for (const item of area.items) if (matches(item, path) && (!best || item.to.length > best.len)) best = { area, len: item.to.length };
  return best?.area;
};

// What "Create" offers, by role. `create: true` opens the page's form straight away.
const CREATE = {
  ADMIN: [
    { to: '/admin/receive-payment', label: 'Receive a payment', icon: 'card' },
    { to: '/admin/residents', label: 'Resident', icon: 'users', create: true },
    { to: '/work-orders', label: 'Work order', icon: 'wrench', create: true },
    { to: '/admin/utilities', label: 'Meter reading', icon: 'bolt' },
    { to: '/admin/broadcast', label: 'Notice', icon: 'megaphone' },
    { to: '/incidents', label: 'Incident report', icon: 'alert', create: true },
  ],
  FACILITY_MANAGER: [
    { to: '/work-orders', label: 'Work order', icon: 'wrench', create: true },
    { to: '/incidents', label: 'Incident report', icon: 'alert', create: true },
  ],
  SECURITY: [
    { to: '/gate', label: 'Walk-in visitor', icon: 'door', create: true },
    { to: '/incidents', label: 'Incident report', icon: 'alert', create: true },
    { to: '/handovers', label: 'Shift handover', icon: 'clock' },
  ],
  MEMBER: [
    { to: '/visitors', label: 'Visitor pass', icon: 'key', create: true },
    { to: '/work-orders', label: 'Repair request', icon: 'wrench', create: true },
    { to: '/amenities', label: 'Amenity booking', icon: 'calendar' },
    { to: '/incidents', label: 'Incident report', icon: 'alert', create: true },
  ],
};

// Closes a popover on an outside click or Escape.
function useDismiss(open, setOpen, ref) {
  useEffect(() => {
    if (!open) return;
    const close = (e) => !ref.current?.contains(e.target) && setOpen(false);
    const esc = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open, setOpen, ref]);
}

function AreaTab({ area, current, open, setOpen, badge }) {
  const ref = useRef(null);
  const [pos, setPos] = useState(null);
  const single = area.items.length === 1;
  if (single) {
    const item = area.items[0];
    return (
      <Link to={item.to} className={`area-tab ${current ? 'on' : ''}`} aria-current={current ? 'page' : undefined}>
        {area.name === 'Home' || area.name === 'Overview' ? item.label : area.name}
        {badge(item)}
      </Link>
    );
  }
  const toggle = () => {
    const r = ref.current.getBoundingClientRect();
    setPos({ top: r.bottom + 6, left: Math.min(r.left, window.innerWidth - 260) });
    setOpen(open ? null : area.name);
  };
  return (
    <>
      <button ref={ref} type="button" className={`area-tab ${current ? 'on' : ''}`} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
        {area.name}
        <Icon name="chevronDown" size={16} />
      </button>
      {open && pos && (
        <div className="area-pop" role="menu" style={{ top: pos.top, left: pos.left }} data-area-pop>
          {area.items.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.end} role="menuitem" onClick={() => setOpen(null)}>
              <Icon name={item.icon} size={17} />
              {item.label}
              {badge(item)}
            </NavLink>
          ))}
        </div>
      )}
    </>
  );
}

function AreaTabs({ areas, currentArea, badge }) {
  const [open, setOpen] = useState(null);
  const ref = useRef(null);
  const location = useLocation();
  useEffect(() => setOpen(null), [location.pathname]);
  useEffect(() => {
    if (!open) return;
    const close = (e) => !ref.current?.contains(e.target) && !e.target.closest?.('[data-area-pop]') && setOpen(null);
    const esc = (e) => e.key === 'Escape' && setOpen(null);
    const away = () => setOpen(null);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    window.addEventListener('resize', away);
    window.addEventListener('scroll', away, true);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
      window.removeEventListener('resize', away);
      window.removeEventListener('scroll', away, true);
    };
  }, [open]);
  return (
    <nav className="area-tabs" aria-label="Sections" ref={ref}>
      {areas.map((area) => (
        <AreaTab key={area.name} area={area} current={area === currentArea} open={open === area.name} setOpen={setOpen} badge={badge} />
      ))}
    </nav>
  );
}

function CreateMenu({ role }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const navigate = useNavigate();
  useDismiss(open, setOpen, ref);
  const items = CREATE[M.includes(role) ? 'MEMBER' : role] || [];
  if (!items.length) return null;
  return (
    <div className="menu" ref={ref}>
      <button className="btn btn-create" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} aria-label="Create">
        <Icon name="plus" size={18} />
        <span className="create-label">Create</span>
      </button>
      {open && (
        <div className="menu-pop" role="menu">
          <div className="menu-head muted small">Create new</div>
          {items.map((item) => (
            <button
              key={item.label}
              role="menuitem"
              onClick={() => {
                setOpen(false);
                navigate(item.to, item.create ? { state: { create: true } } : undefined);
              }}
            >
              <Icon name={item.icon} /> {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ThemeToggle() {
  const systemDark = () => window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  const [dark, setDark] = useState(() => (document.documentElement.dataset.theme || (systemDark() ? 'dark' : 'light')) === 'dark');
  const flip = () => {
    const next = dark ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem('lwe.theme', next);
    } catch {
      /* private mode */
    }
    setDark(!dark);
  };
  return (
    <button className="round-btn theme-btn" onClick={flip} aria-label={dark ? 'Use light theme' : 'Use dark theme'} title={dark ? 'Light theme' : 'Dark theme'}>
      <Icon name={dark ? 'sun' : 'moon'} size={18} />
    </button>
  );
}

const SEARCH_LABEL = { member: 'Members', unit: 'Units', pass: 'Visitor passes', work_order: 'Work orders', incident: 'Incidents', document: 'Documents' };

function GlobalSearch({ onClose }) {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [results, setResults] = useState(null);
  const [active, setActive] = useState(0);
  const input = useRef(null);
  const dq = useDebounced(q.trim(), 250);
  useEffect(() => {
    input.current?.focus();
    document.body.classList.add('modal-open');
    return () => document.body.classList.remove('modal-open');
  }, []);
  useEffect(() => {
    if (dq.length < 2) return setResults(null);
    let live = true;
    api
      .get(`/api/search${qs({ q: dq })}`)
      .then((r) => live && (setResults(r.results), setActive(0)))
      .catch(() => live && setResults([]));
    return () => {
      live = false;
    };
  }, [dq]);
  const go = (r) => {
    navigate(r.href);
    onClose();
  };
  const onKeyDown = (e) => {
    if (e.key === 'Escape') return onClose();
    if (!results?.length) return;
    if (e.key === 'ArrowDown') (e.preventDefault(), setActive((a) => Math.min(a + 1, results.length - 1)));
    else if (e.key === 'ArrowUp') (e.preventDefault(), setActive((a) => Math.max(a - 1, 0)));
    else if (e.key === 'Enter') go(results[active]);
  };
  let lastType = null;
  return (
    <div className="search-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="global-search" role="search">
        <Icon name="search" className="icon-search" size={18} />
        <input
          ref={input}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Search members, units, passes, work orders…"
          aria-label="Search the estate"
          aria-expanded={!!results}
          aria-controls="search-results"
        />
        <kbd>Esc</kbd>
        {results ? (
          <div className="search-results" id="search-results" role="listbox">
            {!results.length && <div className="empty">Nothing matches “{dq}”.</div>}
            {results.map((r, i) => {
              const head = r.type !== lastType ? <div className="search-group">{SEARCH_LABEL[r.type] || r.type}</div> : null;
              lastType = r.type;
              return (
                <div key={`${r.type}-${r.id}`}>
                  {head}
                  <button type="button" role="option" aria-selected={i === active} className={`search-item ${i === active ? 'on' : ''}`} onClick={() => go(r)}>
                    <span>{r.title}</span>
                    <span className="muted">{r.subtitle}</span>
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="search-hint muted small">Type at least two letters. Press / or Ctrl+K from anywhere to search.</div>
        )}
      </div>
    </div>
  );
}

function UnitSwitcher() {
  const { units, unitId, setUnitId } = useUnit();
  if (units.length < 2) return null;
  return (
    <label className="unit-switcher">
      <span className="sr-only">Unit</span>
      <select value={unitId || ''} onChange={(e) => setUnitId(Number(e.target.value))} title="Which unit you are acting for">
        {units.map((u) => (
          <option key={u.unit.id} value={u.unit.id}>
            {unitName(u.unit)} ({u.kind === 'OWNER' ? 'owner' : 'tenant'})
          </option>
        ))}
      </select>
    </label>
  );
}

function ProfileMenu({ user, logout }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useDismiss(open, setOpen, ref);
  const initials = `${user.firstName?.[0] || ''}${user.lastName?.[0] || ''}`.toUpperCase();
  return (
    <div className="menu" ref={ref}>
      <button className="menu-btn" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}>
        <span className="avatar">{initials}</span>
        <span className="menu-name small">{user.firstName}</span>
        <Icon name="chevronDown" size={15} />
      </button>
      {open && (
        <div className="menu-pop" role="menu" onClick={() => setOpen(false)}>
          <div className="menu-head">
            <strong>
              {user.firstName} {user.lastName}
            </strong>
            <div className="muted small">
              {ROLE_LABEL[user.role]} · {user.membershipId}
            </div>
          </div>
          <Link to="/account" role="menuitem">
            <Icon name="settings" /> My account
          </Link>
          <Link to="/notifications" role="menuitem">
            <Icon name="bell" /> Notifications
          </Link>
          <button role="menuitem" onClick={logout}>
            <Icon name="logout" /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}

function Shell() {
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const location = useLocation();
  const counts = useCounts(user);
  const items = navFor(user.role);
  const areas = areasFor(items);
  // Pages outside every section (account, notifications) keep the section you came from.
  const lastArea = useRef(null);
  const found = areaOf(areas, location.pathname);
  if (found) lastArea.current = found.name;
  const currentArea = found || areas.find((a) => a.name === lastArea.current) || areas[0];
  const mobile = items.filter((i) => i.mobile === true || (Array.isArray(i.mobile) && i.mobile.includes(user.role))).slice(0, 4);
  useEffect(() => setOpen(false), [location.pathname]);
  useEffect(() => {
    if (!open) return;
    const esc = (e) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', esc);
    document.body.classList.add('modal-open');
    return () => {
      window.removeEventListener('keydown', esc);
      document.body.classList.remove('modal-open');
    };
  }, [open]);
  useEffect(() => {
    const onKey = (e) => {
      if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName))) {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const badge = (item) => item.count && counts[item.count] > 0 && <span className="nav-count">{counts[item.count]}</span>;
  const pillCount = (item) => item.count && counts[item.count] > 0 && <span className="pill-count">{counts[item.count]} open</span>;
  const brand = (
    <>
      <span className="brand-mark">
        <Icon name="home" size={18} />
      </span>
      <span className="brand-text">
        Leadway Estate
        <small>Mowe, Ogun State</small>
      </span>
    </>
  );
  return (
    <div className={`shell ${open ? 'nav-open' : ''}`} onClick={(e) => open && e.target === e.currentTarget && setOpen(false)}>
      <aside className="sidebar" aria-label="Main menu">
        <div className="brand">{brand}</div>
        <nav className="nav">
          {items.map((item, i) =>
            item.section ? (
              <div className="nav-section" key={i}>
                {item.section}
              </div>
            ) : (
              <NavLink key={item.to} to={item.to} end={item.end}>
                <Icon name={item.icon} size={18} />
                <span className="nav-label">{item.label}</span>
                {badge(item)}
              </NavLink>
            ),
          )}
        </nav>
      </aside>
      <header className="site-header">
        <div className="site-bar">
          <button className="icon-btn topbar-menu" onClick={() => setOpen(true)} aria-label="Open menu">
            <Icon name="menu" />
          </button>
          <Link to={homeFor(user)} className="brand" aria-label="Leadway Estate home">
            {brand}
          </Link>
          <AreaTabs areas={areas} currentArea={currentArea} badge={badge} />
          <div className="site-actions">
            <button className="round-btn" onClick={() => setSearchOpen(true)} aria-label="Search" title="Search (/)">
              <Icon name="search" size={18} />
            </button>
            <UnitSwitcher />
            <CreateMenu role={user.role} />
            <ThemeToggle />
            <Link to="/notifications" className="round-btn" aria-label={`Notifications${counts.notifications ? `, ${counts.notifications} unread` : ''}`}>
              <Icon name="bell" size={18} />
              {counts.notifications > 0 && <span className="dot">{counts.notifications > 99 ? '99+' : counts.notifications}</span>}
            </Link>
            <ProfileMenu user={user} logout={logout} />
          </div>
        </div>
        {currentArea && currentArea.items.length > 1 && (
          <div className="subnav-wrap">
            <nav className="subnav" aria-label={currentArea.name}>
              <span className="subnav-title">{currentArea.name}</span>
              {currentArea.items.map((item) => (
                <NavLink key={item.to} to={item.to} end={item.end}>
                  {item.label}
                  {pillCount(item)}
                </NavLink>
              ))}
            </nav>
          </div>
        )}
      </header>
      {searchOpen && <GlobalSearch onClose={() => setSearchOpen(false)} />}
      <main className="main" id="main">
        <Suspense fallback={<Loading />}>
          <Outlet />
        </Suspense>
      </main>
      <nav className="bottom-nav" aria-label="Quick links">
        {mobile.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.end}>
            <Icon name={item.icon} size={21} />
            {item.short || item.label}
            {badge(item)}
          </NavLink>
        ))}
        <button onClick={() => setOpen(true)}>
          <Icon name="more" size={21} />
          More
        </button>
      </nav>
    </div>
  );
}

function RequireAuth({ roles }) {
  const { user } = useAuth();
  const location = useLocation();
  if (user === undefined) return <Loading />;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  if (user.mustChangePassword) return <Navigate to="/change-password" replace />;
  if (roles && !roles.includes(user.role)) return <Navigate to={homeFor(user)} replace />;
  return <Outlet />;
}

export default function App() {
  return (
    <Suspense fallback={<Loading />}>
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/change-password" element={<ChangePassword />} />

      <Route element={<RequireAuth />}>
        <Route element={<Shell />}>
          <Route path="/receipts/:id" element={<Receipt />} />
          <Route path="/notifications" element={<Notifications />} />
          <Route path="/documents" element={<Documents />} />
          <Route path="/account" element={<Account />} />
          <Route path="/incidents" element={<Incidents />} />
          <Route path="/contacts" element={<Contacts />} />
          <Route path="/requests" element={<Navigate to="/work-orders" replace />} />
          <Route path="/admin/requests" element={<Navigate to="/work-orders" replace />} />

          <Route element={<RequireAuth roles={M} />}>
            <Route path="/" element={<Home />} />
            <Route path="/payments" element={<MyPayments />} />
            <Route path="/statement" element={<Statement />} />
            <Route path="/debit-notes" element={<MyDebitNotes />} />
            <Route path="/my-home" element={<MyHome />} />
            <Route path="/visitors" element={<MyVisitors />} />
            <Route path="/pay/callback" element={<PayCallback />} />
            <Route path="/household" element={<Household />} />
          </Route>

          <Route element={<RequireAuth roles={['SECURITY', 'ADMIN']} />}>
            <Route path="/gate" element={<Gate />} />
          </Route>

          <Route element={<RequireAuth roles={STAFF} />}>
            <Route path="/units" element={<Units />} />
          </Route>
          <Route element={<RequireAuth roles={['ADMIN', 'SECURITY']} />}>
            <Route path="/handovers" element={<Handovers />} />
          </Route>
          <Route element={<RequireAuth roles={['ADMIN', 'FACILITY_MANAGER', ...M]} />}>
            <Route path="/work-orders" element={<WorkOrders />} />
            <Route path="/amenities" element={<Amenities />} />
          </Route>

          <Route element={<RequireAuth roles={['ADMIN', ...M]} />}>
            <Route path="/community" element={<Community />} />
            <Route path="/debit-notes/:id" element={<DebitNoteView />} />
          </Route>

          <Route element={<RequireAuth roles={['ADMIN']} />}>
            <Route path="/admin" element={<Dashboard />} />
            <Route path="/admin/residents" element={<Residents />} />
            <Route path="/admin/residents/:id" element={<ResidentDetail />} />
            <Route path="/admin/receive-payment" element={<ReceivePayment />} />
            <Route path="/admin/ledger" element={<Ledger />} />
            <Route path="/admin/debit-notes" element={<DebitNotesAdmin />} />
            <Route path="/admin/expenses" element={<Expenses />} />
            <Route path="/admin/assets" element={<Assets />} />
            <Route path="/accounts" element={<Navigate to="/accounts/journals" replace />} />
            <Route path="/accounts/journals" element={<Journals />} />
            <Route path="/accounts/chart" element={<ChartOfAccounts />} />
            <Route path="/accounts/trial-balance" element={<TrialBalance />} />
            <Route path="/accounts/income-expenditure" element={<IncomeStatement />} />
            <Route path="/accounts/balance-sheet" element={<BalanceSheet />} />
            <Route path="/accounts/ledger" element={<AccountLedger />} />
            <Route path="/accounts/ledger/:id" element={<AccountLedger />} />
            <Route path="/accounts/months" element={<AccountsSetup />} />
            <Route path="/admin/reports" element={<Reports />} />
            <Route path="/admin/broadcast" element={<Broadcast />} />
            <Route path="/admin/utilities" element={<Utilities />} />
            <Route path="/admin/audit" element={<AuditLog />} />
            <Route path="/admin/reminders" element={<Reminders />} />
            <Route path="/admin/plans" element={<Plans />} />
            <Route path="/admin/settings" element={<Settings />} />
          </Route>
        </Route>
      </Route>
      <Route path="*" element={<HomeRedirect />} />
    </Routes>
    </Suspense>
  );
}

function HomeRedirect() {
  const { user } = useAuth();
  if (user === undefined) return <Loading />;
  return <Navigate to={user ? homeFor(user) : '/login'} replace />;
}
