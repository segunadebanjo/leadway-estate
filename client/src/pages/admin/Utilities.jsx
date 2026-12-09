import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, qs } from '../../api.js';
import {
  Badge,
  Card,
  Empty,
  ErrorNote,
  Field,
  Flash,
  Listing,
  PageHeader,
  Pager,
  SubmitButton,
  Table,
  fieldErrors,
  useDebounced,
  useFetch,
  useSubmit,
  useUrlState,
} from '../../components/ui.jsx';
import { fullName, naira, toKobo, todayIso } from '../../format.js';

const thisMonth = () => todayIso().slice(0, 7);

/** Metered water and power: record a reading, bill the consumption once. */
export default function Utilities() {
  const [f, set] = useUrlState({ period: '', feeTypeId: '', page: 1 });
  const list = useFetch(`/api/utilities${qs({ period: f.period, feeTypeId: f.feeTypeId, page: f.page, pageSize: 25 })}`);
  const [flash, setFlash] = useState('');
  const feeTypes = list.data?.feeTypes || [];
  return (
    <>
      <PageHeader title="Utility billing" subtitle="Meter readings for water and power. Each reading bills the household once, as an ordinary bill." />
      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <Card title="Record a reading">
          {list.data && !feeTypes.length ? (
            <Empty icon="bolt" title="No water or power charge yet" action={<Link className="btn" to="/admin/ledger">Open fee types</Link>}>
              Add a fee type in the Water or Power category. Its amount is the price per unit.
            </Empty>
          ) : (
            <ReadingForm feeTypes={feeTypes} onSaved={(r) => (setFlash(r.amount ? `Billed ${naira(r.amount)}.` : 'Reading saved. No consumption, so no bill.'), list.reload())} />
          )}
        </Card>
        <Card title="Readings">
          <div className="filters">
            <Field label="Month">
              <input type="month" value={f.period} onChange={(e) => set({ period: e.target.value })} />
            </Field>
            <Field label="Meter">
              <select value={f.feeTypeId} onChange={(e) => set({ feeTypeId: e.target.value })}>
                <option value="">All</option>
                {feeTypes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </Field>
          </div>
          <Listing state={list} cols={4}>
            {(d) => (
              <>
                <Table
                  rows={d.rows}
                  empty={<Empty icon="bolt" title="No readings">{f.period || f.feeTypeId ? 'Nothing for these filters.' : 'Readings you record appear here.'}</Empty>}
                  columns={[
                    { key: 'unit', label: 'Unit', render: (r) => (<><strong>{r.unit.block.name} · {r.unit.label}</strong><div className="muted small">{r.feeType.name} · {r.period}</div></>) },
                    { key: 'used', label: 'Used', align: 'right', render: (r) => <span className="num">{(Number(r.currentReading) - Number(r.previousReading)).toFixed(2)}</span> },
                    { key: 'amount', label: 'Billed', align: 'right', render: (r) => (<><span className="num">{naira(r.amount)}</span><div className="muted small">{r.user ? fullName(r.user) : ''}</div></>) },
                    { key: 'status', label: 'Bill', render: (r) => (r.invoice ? <Badge status={r.invoice.status} /> : <span className="muted">None</span>) },
                  ]}
                />
                <Pager page={f.page} pageSize={25} total={d.total} onPage={(page) => set({ page })} />
              </>
            )}
          </Listing>
        </Card>
      </div>
      <Flash message={flash} onDone={() => setFlash('')} />
    </>
  );
}

function ReadingForm({ feeTypes, onSaved }) {
  const [unit, setUnit] = useState(null);
  const [v, setV] = useState({ feeTypeId: '', period: thisMonth(), previousReading: '', currentReading: '', unitRate: '' });
  const [last, setLast] = useState(null);
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const ft = feeTypes.find((t) => String(t.id) === String(v.feeTypeId));
  useEffect(() => {
    setLast(null);
    if (!unit || !v.feeTypeId) return;
    api.get(`/api/utilities/last${qs({ unitId: unit.id, feeTypeId: v.feeTypeId })}`).then(setLast, () => setLast(null));
  }, [unit, v.feeTypeId]);
  const prev = v.previousReading !== '' ? Number(v.previousReading) : last?.last ? Number(last.last.currentReading) : 0;
  const rate = v.unitRate !== '' ? toKobo(v.unitRate) : ft?.amount;
  const used = v.currentReading !== '' ? Number(v.currentReading) - prev : null;
  const preview = used != null && used >= 0 && rate != null ? Math.floor((Math.round(used * 100) * rate + 50) / 100) : null;
  const { busy, error, run } = useSubmit(async () => {
    if (!unit) throw new Error('Choose the unit first.');
    if (v.unitRate !== '' && rate === null) throw new Error('Enter the price per unit in naira, e.g. 250.');
    const r = await api.post('/api/utilities', {
      unitId: unit.id,
      feeTypeId: Number(v.feeTypeId),
      period: v.period,
      currentReading: v.currentReading,
      ...(v.previousReading !== '' ? { previousReading: v.previousReading } : {}),
      ...(v.unitRate !== '' ? { unitRate: rate } : {}),
    });
    setV({ ...v, previousReading: '', currentReading: '' });
    setUnit(null);
    onSaved(r);
  });
  const fe = fieldErrors(error);
  return (
    <form onSubmit={run} noValidate>
      {error && !Object.keys(fe).length && <ErrorNote error={error} />}
      <Field label="Unit"><UnitPicker value={unit} onChange={setUnit} /></Field>
      {last && !last.responsibleUserId && <div className="alert alert-warn"><div className="alert-text">Nobody occupies this unit, so the reading cannot be billed.</div></div>}
      <div className="form-row">
        <Field label="Meter" error={fe.feeTypeId}>
          <select value={v.feeTypeId} onChange={set('feeTypeId')}>
            <option value="">Choose…</option>
            {feeTypes.map((t) => <option key={t.id} value={t.id}>{t.name} ({naira(t.amount)}/unit)</option>)}
          </select>
        </Field>
        <Field label="Month" error={fe.period}><input type="month" value={v.period} max={thisMonth()} onChange={set('period')} /></Field>
      </div>
      <div className="form-row">
        <Field label="Previous reading" hint={last?.last ? `Last: ${last.last.currentReading} (${last.last.period})` : 'Blank: 0 or the last reading'} error={fe.previousReading}>
          <input inputMode="decimal" value={v.previousReading} onChange={set('previousReading')} placeholder={last?.last ? String(last.last.currentReading) : '0'} />
        </Field>
        <Field label="Current reading" error={fe.currentReading}><input inputMode="decimal" value={v.currentReading} onChange={set('currentReading')} /></Field>
        <Field label="Price per unit (₦)" hint="Blank: the meter's price" error={fe.unitRate}>
          <input inputMode="decimal" value={v.unitRate} onChange={set('unitRate')} placeholder={ft ? String(ft.amount / 100) : ''} />
        </Field>
      </div>
      {used != null && (
        <p className={used < 0 ? 'text-bad' : 'muted'}>
          {used < 0 ? 'The current reading is lower than the previous one.' : <>Consumption <span className="num">{used.toFixed(2)}</span> units{preview != null && <> · bill <strong className="num">{naira(preview)}</strong></>}</>}
        </p>
      )}
      <SubmitButton busy={busy} disabled={!unit || !v.feeTypeId || v.currentReading === ''}>Save and bill</SubmitButton>
    </form>
  );
}

function UnitPicker({ value, onChange }) {
  const [q, setQ] = useState('');
  const dq = useDebounced(q, 200);
  const [rows, setRows] = useState([]);
  useEffect(() => {
    if (value || dq.trim().length < 1) return setRows([]);
    let live = true;
    api.get(`/api/units${qs({ q: dq.trim(), pageSize: 8, status: 'active' })}`).then((r) => live && setRows(r.rows), () => live && setRows([]));
    return () => {
      live = false;
    };
  }, [dq, value]);
  if (value) {
    return (
      <div className="picked">
        <strong>{value.block.name} · {value.label}</strong>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => onChange(null)}>Change</button>
      </div>
    );
  }
  return (
    <div className="picker">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Plot number, street or occupant…" />
      {rows.length > 0 && (
        <ul className="picker-list">
          {rows.map((u) => (
            <li key={u.id}>
              <button type="button" onClick={() => (onChange(u), setQ(''))}>
                <span>{u.block.name} · {u.label}</span>
                <span className="muted">{u.occupancies.map((o) => fullName(o.user)).join(', ') || 'Vacant'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
