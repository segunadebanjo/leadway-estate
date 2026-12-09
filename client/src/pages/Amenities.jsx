import { useMemo, useState } from 'react';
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
  SubmitButton,
  Table,
  Tabs,
  UrlSearch,
  fieldErrors,
  useFetch,
  useSubmit,
  useUrlState,
} from '../components/ui.jsx';
import { addDaysIso, fullName, koboToInput, naira, todayIso, toKobo } from '../format.js';
import { unitName, useUnit } from '../unit.jsx';

const TZ = 'Africa/Lagos';
const timeOf = (d) => new Date(d).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
const dayOf = (d) => new Date(d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: TZ });
const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const fromMin = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export default function Amenities() {
  const { user } = useAuth();
  const staff = ['ADMIN', 'FACILITY_MANAGER'].includes(user.role);
  const member = ['RESIDENT', 'LANDLORD'].includes(user.role);
  const [f, set] = useUrlState({ tab: member ? 'book' : 'bookings', status: 'UPCOMING', amenityId: '', q: '', page: 1 });
  const amenities = useFetch('/api/amenities');
  const [flash, setFlash] = useState('');
  const tabs = [
    ...(member ? [{ key: 'book', label: 'Book' }, { key: 'mine', label: 'My bookings' }] : []),
    ...(staff ? [{ key: 'bookings', label: 'All bookings' }, { key: 'manage', label: 'Amenities' }] : []),
  ];
  return (
    <>
      <PageHeader title="Amenities" subtitle={member ? 'Book the hall, courts and other shared spaces' : 'Bookings and shared spaces'} />
      <Tabs tabs={tabs} active={f.tab} onChange={(tab) => set({ tab, page: 1, status: 'UPCOMING', q: '', amenityId: '' })} />
      {f.tab === 'book' && member && <BookPanel amenities={amenities} onBooked={(b) => (setFlash(b.status === 'PENDING' ? 'Request sent. You will be notified once it is approved.' : 'Booked. Any fee has been added to your account.'), set({ tab: 'mine' }))} />}
      {(f.tab === 'mine' || f.tab === 'bookings') && <Bookings scope={f.tab === 'mine' ? 'mine' : 'all'} f={f} set={set} amenities={amenities.data?.rows || []} staff={staff} onFlash={setFlash} />}
      {f.tab === 'manage' && staff && <ManageAmenities state={amenities} />}
      <Flash message={flash} onDone={() => setFlash('')} />
    </>
  );
}

function BookPanel({ amenities, onBooked }) {
  const [pick, setPick] = useState(null);
  return (
    <Listing state={amenities} cols={3} rows={3}>
      {(d) =>
        !d.rows.length ? (
          <Empty icon="calendar" title="Nothing to book yet">
            The estate office has not listed any amenities.
          </Empty>
        ) : (
          <>
            <div className="grid grid-3">
              {d.rows.map((a) => (
                <div key={a.id} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <h2>{a.name}</h2>
                  {a.location && <div className="muted small">{a.location}</div>}
                  {a.description && <p style={{ margin: 0 }}>{a.description}</p>}
                  <div className="actions">
                    <span className="chip">
                      <Icon name="clock" size={13} /> {a.openTime}–{a.closeTime}
                    </span>
                    <span className="chip">Up to {a.maxHours}h</span>
                    {a.capacity && <span className="chip">{a.capacity} people</span>}
                  </div>
                  <div className="small">
                    {a.fee ? <>Fee <span className="num">{naira(a.fee)}</span></> : 'No fee'}
                    {a.deposit > 0 && <> · Deposit <span className="num">{naira(a.deposit)}</span></>}
                    {a.requiresApproval && ' · Needs approval'}
                  </div>
                  <div style={{ marginTop: 'auto' }}>
                    <button className="btn" onClick={() => setPick(a)}>
                      Check availability
                    </button>
                  </div>
                </div>
              ))}
            </div>
            {pick && <BookingDrawer amenity={pick} onClose={() => setPick(null)} onBooked={(b) => (setPick(null), onBooked(b))} />}
          </>
        )
      }
    </Listing>
  );
}

function BookingDrawer({ amenity: a, onClose, onBooked }) {
  const { units, unitId } = useUnit();
  const [date, setDate] = useState(todayIso());
  const avail = useFetch(`/api/amenities/${a.id}/availability${qs({ date })}`);
  const slots = useMemo(() => {
    const out = [];
    for (let m = toMin(a.openTime); m < toMin(a.closeTime); m += 30) out.push(m);
    return out;
  }, [a]);
  const taken = (m) => avail.data?.booked.find((b) => toMin(timeOf(b.startsAt)) <= m && m < (timeOf(b.endsAt) === '00:00' ? 1440 : toMin(timeOf(b.endsAt))));
  const [v, setV] = useState({ start: '', end: '', guests: '', purpose: '', unitId: unitId || '' });
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const ends = v.start ? slots.map((m) => m + 30).filter((m) => m > toMin(v.start) && m - toMin(v.start) <= a.maxHours * 60 && m <= toMin(a.closeTime)) : [];
  const { busy, error, run } = useSubmit(async () => {
    const b = await api.post('/api/amenities/bookings', { amenityId: a.id, date, start: v.start, end: v.end, guests: v.guests ? Number(v.guests) : undefined, purpose: v.purpose || null, unitId: v.unitId ? Number(v.unitId) : undefined });
    onBooked(b);
  });
  const fe = fieldErrors(error);
  return (
    <Drawer
      title={`Book ${a.name}`}
      subtitle={`Open ${a.openTime}–${a.closeTime} · up to ${a.maxHours} hours · book up to ${a.maxAdvanceDays} days ahead`}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <SubmitButton form="book" busy={busy} disabled={!v.start || !v.end}>
            {a.requiresApproval ? 'Request booking' : 'Book'}
          </SubmitButton>
        </>
      }
    >
      <form id="book" onSubmit={run}>
        <ErrorNote error={error} />
        <Field label="Date">
          <input type="date" value={date} min={todayIso()} max={addDaysIso(todayIso(), a.maxAdvanceDays)} onChange={(e) => (setDate(e.target.value), setV({ ...v, start: '', end: '' }))} />
        </Field>
        <div className="field">
          <span className="field-label">Availability</span>
          {avail.error && <ErrorNote error={avail.error} onRetry={avail.reload} />}
          <div className="slot-grid" aria-live="polite">
            {slots.map((m) => {
              const t = taken(m);
              return (
                <div key={m} className={`slot ${t ? (t.mine ? 'mine' : 'taken') : ''}`} title={t ? (t.mine ? 'Your booking' : 'Booked') : 'Free'}>
                  {fromMin(m)}
                </div>
              );
            })}
          </div>
          <span className="field-hint">Struck-through times are booked. Times are estate time (WAT).</span>
        </div>
        <div className="form-row">
          <Field label="From" error={fe.start}>
            <select value={v.start} onChange={(e) => setV({ ...v, start: e.target.value, end: '' })}>
              <option value="">Choose…</option>
              {slots.filter((m) => !taken(m)).map((m) => (
                <option key={m}>{fromMin(m)}</option>
              ))}
            </select>
          </Field>
          <Field label="Until" error={fe.end}>
            <select value={v.end} onChange={set('end')} disabled={!v.start}>
              <option value="">Choose…</option>
              {ends.map((m) => (
                <option key={m} value={fromMin(m)}>{fromMin(m)}</option>
              ))}
            </select>
          </Field>
        </div>
        <div className="form-row">
          <Field label="Guests" error={fe.guests}>
            <input type="number" min="1" value={v.guests} onChange={set('guests')} />
          </Field>
          {units.length > 1 && (
            <Field label="For unit">
              <select value={v.unitId} onChange={set('unitId')}>
                {units.map((u) => (
                  <option key={u.unit.id} value={u.unit.id}>{unitName(u.unit)}</option>
                ))}
              </select>
            </Field>
          )}
        </div>
        <Field label="Purpose" error={fe.purpose}>
          <input value={v.purpose} onChange={set('purpose')} maxLength={300} placeholder="Birthday, meeting, practice…" />
        </Field>
        {a.rules && (
          <div className="alert alert-info">
            <Icon name="file" />
            <div className="alert-text" style={{ whiteSpace: 'pre-wrap' }}>{a.rules}</div>
          </div>
        )}
        {(a.fee > 0 || a.deposit > 0) && (
          <p className="muted small">
            {a.fee > 0 && <>The fee of <span className="num">{naira(a.fee)}</span> is billed to your account {a.requiresApproval ? 'once approved' : 'now'}. </>}
            {a.deposit > 0 && <>A refundable deposit of <span className="num">{naira(a.deposit)}</span> is payable to the estate office.</>}
          </p>
        )}
      </form>
    </Drawer>
  );
}

function Bookings({ scope, f, set, amenities, staff, onFlash }) {
  const list = useFetch(`/api/amenities/bookings/list${qs({ scope, status: f.status, amenityId: f.amenityId, q: scope === 'all' ? f.q : '', page: f.page, pageSize: 25 })}`);
  const [acting, setActing] = useState(null);
  return (
    <Card>
      <div className="toolbar">
        <Segmented
          label="Status"
          value={f.status}
          onChange={(status) => set({ status })}
          options={[
            { value: 'UPCOMING', label: 'Upcoming' },
            { value: 'PENDING', label: 'Awaiting approval' },
            { value: 'APPROVED', label: 'Approved' },
            { value: 'REJECTED', label: 'Declined' },
            { value: 'CANCELLED', label: 'Cancelled' },
            { value: '', label: 'All' },
          ]}
        />
      </div>
      <div className="filters">
        {scope === 'all' && <UrlSearch value={f.q} onChange={(q) => set({ q })} placeholder="Member name or LWE-ID" />}
        <Field label="Amenity">
          <select value={f.amenityId} onChange={(e) => set({ amenityId: e.target.value })}>
            <option value="">All</option>
            {amenities.map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>
        </Field>
      </div>
      <Listing state={list} cols={5}>
        {(d) => (
          <>
            <Table
              rows={d.rows}
              empty={<Empty icon="calendar" title="No bookings">{scope === 'mine' ? 'Bookings you make appear here.' : 'Nothing matches these filters.'}</Empty>}
              columns={[
                { key: 'when', label: 'When', render: (b) => (<><strong>{b.amenity.name}</strong><div className="muted small">{dayOf(b.startsAt)} · <span className="num">{timeOf(b.startsAt)}–{timeOf(b.endsAt)}</span></div></>) },
                ...(scope === 'all' ? [{ key: 'who', label: 'Booked by', render: (b) => (<>{fullName(b.user)}<div className="muted small">{b.unit ? unitName(b.unit) : b.user.membershipId}</div></>) }] : []),
                { key: 'money', label: 'Fee', align: 'right', render: (b) => (<>{b.fee ? <span className="num">{naira(b.fee)}</span> : <span className="muted">Free</span>}{b.deposit > 0 && <div className="muted small">Deposit {naira(b.deposit)} · {b.depositStatus.toLowerCase()}</div>}</>) },
                { key: 'status', label: 'Status', render: (b) => (<><Badge status={b.status} />{b.decisionNote && <div className="muted small">{b.decisionNote}</div>}</>) },
                {
                  key: 'act',
                  label: '',
                  align: 'right',
                  render: (b) => (
                    <div className="actions" style={{ justifyContent: 'flex-end' }}>
                      {staff && scope === 'all' && b.status === 'PENDING' && (
                        <>
                          <button className="btn btn-small" onClick={() => setActing({ b, kind: 'approve' })}>Approve</button>
                          <button className="btn btn-ghost btn-small" onClick={() => setActing({ b, kind: 'reject' })}>Decline</button>
                        </>
                      )}
                      {staff && scope === 'all' && b.depositStatus === 'HELD' && <button className="btn btn-ghost btn-small" onClick={() => setActing({ b, kind: 'deposit' })}>Deposit…</button>}
                      {['PENDING', 'APPROVED'].includes(b.status) && new Date(b.endsAt) > new Date() && <button className="btn btn-ghost btn-small" onClick={() => setActing({ b, kind: 'cancel' })}>Cancel</button>}
                    </div>
                  ),
                },
              ]}
            />
            <Pager page={f.page} pageSize={25} total={d.total} onPage={(page) => set({ page })} />
          </>
        )}
      </Listing>
      {acting && <BookingAction {...acting} onClose={() => setActing(null)} onDone={(msg) => (setActing(null), onFlash(msg), list.reload())} />}
    </Card>
  );
}

const ACTION = {
  approve: { title: 'Approve booking', label: 'Note for the member (optional)', button: 'Approve', required: false, done: 'Booking approved.' },
  reject: { title: 'Decline booking', label: 'Reason (the member sees this)', button: 'Decline', required: true, done: 'Booking declined.' },
  cancel: { title: 'Cancel booking', label: 'Reason', button: 'Cancel booking', required: true, done: 'Booking cancelled. Any fee has been reversed.' },
  deposit: { title: 'Settle deposit', label: 'Note', button: 'Save', required: true, done: 'Deposit updated.' },
};

function BookingAction({ b, kind, onClose, onDone }) {
  const a = ACTION[kind];
  const [note, setNote] = useState('');
  const [dep, setDep] = useState('REFUNDED');
  const { busy, error, run } = useSubmit(async () => {
    if (a.required && !note.trim()) throw new Error('Please give a reason.');
    if (kind === 'cancel') await api.post(`/api/amenities/bookings/${b.id}/cancel`, { reason: note.trim() });
    else if (kind === 'deposit') await api.post(`/api/amenities/bookings/${b.id}/deposit`, { status: dep, note: note.trim() });
    else await api.post(`/api/amenities/bookings/${b.id}/${kind}`, { note: note.trim() || null });
    onDone(a.done);
  });
  return (
    <Modal title={a.title} onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>
        {b.amenity.name}, {dayOf(b.startsAt)} {timeOf(b.startsAt)}–{timeOf(b.endsAt)}
      </p>
      <form onSubmit={run}>
        <ErrorNote error={error} />
        {kind === 'deposit' && (
          <Field label="Deposit">
            <select value={dep} onChange={(e) => setDep(e.target.value)}>
              <option value="REFUNDED">Refunded to the member</option>
              <option value="FORFEITED">Forfeited (damage or breach)</option>
            </select>
          </Field>
        )}
        <Field label={a.label}>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} autoFocus />
        </Field>
        <div className="actions">
          <SubmitButton busy={busy} className={kind === 'approve' ? '' : 'btn-danger'}>{a.button}</SubmitButton>
          <button type="button" className="btn btn-ghost" onClick={onClose}>Back</button>
        </div>
      </form>
    </Modal>
  );
}

function ManageAmenities({ state }) {
  const [edit, setEdit] = useState(null);
  return (
    <Card title="Amenities" actions={<button className="btn" onClick={() => setEdit({})}><Icon name="plus" size={17} /> Add amenity</button>}>
      <Listing state={state} cols={4}>
        {(d) => (
          <Table
            rows={d.rows}
            onRowClick={setEdit}
            empty={<Empty icon="calendar" title="No amenities" action={<button className="btn" onClick={() => setEdit({})}>Add the first one</button>}>List the hall, courts or guest parking so members can book them.</Empty>}
            columns={[
              { key: 'name', label: 'Amenity', render: (a) => (<><strong>{a.name}</strong><div className="muted small">{a.location}</div></>) },
              { key: 'hours', label: 'Hours', render: (a) => <span className="num">{a.openTime}–{a.closeTime}</span> },
              { key: 'fee', label: 'Fee / deposit', align: 'right', render: (a) => <span className="num">{naira(a.fee)} / {naira(a.deposit)}</span> },
              { key: 'rules', label: 'Approval', render: (a) => (a.requiresApproval ? 'Required' : 'Instant') },
              { key: 'state', label: 'Status', render: (a) => <Badge status={a.isActive ? 'ACTIVE' : 'INACTIVE'} /> },
            ]}
          />
        )}
      </Listing>
      {edit && <AmenityForm a={edit} onClose={() => setEdit(null)} onSaved={() => (setEdit(null), state.reload())} />}
    </Card>
  );
}

function AmenityForm({ a, onClose, onSaved }) {
  const [v, setV] = useState({
    name: a.name || '',
    location: a.location || '',
    description: a.description || '',
    openTime: a.openTime || '07:00',
    closeTime: a.closeTime || '22:00',
    maxHours: a.maxHours ?? 4,
    maxAdvanceDays: a.maxAdvanceDays ?? 60,
    fee: a.fee ? koboToInput(a.fee) : '0',
    deposit: a.deposit ? koboToInput(a.deposit) : '0',
    capacity: a.capacity ?? '',
    requiresApproval: a.requiresApproval ?? false,
    isActive: a.isActive ?? true,
    rules: a.rules || '',
  });
  const set = (k) => (e) => setV({ ...v, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const { busy, error, run } = useSubmit(async () => {
    const fee = toKobo(v.fee || '0');
    const deposit = toKobo(v.deposit || '0');
    if (fee === null || deposit === null) throw new Error('Enter the fee and deposit as naira amounts, e.g. 15000.');
    const body = { ...v, fee, deposit, maxHours: Number(v.maxHours), maxAdvanceDays: Number(v.maxAdvanceDays), capacity: v.capacity === '' ? null : Number(v.capacity), location: v.location || null, description: v.description || null, rules: v.rules || null };
    if (a.id) await api.patch(`/api/amenities/${a.id}`, body);
    else await api.post('/api/amenities', body);
    onSaved();
  });
  const fe = fieldErrors(error);
  return (
    <Drawer title={a.id ? `Edit ${a.name}` : 'Add an amenity'} onClose={onClose} footer={<><button className="btn btn-ghost" onClick={onClose}>Cancel</button><SubmitButton form="amenity" busy={busy}>Save</SubmitButton></>}>
      <form id="amenity" onSubmit={run}>
        {error && <ErrorNote error={error} />}
        <Field label="Name" error={fe.name}><input value={v.name} onChange={set('name')} required maxLength={80} /></Field>
        <Field label="Location"><input value={v.location} onChange={set('location')} maxLength={120} /></Field>
        <Field label="Description"><textarea value={v.description} onChange={set('description')} maxLength={1000} style={{ minHeight: 70 }} /></Field>
        <div className="form-row">
          <Field label="Opens" error={fe.openTime}><input type="time" value={v.openTime} onChange={set('openTime')} /></Field>
          <Field label="Closes" error={fe.closeTime}><input type="time" value={v.closeTime} onChange={set('closeTime')} /></Field>
        </div>
        <div className="form-row">
          <Field label="Longest booking (hours)" error={fe.maxHours}><input type="number" min="1" max="24" value={v.maxHours} onChange={set('maxHours')} /></Field>
          <Field label="Book up to (days ahead)" error={fe.maxAdvanceDays}><input type="number" min="1" max="365" value={v.maxAdvanceDays} onChange={set('maxAdvanceDays')} /></Field>
        </div>
        <div className="form-row">
          <Field label="Fee (₦)" error={fe.fee}><input inputMode="decimal" value={v.fee} onChange={set('fee')} /></Field>
          <Field label="Deposit (₦)" error={fe.deposit}><input inputMode="decimal" value={v.deposit} onChange={set('deposit')} /></Field>
          <Field label="Capacity" error={fe.capacity}><input type="number" min="1" value={v.capacity} onChange={set('capacity')} /></Field>
        </div>
        <Field label="House rules"><textarea value={v.rules} onChange={set('rules')} maxLength={2000} style={{ minHeight: 70 }} /></Field>
        <label className="check"><input type="checkbox" checked={v.requiresApproval} onChange={set('requiresApproval')} /> Bookings need approval</label>
        <label className="check"><input type="checkbox" checked={v.isActive} onChange={set('isActive')} /> Open for booking</label>
      </form>
    </Drawer>
  );
}
