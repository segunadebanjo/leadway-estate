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
  MemberPicker,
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
} from '../components/ui.jsx';
import { date, fullName, todayIso } from '../format.js';

const OCC = { '': 'All', occupied: 'Occupied', vacant: 'Vacant', owner: 'Owner-occupied', tenant: 'Let' };

export default function Units() {
  const { user } = useAuth();
  const admin = user.role === 'ADMIN';
  const [f, set] = useUrlState({ q: '', blockId: '', occupancy: '', status: 'active', sort: 'label', page: 1, open: '' });
  const blocks = useFetch('/api/units/blocks');
  const list = useFetch(`/api/units${qs({ q: f.q, blockId: f.blockId, occupancy: f.occupancy, status: f.status, sort: f.sort, page: f.page, pageSize: 50 })}`);
  const [adding, setAdding] = useState(null); // 'unit' | 'block'
  const [flash, setFlash] = useState('');
  const filtered = f.q || f.blockId || f.occupancy;
  return (
    <>
      <PageHeader
        title="Units & occupancy"
        subtitle="Every house and flat, who owns it and who lives there"
        actions={
          admin && (
            <>
              <button className="btn btn-ghost" onClick={() => setAdding('block')}>Add court or street</button>
              <button className="btn" onClick={() => setAdding('unit')}><Icon name="plus" size={17} /> Add unit</button>
            </>
          )
        }
      />
      <Card>
        <div className="toolbar">
          <Segmented label="Occupancy" value={f.occupancy} onChange={(occupancy) => set({ occupancy })} options={Object.entries(OCC).map(([value, label]) => ({ value, label }))} />
        </div>
        <div className="filters">
          <UrlSearch value={f.q} onChange={(q) => set({ q })} placeholder="Unit, court/street or occupant" />
          <Field label="Court or street">
            <select value={f.blockId} onChange={(e) => set({ blockId: e.target.value })}>
              <option value="">All</option>
              {blocks.data?.rows.map((b) => <option key={b.id} value={b.id}>{b.name} ({b.units})</option>)}
            </select>
          </Field>
          <Field label="Status">
            <select value={f.status} onChange={(e) => set({ status: e.target.value })}>
              <option value="active">In use</option>
              <option value="inactive">Retired</option>
              <option value="all">All</option>
            </select>
          </Field>
          <Field label="Sort">
            <select value={f.sort} onChange={(e) => set({ sort: e.target.value })}>
              <option value="label">By address</option>
              <option value="recent">Recently added</option>
            </select>
          </Field>
        </div>
        <Listing state={list} cols={4}>
          {(d) => (
            <>
              <Table
                rows={d.rows}
                activeKey={Number(f.open) || undefined}
                onRowClick={(u) => set({ open: u.id, page: f.page })}
                empty={<Empty icon="building" title={filtered ? 'No units match' : 'No units yet'} action={filtered ? <button className="btn btn-ghost" onClick={() => set({ q: '', blockId: '', occupancy: '' })}>Clear filters</button> : admin && <button className="btn" onClick={() => setAdding('unit')}>Add a unit</button>}>{filtered ? 'Try another search or filter.' : 'Units are created from members’ plot numbers when the app is upgraded, or added here.'}</Empty>}
                columns={[
                  { key: 'unit', label: 'Unit', render: (u) => (<><strong>{u.block.name} · {u.label}</strong><div className="muted small">{u.unitType || 'Unit'}{!u.isActive && ' · retired'}</div></>) },
                  { key: 'owner', label: 'Owner', render: (u) => names(u.occupancies.filter((o) => o.kind === 'OWNER')) },
                  { key: 'tenant', label: 'Tenant', render: (u) => names(u.occupancies.filter((o) => o.kind === 'TENANT')) },
                  { key: 'state', label: 'Occupancy', render: (u) => <Badge status={u.occupancies.length ? 'ACTIVE' : 'INACTIVE'} label={u.occupancies.length ? (u.occupancies.some((o) => o.kind === 'TENANT') ? 'Let' : 'Owner-occupied') : 'Vacant'} /> },
                ]}
              />
              <Pager page={f.page} pageSize={50} total={d.total} onPage={(page) => set({ page })} />
            </>
          )}
        </Listing>
      </Card>
      {f.open && <UnitDrawer key={f.open} id={Number(f.open)} admin={admin} onClose={() => set({ open: '', page: f.page })} onChanged={(msg) => (list.reload(), msg && setFlash(msg))} />}
      {adding === 'block' && <BlockForm onClose={() => setAdding(null)} onSaved={() => (setAdding(null), blocks.reload(), setFlash('Saved.'))} />}
      {adding === 'unit' && <UnitForm blocks={blocks.data?.rows || []} onClose={() => setAdding(null)} onSaved={(u) => (setAdding(null), list.reload(), blocks.reload(), set({ open: u.id }))} />}
      <Flash message={flash} onDone={() => setFlash('')} />
    </>
  );
}

const names = (occ) => (occ.length ? occ.map((o) => fullName(o.user)).join(', ') : <span className="muted">—</span>);

function UnitDrawer({ id, admin, onClose, onChanged }) {
  const { data: u, error, reload } = useFetch(`/api/units/${id}`);
  const [assigning, setAssigning] = useState(false);
  const [ending, setEnding] = useState(null);
  const [editing, setEditing] = useState(false);
  const current = u?.occupancies.filter((o) => !o.endDate) || [];
  const past = u?.occupancies.filter((o) => o.endDate) || [];
  const done = (msg) => (reload(), onChanged(msg));
  return (
    <Drawer
      title={u ? `${u.block.name} · ${u.label}` : 'Unit'}
      subtitle={u && [u.unitType, u.isActive ? null : 'Retired'].filter(Boolean).join(' · ')}
      onClose={onClose}
      wide
      footer={admin && u && (<><button className="btn btn-ghost" onClick={() => setEditing(true)}>Edit unit</button><button className="btn" onClick={() => setAssigning(true)}>Add owner or tenant</button></>)}
    >
      {error && <ErrorNote error={error} onRetry={reload} />}
      {!u && !error && <Skeleton lines={6} />}
      {u && (
        <>
          {u.notes && <p className="muted" style={{ marginTop: 0 }}>{u.notes}</p>}
          <h3 className="section-title">Current occupants</h3>
          {current.length ? (
            <Table
              rows={current}
              columns={[
                { key: 'who', label: 'Member', render: (o) => (<>{admin ? <Link to={`/admin/residents/${o.user.id}`}>{fullName(o.user)}</Link> : fullName(o.user)}<div className="muted small">{o.user.membershipId}{o.user.phone ? ` · ${o.user.phone}` : ''}</div></>) },
                { key: 'kind', label: 'As', render: (o) => (<><Badge status={o.kind} />{o.kind === 'OWNER' && !o.residesHere && <div className="muted small">lives elsewhere</div>}</>) },
                { key: 'since', label: 'Since', render: (o) => date(o.startDate) },
                ...(admin ? [{ key: 'act', label: '', align: 'right', render: (o) => <button className="btn btn-ghost btn-small" onClick={() => setEnding(o)}>End…</button> }] : []),
              ]}
            />
          ) : (
            <Empty icon="building" title="Vacant">Nobody is recorded as owning or living here.</Empty>
          )}
          {(u.household.length > 0 || u.vehicles.length > 0) && (
            <div className="grid grid-2" style={{ marginTop: 12 }}>
              <div>
                <h3 className="section-title">Household</h3>
                <ul className="list-plain">
                  {u.household.map((h) => <li key={h.id}>{h.name} <span className="muted small">{h.relationship}</span></li>)}
                  {!u.household.length && <li className="muted">None recorded</li>}
                </ul>
              </div>
              <div>
                <h3 className="section-title">Vehicles</h3>
                <ul className="list-plain">
                  {u.vehicles.map((v) => <li key={v.id}><span className="num">{v.plateNumber}</span> <span className="muted small">{v.description}</span></li>)}
                  {!u.vehicles.length && <li className="muted">None recorded</li>}
                </ul>
              </div>
            </div>
          )}
          <h3 className="section-title">History</h3>
          {past.length ? (
            <ol className="timeline">
              {past.map((o) => (
                <li key={o.id}>
                  <strong>{fullName(o.user)}</strong> ({o.kind.toLowerCase()})
                  <div className="when">{date(o.startDate)} – {date(o.endDate)}{o.endReason ? ` · ${o.endReason}` : ''}</div>
                </li>
              ))}
            </ol>
          ) : (
            <p className="muted">No earlier owners or tenants recorded.</p>
          )}
        </>
      )}
      {assigning && <AssignForm unitId={id} onClose={() => setAssigning(false)} onSaved={() => (setAssigning(false), done('Occupant added. Their address now shows this unit.'))} />}
      {ending && <EndForm o={ending} onClose={() => setEnding(null)} onSaved={() => (setEnding(null), done('Occupancy ended. It stays in the unit history.'))} />}
      {editing && u && <UnitForm u={u} onClose={() => setEditing(false)} onSaved={() => (setEditing(false), done('Unit saved.'))} />}
    </Drawer>
  );
}

function AssignForm({ unitId, onClose, onSaved }) {
  const [member, setMember] = useState(null);
  const [v, setV] = useState({ kind: 'TENANT', residesHere: true, startDate: todayIso() });
  const { busy, error, run } = useSubmit(async () => {
    if (!member) throw new Error('Choose the member first.');
    await api.post(`/api/units/${unitId}/occupancies`, { userId: member.id, kind: v.kind, residesHere: v.kind === 'TENANT' ? true : v.residesHere, startDate: v.startDate });
    onSaved();
  });
  return (
    <Modal title="Add owner or tenant" onClose={onClose}>
      <form onSubmit={run}>
        <ErrorNote error={error} />
        <Field label="Member"><MemberPicker value={member} onChange={setMember} autoFocus /></Field>
        <div className="form-row">
          <Field label="As">
            <select value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>
              <option value="TENANT">Tenant</option>
              <option value="OWNER">Owner</option>
            </select>
          </Field>
          <Field label="From"><input type="date" value={v.startDate} max={todayIso()} onChange={(e) => setV({ ...v, startDate: e.target.value })} /></Field>
        </div>
        {v.kind === 'OWNER' && <label className="check"><input type="checkbox" checked={v.residesHere} onChange={(e) => setV({ ...v, residesHere: e.target.checked })} /> The owner lives here</label>}
        <div className="actions"><SubmitButton busy={busy}>Add</SubmitButton><button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Modal>
  );
}

function EndForm({ o, onClose, onSaved }) {
  const [v, setV] = useState({ endDate: todayIso(), reason: '' });
  const { busy, error, run } = useSubmit(async () => {
    if (!v.reason.trim()) throw new Error('Say why, e.g. "Tenancy ended" or "Sold".');
    await api.post(`/api/units/occupancies/${o.id}/end`, { endDate: v.endDate, reason: v.reason.trim() });
    onSaved();
  });
  return (
    <Modal title={`End ${fullName(o.user)}'s ${o.kind === 'OWNER' ? 'ownership' : 'tenancy'}`} onClose={onClose}>
      <form onSubmit={run}>
        <ErrorNote error={error} />
        <p className="muted" style={{ marginTop: 0 }}>Their bills and payments are kept. The record moves to the unit history.</p>
        <div className="form-row">
          <Field label="Last day"><input type="date" value={v.endDate} onChange={(e) => setV({ ...v, endDate: e.target.value })} /></Field>
          <Field label="Reason"><input value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} maxLength={300} autoFocus /></Field>
        </div>
        <div className="actions"><SubmitButton busy={busy} className="btn-danger">End</SubmitButton><button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Modal>
  );
}

function UnitForm({ u = {}, blocks = [], onClose, onSaved }) {
  const [v, setV] = useState({ blockId: u.blockId || u.block?.id || '', label: u.label || '', unitType: u.unitType || '', notes: u.notes || '', isActive: u.isActive ?? true });
  const set = (k) => (e) => setV({ ...v, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const { busy, error, run } = useSubmit(async () => {
    const body = { ...v, blockId: Number(v.blockId), unitType: v.unitType || null, notes: v.notes || null };
    const row = u.id ? await api.patch(`/api/units/${u.id}`, body) : await api.post('/api/units', body);
    onSaved(row);
  });
  const fe = fieldErrors(error);
  return (
    <Modal title={u.id ? 'Edit unit' : 'Add a unit'} onClose={onClose}>
      <form onSubmit={run} noValidate>
        {error && !Object.keys(fe).length && <ErrorNote error={error} />}
        {!u.id && (
          <Field label="Court or street" error={fe.blockId}>
            <select value={v.blockId} onChange={set('blockId')}>
              <option value="">Choose…</option>
              {blocks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </Field>
        )}
        <div className="form-row">
          <Field label="Plot or flat number" error={fe.label}><input value={v.label} onChange={set('label')} maxLength={40} /></Field>
          <Field label="Type" error={fe.unitType}><input value={v.unitType} onChange={set('unitType')} maxLength={80} placeholder="4-bed detached, 2-bed flat…" /></Field>
        </div>
        <Field label="Notes"><input value={v.notes} onChange={set('notes')} maxLength={500} /></Field>
        {u.id && <label className="check"><input type="checkbox" checked={v.isActive} onChange={set('isActive')} /> In use</label>}
        <div className="actions"><SubmitButton busy={busy}>Save</SubmitButton><button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Modal>
  );
}

function BlockForm({ onClose, onSaved }) {
  const [v, setV] = useState({ name: '', kind: 'STREET', description: '' });
  const { busy, error, run } = useSubmit(async () => {
    await api.post('/api/units/blocks', { ...v, description: v.description || null });
    onSaved();
  });
  return (
    <Modal title="Add a court or street" onClose={onClose}>
      <form onSubmit={run}>
        <ErrorNote error={error} />
        <div className="form-row">
          <Field label="Name"><input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} maxLength={80} required autoFocus /></Field>
          <Field label="Kind">
            <select value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>
              <option value="STREET">Street</option>
              <option value="COURT">Court</option>
              <option value="BUILDING">Building</option>
            </select>
          </Field>
        </div>
        <div className="actions"><SubmitButton busy={busy}>Add</SubmitButton><button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Modal>
  );
}
