import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, qs } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Icon } from '../components/icons.jsx';
import {
  Badge,
  Card,
  Drawer,
  Empty,
  ErrorNote,
  Field,
  Flash,
  Listing,
  Modal,
  PageHeader,
  Pager,
  Segmented,
  Skeleton,
  SubmitButton,
  Table,
  UrlSearch,
  fieldErrors,
  useFetch,
  useSubmit,
  useUrlState,
  useCreateIntent,
} from '../components/ui.jsx';
import { date, dateTime, fullName, koboToInput, naira, toKobo } from '../format.js';
import { unitName, useUnit } from '../unit.jsx';

const STATUS_TABS = ['ACTIVE', 'OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED', ''];
const TAB_LABEL = { ACTIVE: 'Active', OPEN: 'Open', IN_PROGRESS: 'In progress', RESOLVED: 'Resolved', CLOSED: 'Closed', '': 'All' };
const PRIORITY_LABEL = { URGENT: 'Urgent', HIGH: 'High', NORMAL: 'Normal', LOW: 'Low' };

export default function WorkOrders() {
  const { user } = useAuth();
  const staff = ['ADMIN', 'FACILITY_MANAGER'].includes(user.role);
  const [f, set] = useUrlState({ status: 'ACTIVE', priority: '', category: '', assigneeId: '', vendorId: '', q: '', sort: staff ? 'priority' : 'recent', page: 1, open: '' });
  const meta = useFetch('/api/work-orders/meta');
  const list = useFetch(`/api/work-orders${qs({ status: f.status, priority: f.priority, category: f.category, assigneeId: f.assigneeId, vendorId: f.vendorId, q: f.q, sort: f.sort, page: f.page, pageSize: 25 })}`);
  const [creating, setCreating] = useState(false);
  useCreateIntent(() => setCreating(true));
  const [vendors, setVendors] = useState(false);
  const [flash, setFlash] = useState('');
  const counts = list.data?.counts || {};
  const countFor = (s) => (s === 'ACTIVE' ? (counts.OPEN || 0) + (counts.IN_PROGRESS || 0) : s ? counts[s] || 0 : Object.values(counts).reduce((a, b) => a + b, 0));
  const filtered = f.priority || f.category || f.assigneeId || f.vendorId || f.q;

  return (
    <>
      <PageHeader
        title="Work orders"
        subtitle={staff ? 'Repairs and faults reported across the estate' : 'Report a fault and follow the repair'}
        actions={
          <>
            {staff && (
              <button className="btn btn-ghost" onClick={() => setVendors(true)}>
                Vendors
              </button>
            )}
            <button className="btn" onClick={() => setCreating(true)}>
              <Icon name="plus" size={17} /> New work order
            </button>
          </>
        }
      />
      <Card>
        <div className="toolbar">
          <Segmented label="Status" value={f.status} onChange={(status) => set({ status })} options={STATUS_TABS.map((s) => ({ value: s, label: TAB_LABEL[s], count: list.data ? countFor(s) : undefined }))} />
        </div>
        <div className="filters">
          <UrlSearch value={f.q} onChange={(q) => set({ q })} placeholder="Title, location, #number or requester" />
          <Field label="Priority">
            <select value={f.priority} onChange={(e) => set({ priority: e.target.value })}>
              <option value="">Any</option>
              {Object.entries(PRIORITY_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Category">
            <select value={f.category} onChange={(e) => set({ category: e.target.value })}>
              <option value="">Any</option>
              {meta.data?.categories.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </Field>
          {staff && (
            <Field label="Assigned to">
              <select value={f.assigneeId} onChange={(e) => set({ assigneeId: e.target.value })}>
                <option value="">Anyone</option>
                {meta.data?.staff.map((s) => (
                  <option key={s.id} value={s.id}>
                    {fullName(s)}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="Sort">
            <select value={f.sort} onChange={(e) => set({ sort: e.target.value })}>
              <option value="priority">Most urgent</option>
              <option value="recent">Newest</option>
              <option value="updated">Recently updated</option>
              <option value="oldest">Oldest</option>
            </select>
          </Field>
        </div>
        <Listing state={list} cols={staff ? 6 : 4}>
          {(d) => (
            <>
              <Table
                rows={d.rows}
                activeKey={Number(f.open) || undefined}
                onRowClick={(r) => set({ open: r.id, page: f.page })}
                empty={
                  <Empty title={filtered ? 'No work orders match' : 'Nothing here'} icon="wrench" action={filtered ? <button className="btn btn-ghost" onClick={() => set({ q: '', priority: '', category: '', assigneeId: '', vendorId: '' })}>Clear filters</button> : <button className="btn" onClick={() => setCreating(true)}>Report a fault</button>}>
                    {filtered ? 'Try a different search or filter.' : 'Faults you report appear here with every update from the facility team.'}
                  </Empty>
                }
                columns={[
                  { key: 'title', label: 'Work order', render: (r) => (<><strong>#{r.id} {r.title}</strong><div className="muted small">{r.category}{r.unit ? ` · ${unitName(r.unit)}` : ''}{r.location ? ` · ${r.location}` : ''}</div></>) },
                  ...(staff ? [{ key: 'who', label: 'Reported by', render: (r) => (<>{fullName(r.user)}<div className="muted small">{date(r.createdAt)}</div></>) }] : [{ key: 'when', label: 'Reported', render: (r) => date(r.createdAt) }]),
                  { key: 'priority', label: 'Priority', render: (r) => <Badge status={r.priority} label={PRIORITY_LABEL[r.priority]} /> },
                  ...(staff ? [{ key: 'assigned', label: 'Assigned', render: (r) => (r.assignee || r.vendor ? <>{r.assignee && fullName(r.assignee)}{r.vendor && <div className="muted small">{r.vendor.name}</div>}</> : <span className="muted">Unassigned</span>) }] : []),
                  { key: 'status', label: 'Status', render: (r) => (<><Badge status={r.status} />{r.scheduledFor && r.status !== 'CLOSED' && <div className="muted small">Visit {dateTime(r.scheduledFor)}</div>}</>) },
                ]}
              />
              <Pager page={f.page} pageSize={25} total={d.total} onPage={(page) => set({ page })} />
            </>
          )}
        </Listing>
      </Card>

      {creating && (
        <NewWorkOrder
          categories={meta.data?.categories || []}
          onClose={() => setCreating(false)}
          onDone={(row) => {
            setCreating(false);
            setFlash(`Work order #${row.id} raised. The facility team has been notified.`);
            list.reload();
            set({ open: row.id, status: f.status });
          }}
        />
      )}
      {f.open && <WorkOrderDrawer key={f.open} id={Number(f.open)} staff={staff} admin={user.role === 'ADMIN'} meta={meta.data} userId={user.id} onClose={() => set({ open: '', page: f.page })} onChanged={list.reload} />}
      {vendors && <VendorsModal onClose={() => (setVendors(false), meta.reload())} />}
      <Flash message={flash} onDone={() => setFlash('')} />
    </>
  );
}

function NewWorkOrder({ categories, onClose, onDone }) {
  const { units, unitId } = useUnit();
  const [v, setV] = useState({ category: '', title: '', description: '', priority: 'NORMAL', location: '', unitId: unitId || '' });
  const [photos, setPhotos] = useState([]);
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const { busy, error, run } = useSubmit(async () => {
    const row = await api.post('/api/work-orders', { ...v, unitId: v.unitId ? Number(v.unitId) : undefined, location: v.location || null });
    if (photos.length) {
      const form = new FormData();
      photos.forEach((p) => form.append('photos', p));
      await api.upload(`/api/work-orders/${row.id}/photos`, form).catch(() => {});
    }
    onDone(row);
  });
  const fe = fieldErrors(error);
  return (
    <Drawer
      title="New work order"
      subtitle="Describe the fault so the right person can come prepared"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <SubmitButton form="new-wo" busy={busy}>
            Submit
          </SubmitButton>
        </>
      }
    >
      <form id="new-wo" onSubmit={run} noValidate>
        {error && !Object.keys(fe).length && <ErrorNote error={error} />}
        <div className="form-row">
          <Field label="Category" error={fe.category}>
            <select value={v.category} onChange={set('category')} required aria-invalid={!!fe.category}>
              <option value="">Choose…</option>
              {categories.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </Field>
          <Field label="Priority" hint="Urgent: danger to people or property">
            <select value={v.priority} onChange={set('priority')}>
              {Object.entries(PRIORITY_LABEL).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Short title" error={fe.title}>
          <input value={v.title} onChange={set('title')} maxLength={120} placeholder="e.g. Street light out by Plot 14" aria-invalid={!!fe.title} />
        </Field>
        <Field label="What is wrong?" error={fe.description}>
          <textarea value={v.description} onChange={set('description')} maxLength={4000} aria-invalid={!!fe.description} />
        </Field>
        <div className="form-row">
          {units.length > 0 && (
            <Field label="Unit">
              <select value={v.unitId} onChange={set('unitId')}>
                <option value="">Common area</option>
                {units.map((u) => (
                  <option key={u.unit.id} value={u.unit.id}>
                    {unitName(u.unit)}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="Location" hint="Where exactly, if not inside the unit" error={fe.location}>
            <input value={v.location} onChange={set('location')} maxLength={120} />
          </Field>
        </div>
        <Field label="Photos" hint="Up to 3 JPEG, PNG or WebP photos, 5 MB each">
          <input type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={(e) => setPhotos([...e.target.files].slice(0, 3))} />
        </Field>
      </form>
    </Drawer>
  );
}

function WorkOrderDrawer({ id, staff, admin, meta, userId, onClose, onChanged }) {
  const { data: r, error, reload } = useFetch(`/api/work-orders/${id}`);
  const refresh = () => (reload(), onChanged());
  return (
    <Drawer title={r ? `#${r.id} ${r.title}` : `Work order #${id}`} subtitle={r && `${r.category} · reported ${dateTime(r.createdAt)} by ${fullName(r.user)}`} onClose={onClose} wide={staff}>
      {error && <ErrorNote error={error} onRetry={reload} />}
      {!r && !error && <Skeleton lines={6} />}
      {r && (
        <>
          <div className="actions" style={{ marginBottom: 14 }}>
            <Badge status={r.status} />
            <Badge status={r.priority} label={`${PRIORITY_LABEL[r.priority]} priority`} />
            {r.unit && <span className="chip">{unitName(r.unit)}</span>}
            {r.location && <span className="chip">{r.location}</span>}
          </div>
          <p style={{ whiteSpace: 'pre-wrap', marginTop: 0 }}>{r.description}</p>
          <dl className="kv">
            <dt>Assigned to</dt>
            <dd>{r.assignee ? fullName(r.assignee) : <span className="muted">Not yet</span>}</dd>
            <dt>Vendor</dt>
            <dd>{r.vendor ? `${r.vendor.name} (${r.vendor.trade})${r.vendor.phone ? ` · ${r.vendor.phone}` : ''}` : <span className="muted">None</span>}</dd>
            <dt>Visit</dt>
            <dd>{r.scheduledFor ? dateTime(r.scheduledFor) : <span className="muted">Not scheduled</span>}</dd>
            {staff && (
              <>
                <dt>Cost</dt>
                <dd className="num">
                  {r.costEstimate != null ? `Est. ${naira(r.costEstimate)}` : 'No estimate'}
                  {r.costActual != null && ` · Actual ${naira(r.costActual)}`}
                </dd>
              </>
            )}
          </dl>
          {admin && r.costActual > 0 && <RecordExpense r={r} onDone={refresh} />}
          <Photos r={r} canAdd={staff || r.userId === userId} onAdded={refresh} />
          {staff && meta && <StaffUpdate r={r} meta={meta} onSaved={refresh} />}
          <h3 className="section-title">Timeline</h3>
          <ol className="timeline">
            {r.events.map((e) => (
              <li key={e.id}>
                <div>
                  <strong>{eventText(e)}</strong>
                  {e.note && <div style={{ whiteSpace: 'pre-wrap' }}>{e.note}</div>}
                </div>
                <div className="when">
                  {e.actor ? fullName(e.actor) : 'System'} · {dateTime(e.createdAt)}
                </div>
              </li>
            ))}
          </ol>
          <Comment id={r.id} onSaved={refresh} />
          {r.userId === userId && r.status !== 'CLOSED' && <CloseOwn id={r.id} onDone={refresh} />}
        </>
      )}
    </Drawer>
  );
}

// The actual cost, once paid, becomes an expense in the accounts (once per work order).
function RecordExpense({ r, onDone }) {
  const { busy, error, run } = useSubmit(async () => {
    await api.post(`/api/admin/expenses/from-work-order/${r.id}`, {});
    onDone();
  });
  if (r.expense) return <p className="muted">Recorded as an expense of {naira(r.expense.amount)} on {date(r.expense.date)} (<Link to="/admin/expenses">Expenses</Link>).</p>;
  return (
    <div style={{ marginBottom: 14 }}>
      <ErrorNote error={error} />
      <button type="button" className="btn btn-ghost" disabled={busy} onClick={run}>Record {naira(r.costActual)} as an expense</button>
      <span className="muted"> Charged to Repairs &amp; Maintenance, paid from the main bank account, dated today. Change it in Expenses if needed.</span>
    </div>
  );
}

function eventText(e) {
  switch (e.kind) {
    case 'created':
      return 'Reported';
    case 'status':
      return `Status: ${(e.fromStatus || '').replace('_', ' ').toLowerCase()} → ${(e.toStatus || '').replace('_', ' ').toLowerCase()}`;
    case 'assigned':
      return 'Assignment changed';
    case 'priority':
      return 'Priority changed';
    case 'scheduled':
      return 'Visit scheduled';
    case 'cost':
      return 'Cost updated';
    case 'photo':
      return 'Photos added';
    default:
      return 'Comment';
  }
}

function Photos({ r, canAdd, onAdded }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const add = async (files) => {
    if (!files.length) return;
    setBusy(true);
    setErr(null);
    const form = new FormData();
    [...files].slice(0, 3).forEach((f) => form.append('photos', f));
    try {
      await api.upload(`/api/work-orders/${r.id}/photos`, form);
      onAdded();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  if (!r.photos.length && !canAdd) return null;
  return (
    <>
      <h3 className="section-title">Photos</h3>
      <ErrorNote error={err} />
      <div className="thumbs" style={{ marginBottom: 10 }}>
        {r.photos.map((p) => (
          <a key={p.id} href={`/api/work-orders/${r.id}/photos/${p.id}`} target="_blank" rel="noreferrer">
            <img src={`/api/work-orders/${r.id}/photos/${p.id}`} alt={p.originalName} loading="lazy" />
          </a>
        ))}
        {!r.photos.length && <span className="muted small">No photos yet.</span>}
      </div>
      {canAdd && r.photos.length < 6 && (
        <label className="btn btn-ghost btn-small" style={{ marginBottom: 6 }}>
          {busy ? 'Uploading…' : 'Add photos'}
          <input type="file" accept="image/jpeg,image/png,image/webp" multiple hidden disabled={busy} onChange={(e) => add(e.target.files)} />
        </label>
      )}
    </>
  );
}

const localInput = (d) => (d ? new Date(new Date(d).getTime() - new Date(d).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '');

function StaffUpdate({ r, meta, onSaved }) {
  const initial = {
    status: r.status,
    priority: r.priority,
    assigneeId: r.assigneeId ?? '',
    vendorId: r.vendorId ?? '',
    scheduledFor: localInput(r.scheduledFor),
    costEstimate: r.costEstimate != null ? koboToInput(r.costEstimate) : '',
    costActual: r.costActual != null ? koboToInput(r.costActual) : '',
    note: '',
  };
  const [v, setV] = useState(initial);
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const { busy, error, run } = useSubmit(async () => {
    const body = {};
    if (v.status !== r.status) body.status = v.status;
    if (v.priority !== r.priority) body.priority = v.priority;
    if (String(v.assigneeId) !== String(r.assigneeId ?? '')) body.assigneeId = v.assigneeId ? Number(v.assigneeId) : null;
    if (String(v.vendorId) !== String(r.vendorId ?? '')) body.vendorId = v.vendorId ? Number(v.vendorId) : null;
    if (v.scheduledFor !== initial.scheduledFor) body.scheduledFor = v.scheduledFor ? new Date(v.scheduledFor).toISOString() : null;
    if (v.costEstimate !== initial.costEstimate) body.costEstimate = v.costEstimate === '' ? null : toKobo(v.costEstimate);
    if (v.costActual !== initial.costActual) body.costActual = v.costActual === '' ? null : toKobo(v.costActual);
    if (v.note.trim()) body.note = v.note.trim();
    if (!Object.keys(body).length) throw new Error('Nothing has changed.');
    if ((v.costEstimate !== '' && body.costEstimate === null) || (v.costActual !== '' && body.costActual === null)) throw new Error('Enter costs as naira amounts, e.g. 25000.');
    await api.patch(`/api/work-orders/${r.id}`, body);
    setV((x) => ({ ...x, note: '' }));
    onSaved();
  });
  return (
    <form onSubmit={run} className="card" style={{ background: 'var(--surface-2)', marginTop: 16 }}>
      <h3>Update</h3>
      <ErrorNote error={error} />
      <div className="form-row">
        <Field label="Status">
          <select value={v.status} onChange={set('status')}>
            {meta.statuses.map((s) => (
              <option key={s} value={s}>
                {TAB_LABEL[s]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Priority">
          <select value={v.priority} onChange={set('priority')}>
            {Object.entries(PRIORITY_LABEL).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="form-row">
        <Field label="Assigned to">
          <select value={v.assigneeId} onChange={set('assigneeId')}>
            <option value="">Nobody</option>
            {meta.staff.map((s) => (
              <option key={s.id} value={s.id}>
                {fullName(s)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Vendor">
          <select value={v.vendorId} onChange={set('vendorId')}>
            <option value="">None</option>
            {meta.vendors.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.trade})
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="form-row">
        <Field label="Visit">
          <input type="datetime-local" value={v.scheduledFor} onChange={set('scheduledFor')} />
        </Field>
        <Field label="Estimate (₦)">
          <input inputMode="decimal" value={v.costEstimate} onChange={set('costEstimate')} />
        </Field>
        <Field label="Actual cost (₦)">
          <input inputMode="decimal" value={v.costActual} onChange={set('costActual')} />
        </Field>
      </div>
      <Field label="Note for the timeline" hint="The requester sees it">
        <input value={v.note} onChange={set('note')} maxLength={2000} />
      </Field>
      <SubmitButton busy={busy}>Save update</SubmitButton>
    </form>
  );
}

function Comment({ id, onSaved }) {
  const [note, setNote] = useState('');
  const { busy, error, run } = useSubmit(async () => {
    if (!note.trim()) return;
    await api.post(`/api/work-orders/${id}/comments`, { note: note.trim() });
    setNote('');
    onSaved();
  });
  return (
    <form onSubmit={run} style={{ marginTop: 8 }}>
      <ErrorNote error={error} />
      <Field label="Add a comment">
        <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} style={{ minHeight: 70 }} />
      </Field>
      <SubmitButton busy={busy} className="btn-ghost" disabled={!note.trim()}>
        Post comment
      </SubmitButton>
    </form>
  );
}

function CloseOwn({ id, onDone }) {
  const { busy, error, run } = useSubmit(async () => {
    if (!confirm('Close this work order? Do this once it is fixed or no longer needed.')) return;
    await api.post(`/api/work-orders/${id}/close`, {});
    onDone();
  });
  return (
    <div style={{ marginTop: 16, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
      <ErrorNote error={error} />
      <button className="btn btn-ghost" onClick={run} disabled={busy}>
        Close this work order
      </button>
    </div>
  );
}

function VendorsModal({ onClose }) {
  const { data, error, reload } = useFetch('/api/work-orders/vendors?status=all');
  const blank = { name: '', trade: '', phone: '', email: '', notes: '' };
  const [v, setV] = useState(blank);
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const { busy, error: err, run } = useSubmit(async () => {
    await api.post('/api/work-orders/vendors', { ...v, phone: v.phone || null, email: v.email || null, notes: v.notes || null });
    setV(blank);
    reload();
  });
  const toggle = async (x) => {
    await api.patch(`/api/work-orders/vendors/${x.id}`, { isActive: !x.isActive });
    reload();
  };
  return (
    <Modal title="Vendors and technicians" onClose={onClose} wide>
      <ErrorNote error={error} onRetry={reload} />
      {data && (
        <Table
          rows={data.rows}
          empty="No vendors yet."
          columns={[
            { key: 'name', label: 'Name', render: (x) => (<><strong>{x.name}</strong><div className="muted small">{x.trade}</div></>) },
            { key: 'contact', label: 'Contact', render: (x) => [x.phone, x.email].filter(Boolean).join(' · ') || <span className="muted">—</span> },
            { key: 'state', label: 'Status', render: (x) => <Badge status={x.isActive ? 'ACTIVE' : 'INACTIVE'} /> },
            { key: 'act', label: '', align: 'right', render: (x) => <button className="btn btn-ghost btn-small" onClick={() => toggle(x)}>{x.isActive ? 'Deactivate' : 'Reactivate'}</button> },
          ]}
        />
      )}
      <form onSubmit={run} style={{ marginTop: 16 }}>
        <h3>Add a vendor</h3>
        <ErrorNote error={err} />
        <div className="form-row">
          <Field label="Name"><input value={v.name} onChange={set('name')} required /></Field>
          <Field label="Trade"><input value={v.trade} onChange={set('trade')} required placeholder="Plumber, electrician…" /></Field>
        </div>
        <div className="form-row">
          <Field label="Phone"><input value={v.phone} onChange={set('phone')} /></Field>
          <Field label="Email"><input type="email" value={v.email} onChange={set('email')} /></Field>
        </div>
        <SubmitButton busy={busy}>Add vendor</SubmitButton>
      </form>
    </Modal>
  );
}
