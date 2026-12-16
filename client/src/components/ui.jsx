import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { api, qs } from '../api.js';
import { naira, humanize, plot } from '../format.js';
import { Icon } from './icons.jsx';

/** Load `url` and keep { data, error, loading, reload }. A null url loads nothing. */
export function useFetch(url) {
  const [state, setState] = useState({ data: null, error: null, loading: !!url });
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!url) return;
    const n = ++seq.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = await api.get(url);
      if (n === seq.current) setState({ data, error: null, loading: false });
    } catch (error) {
      if (n === seq.current) setState((s) => ({ ...s, error, loading: false }));
    }
  }, [url]);
  useEffect(() => {
    load();
  }, [load]);
  return { ...state, reload: load };
}

/** `value`, but only once it has stopped changing for `ms` (for search boxes). */
export function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** A search box for a filters row. */
export function SearchField({ value, onChange, placeholder, label = 'Search' }) {
  return (
    <Field label={label} className="grow">
      <input type="search" placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

export function PageHeader({ title, subtitle, actions }) {
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      {actions && <div className="actions no-print">{actions}</div>}
    </div>
  );
}

export function Card({ title, actions, children, className = '' }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <div className="card-head">
          {title && <h2>{title}</h2>}
          {actions && <div className="actions no-print">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, tone, hint }) {
  return (
    <div className={`stat ${tone ? `stat-${tone}` : ''}`}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {hint && <div className="stat-hint">{hint}</div>}
    </div>
  );
}

export const Money = ({ v, className = '' }) => <span className={`num ${className}`}>{naira(v)}</span>;

const BADGE = {
  PAID: 'good', COMPLETED: 'good', RESOLVED: 'good', CHECKED_OUT: 'muted', SUCCESS: 'good', ACTIVE: 'good',
  PARTIAL: 'warn', IN_PROGRESS: 'warn', CHECKED_IN: 'info', NOT_YET_VALID: 'info', PENDING: 'warn',
  UNPAID: 'bad', OPEN: 'bad', OVERDUE: 'bad', FAILED: 'bad', EXPIRED: 'muted',
  VOID: 'muted', REVERSED: 'muted', CLOSED: 'muted', CANCELLED: 'muted', INACTIVE: 'muted',
  APPROVED: 'good', REJECTED: 'bad', REVOKED: 'bad', ON_SITE: 'info', INVESTIGATING: 'warn',
  LOW: 'muted', NORMAL: 'info', MEDIUM: 'warn', HIGH: 'bad', URGENT: 'bad', CRITICAL: 'bad',
  HELD: 'warn', REFUNDED: 'good', FORFEITED: 'bad', OWNER: 'info', TENANT: 'muted',
};
export const Badge = ({ status, label }) => <span className={`badge badge-${BADGE[status] || 'muted'}`}>{label || humanize(status)}</span>;

/** An error the user can act on: the server's message, plus Try again when a reload is possible. */
export function ErrorNote({ error, onRetry }) {
  if (!error) return null;
  const offline = error.status === 0;
  return (
    <div className="alert alert-bad" role="alert">
      <Icon name="alert" />
      <div className="alert-text">
        {error.message || String(error)}
        {error.status === 403 && <div className="alert-sub">Your role does not include this. Ask the estate office if you need access.</div>}
      </div>
      {onRetry && (
        <button type="button" className="btn btn-ghost btn-small" onClick={onRetry}>
          <Icon name="refresh" size={15} /> {offline ? 'Retry' : 'Try again'}
        </button>
      )}
    </div>
  );
}

/** Placeholder lines while data loads (keeps the layout from jumping). */
export function Skeleton({ lines = 3, height = 14 }) {
  return (
    <div className="skeleton-stack" aria-busy="true" aria-label="Loading">
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className="skeleton" style={{ height, width: `${92 - ((i * 17) % 35)}%` }} />
      ))}
    </div>
  );
}

export function TableSkeleton({ rows = 6, cols = 4 }) {
  return (
    <div className="table-skeleton" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className="table-skeleton-row" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}>
          {Array.from({ length: cols }, (_, c) => (
            <div key={c} className="skeleton" style={{ width: `${70 + ((r + c) * 13) % 30}%` }} />
          ))}
        </div>
      ))}
    </div>
  );
}

export function Loading({ what = 'Loading' }) {
  return (
    <div className="loading" role="status">
      <span className="spinner" aria-hidden="true" /> {what}…
    </div>
  );
}

export function Empty({ children, icon = 'inbox', title, action }) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Icon name={icon} size={22} />
      </div>
      {title && <div className="empty-title">{title}</div>}
      {children && <div className="empty-text">{children}</div>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

/**
 * List state kept in the address bar (?q=…&status=…&page=2), so filters
 * survive a reload and can be shared. Numbers in `defaults` come back as numbers.
 * set({ q }) resets to page 1 unless the patch sets a page itself.
 */
export function useUrlState(defaults) {
  const [params, setParams] = useSearchParams();
  const keyRef = useRef(JSON.stringify(defaults));
  const state = useMemo(() => {
    const d = JSON.parse(keyRef.current);
    const out = { ...d };
    for (const k of Object.keys(d)) {
      const v = params.get(k);
      if (v == null) continue;
      out[k] = typeof d[k] === 'number' ? Number(v) || d[k] : v;
    }
    return out;
  }, [params]);
  const set = useCallback(
    (patch) => {
      setParams(
        (prev) => {
          const d = JSON.parse(keyRef.current);
          const next = new URLSearchParams(prev);
          const all = { ...patch };
          if (!('page' in patch) && 'page' in d) all.page = d.page;
          for (const [k, v] of Object.entries(all)) {
            if (v === '' || v == null || v === d[k]) next.delete(k);
            else next.set(k, String(v));
          }
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );
  return [state, set];
}

/** Sort rows on the client by `sort` ("key" or "-key"), using accessors[key] or row[key]. */
export function sortRows(rows, sort, accessors = {}) {
  if (!sort || !rows) return rows;
  const desc = sort.startsWith('-');
  const key = desc ? sort.slice(1) : sort;
  const get = accessors[key] || ((r) => r[key]);
  return [...rows].sort((a, b) => {
    const x = get(a);
    const y = get(b);
    const c = x == null ? 1 : y == null ? -1 : typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'en', { numeric: true });
    return desc ? -c : c;
  });
}

/** Segmented control for a few mutually exclusive filters. */
export function Segmented({ options, value, onChange, label }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} className={value === o.value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {o.label}
          {o.count != null && <span className="seg-count num">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

/**
 * Slide-over panel for inspecting or editing one record without leaving the list.
 * On phones it becomes a full-height sheet. Esc or the backdrop closes it.
 */
export function Drawer({ title, subtitle, onClose, children, footer, wide }) {
  const ref = useRef(null);
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    document.body.classList.add('modal-open');
    const prev = document.activeElement;
    ref.current?.focus();
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.classList.remove('modal-open');
      prev?.focus?.();
    };
  }, [onClose]);
  return (
    <div className="drawer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className={`drawer ${wide ? 'drawer-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref}>
        <header className="drawer-head">
          <div className="drawer-title">
            <h2>{title}</h2>
            {subtitle && <div className="muted small">{subtitle}</div>}
          </div>
          <button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </header>
        <div className="drawer-body">{children}</div>
        {footer && <footer className="drawer-foot">{footer}</footer>}
      </aside>
    </div>
  );
}

/** Submit button that shows progress and can never be double-clicked. */
export function SubmitButton({ busy, children, className = '', ...rest }) {
  return (
    <button type="submit" className={`btn ${className}`} disabled={busy || rest.disabled} aria-busy={busy || undefined} {...rest}>
      {busy && <span className="spinner spinner-on-brand" aria-hidden="true" />}
      {children}
    </button>
  );
}

/** Field-level messages from a 400 answer ({ details: { fields } }). */
export const fieldErrors = (error) => error?.details?.fields || {};

/**
 * Table. columns: [{ key, label, render?, className?, align?, sortKey? }].
 * With `sort` ("key" / "-key") and `onSort`, headers with a sortKey sort.
 */
export function Table({ columns, rows, rowKey = 'id', onRowClick, empty = 'Nothing to show yet.', footer, sort, onSort, activeKey }) {
  if (!rows?.length) return typeof empty === 'string' ? <Empty>{empty}</Empty> : empty;
  const header = (c) => {
    if (!c.sortKey || !onSort) return c.label;
    const on = sort === c.sortKey || sort === `-${c.sortKey}`;
    const desc = sort === `-${c.sortKey}`;
    return (
      <button type="button" className={`th-sort ${on ? 'on' : ''}`} onClick={() => onSort(on && !desc ? `-${c.sortKey}` : c.sortKey)} aria-label={`Sort by ${c.label}`}>
        {c.label}
        <Icon name={on && desc ? 'sortDesc' : 'sortAsc'} size={13} />
      </button>
    );
  };
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={c.align === 'right' ? 'right' : ''} aria-sort={sort === c.sortKey ? 'ascending' : sort === `-${c.sortKey}` ? 'descending' : undefined}>
                {header(c)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr
              key={r[rowKey] ?? i}
              onClick={onRowClick ? () => onRowClick(r) : undefined}
              onKeyDown={onRowClick ? (e) => e.key === 'Enter' && onRowClick(r) : undefined}
              tabIndex={onRowClick ? 0 : undefined}
              className={`${onRowClick ? 'clickable' : ''} ${activeKey != null && r[rowKey] === activeKey ? 'row-active' : ''}`}
            >
              {columns.map((c) => (
                <td key={c.key} data-label={c.label} className={`${c.align === 'right' ? 'right' : ''} ${c.className || ''}`}>
                  {c.render ? c.render(r) : r[c.key]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {footer && <tfoot>{footer}</tfoot>}
      </table>
    </div>
  );
}

export function Pager({ page, pageSize, total, onPage }) {
  const pages = Math.max(1, Math.ceil((total || 0) / pageSize));
  if (pages <= 1) return null;
  return (
    <div className="pager no-print">
      <button className="btn btn-ghost" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        <Icon name="chevronLeft" size={16} /> Previous
      </button>
      <span className="muted">
        Page <span className="num">{page}</span> of <span className="num">{pages}</span> · <span className="num">{total}</span> records
      </span>
      <button className="btn btn-ghost" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Next <Icon name="chevronRight" size={16} />
      </button>
    </div>
  );
}

export function Modal({ title, onClose, children, wide }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    document.body.classList.add('modal-open');
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.classList.remove('modal-open');
    };
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function Field({ label, hint, children, error, className = '' }) {
  return (
    <label className={`field ${className}`}>
      <span className="field-label">{label}</span>
      {children}
      {hint && !error && <span className="field-hint">{hint}</span>}
      {error && <span className="field-error">{error}</span>}
    </label>
  );
}

/**
 * Form helper: runs `submit`, shows the server's error, disables the button
 * while busy (so a double click never records twice).
 */
export function useSubmit(submit) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const run = async (e) => {
    e?.preventDefault?.();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await submit(e);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, setError };
}

export function Tabs({ tabs, active, onChange }) {
  return (
    <div className="tabs no-print" role="tablist">
      {tabs.map((t) => (
        <button key={t.key} role="tab" aria-selected={active === t.key} className={`tab ${active === t.key ? 'active' : ''}`} onClick={() => onChange(t.key)}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** Search-as-you-type picker for residents (name, ID, plot, phone). `source="gate"` uses the gate's host search, which security may call. */
export function MemberPicker({ value, onChange, placeholder = 'Search name, LWE-ID, plot or phone…', autoFocus, source }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState([]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (value) return;
    const t = setTimeout(async () => {
      try {
        setRows((await api.get(`${source === 'gate' ? '/api/visitors/hosts' : '/api/residents/lookup'}${qs({ q })}`)).rows);
      } catch {
        setRows([]);
      }
    }, 200);
    return () => clearTimeout(t);
  }, [q, value]);
  if (value) {
    return (
      <div className="picked">
        <div>
          <strong>
            {value.firstName} {value.lastName}
          </strong>{' '}
          <span className="muted">
            {value.membershipId}
            {value.plotNumber ? ` · ${plot(value.plotNumber)}` : ''}
          </span>
          {!value.isActive && <Badge status="INACTIVE" label="Inactive" />}
        </div>
        <button type="button" className="btn btn-ghost" onClick={() => onChange(null)}>
          Change
        </button>
      </div>
    );
  }
  return (
    <div className="picker">
      <input value={q} autoFocus={autoFocus} onChange={(e) => setQ(e.target.value)} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} placeholder={placeholder} />
      {open && rows.length > 0 && (
        <ul className="picker-list">
          {rows.map((r) => (
            <li key={r.id}>
              <button type="button" onMouseDown={() => onChange(r)}>
                <span>
                  <strong>
                    {r.firstName} {r.lastName}
                  </strong>{' '}
                  <span className="muted">
                    {r.membershipId}
                    {r.plotNumber ? ` · ${plot(r.plotNumber)}` : ''}
                  </span>
                </span>
                <span className={r.outstanding > 0 ? 'text-bad num' : 'muted num'}>{r.outstanding > 0 ? `owes ${naira(r.outstanding)}` : 'nothing owed'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Download a CSV report through the authenticated session. */
export async function downloadCsv(url, fallbackName) {
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) throw new Error('Download failed');
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || fallbackName;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function Flash({ message, onDone }) {
  useEffect(() => {
    if (!message) return;
    const t = setTimeout(onDone, 5000);
    return () => clearTimeout(t);
  }, [message, onDone]);
  if (!message) return null;
  return (
    <div className="flash" role="status">
      {message}
    </div>
  );
}

/** Search box whose text reaches the URL (and so the request) once typing pauses. */
export function UrlSearch({ value, onChange, placeholder, label = 'Search' }) {
  const [text, setText] = useState(value || '');
  const typed = useDebounced(text, 300);
  const last = useRef(value || '');
  useEffect(() => {
    if (typed !== last.current) {
      last.current = typed;
      onChange(typed);
    }
  }, [typed, onChange]);
  useEffect(() => {
    if ((value || '') !== last.current) {
      last.current = value || '';
      setText(value || '');
    }
  }, [value]);
  return (
    <Field label={label} className="grow">
      <input type="search" placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)} />
    </Field>
  );
}

/**
 * The loading / error / content switch every list uses: a skeleton on the first load,
 * the server's message with Try again on failure, the content otherwise (kept on screen while refreshing).
 */
export function Listing({ state, cols = 4, rows = 6, children }) {
  const { data, error, loading, reload } = state;
  if (error && !data) return <ErrorNote error={error} onRetry={reload} />;
  if (!data) return loading ? <TableSkeleton cols={cols} rows={rows} /> : null;
  return (
    <>
      {error && <ErrorNote error={error} onRetry={reload} />}
      <div aria-busy={loading || undefined} style={loading ? { opacity: 0.6, transition: 'opacity .2s' } : undefined}>
        {children(data)}
      </div>
    </>
  );
}

// The header's Create menu links to a page with `state: { create: true }`; the page
// passes the function that opens its "new" form. The flag is cleared at once so a
// refresh or Back doesn't open the form again.
export function useCreateIntent(open) {
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    if (!location.state?.create) return;
    open();
    navigate(location.pathname + location.search, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);
}

// Estate time decides the greeting, whatever the viewer's device clock zone.
function lagosNow() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', hour: 'numeric', hourCycle: 'h23' }).formatToParts(new Date()).map((p) => [p.type, p.value]));
  return { hour: Number(parts.hour) };
}
export function greetingFor(hour) {
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
}

/** The dashboard's greeting banner: date, greeting, a context line and actions. */
export function GreetingBanner({ name, context, badge, actions }) {
  const { hour } = lagosNow();
  const today = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Lagos', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }).format(new Date());
  return (
    <section className="greeting" aria-label="Welcome">
      <div className="greeting-date">{today}</div>
      <h1 className="greeting-title">
        {greetingFor(hour)}
        {name ? `, ${name}` : ''}
      </h1>
      <div className="greeting-meta">
        {context.map((c, i) => (
          <span key={i}>{c}</span>
        ))}
        {badge && <span className="greeting-badge">{badge}</span>}
      </div>
      {actions && <div className="greeting-actions">{actions}</div>}
    </section>
  );
}

/**
 * Sends a receipt or debit note to the member's email on file (the server picks the
 * address). `url` is the document's POST …/email endpoint; `email` is shown to confirm.
 */
export function EmailDocButton({ url, body = {}, email, forMember, label = 'document' }) {
  const [state, setState] = useState({ busy: false, sent: null, error: null });
  const send = async () => {
    if (forMember && !confirm(`Email this ${label} to ${email}?`)) return;
    setState({ busy: true, sent: null, error: null });
    try {
      const r = await api.post(url, body);
      setState({ busy: false, sent: r.to, error: null });
    } catch (error) {
      setState({ busy: false, sent: null, error });
    }
  };
  return (
    <>
      <button className="btn btn-ghost" onClick={send} disabled={state.busy || !email} title={email ? `Sends to ${email}` : 'No email address on file'}>
        <Icon name="mail" size={17} /> {state.busy ? 'Sending…' : forMember ? 'Email to member' : 'Email me a copy'}
      </button>
      <Flash message={state.sent && `Sent to ${state.sent}.`} onDone={() => setState((s) => ({ ...s, sent: null }))} />
      {state.error && (
        <div className="email-doc-error">
          <ErrorNote error={state.error} />
        </div>
      )}
    </>
  );
}
