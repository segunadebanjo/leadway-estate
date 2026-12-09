import { useState } from 'react';
import { api, qs } from '../../api.js';
import { Icon } from '../../components/icons.jsx';
import { Badge, Card, Drawer, Empty, ErrorNote, Field, Flash, Listing, Modal, PageHeader, Segmented, SubmitButton, Table, fieldErrors, useFetch, useSubmit, useUrlState, useCreateIntent } from '../../components/ui.jsx';
import { dateTime } from '../../format.js';
import { unitName, useUnit } from '../../unit.jsx';

const KIND = { GUEST: 'Guest', DELIVERY: 'Delivery', ARTISAN: 'Artisan', STAFF: 'Domestic staff' };
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export default function MyVisitors() {
  const [f, set] = useUrlState({ scope: 'live' });
  const list = useFetch(`/api/visitors/mine${qs({ scope: f.scope })}`);
  const [issuing, setIssuing] = useState(false);
  useCreateIntent(() => setIssuing(true));
  const [show, setShow] = useState(null);
  const [flash, setFlash] = useState('');
  const cancel = async (p) => {
    if (!confirm(`Cancel the pass for ${p.visitorName}?`)) return;
    try {
      await api.post(`/api/visitors/${p.id}/cancel`);
      setFlash('Pass cancelled.');
      list.reload();
    } catch (e) {
      setFlash(e.message);
    }
  };
  return (
    <>
      <PageHeader
        title="Visitor passes"
        subtitle="Give visitors a code or QR to show at the gate. You are told when they arrive."
        actions={<button className="btn" onClick={() => setIssuing(true)}><Icon name="plus" size={17} /> New pass</button>}
      />
      <Card>
        <div className="toolbar">
          <Segmented label="Show" value={f.scope} onChange={(scope) => set({ scope })} options={[{ value: 'live', label: 'Current' }, { value: 'past', label: 'Past' }, { value: 'all', label: 'All' }]} />
        </div>
        <Listing state={list} cols={4}>
          {(d) => (
            <Table
              rows={d.rows}
              onRowClick={setShow}
              empty={<Empty icon="key" title={f.scope === 'live' ? 'No current passes' : 'No passes'} action={<button className="btn" onClick={() => setIssuing(true)}>Issue a pass</button>}>Visitors with a pass get through the gate without waiting for a call.</Empty>}
              columns={[
                { key: 'visitor', label: 'Visitor', render: (p) => (<><strong>{p.visitorName}</strong> <span className="muted small">{KIND[p.kind]}{p.company ? ` · ${p.company}` : ''}</span><div className="muted small">{p.recurring ? `${p.days?.join(', ')} ${p.windowStart}–${p.windowEnd} until ${dateTime(p.validUntil)}` : `${dateTime(p.validFrom)} – ${dateTime(p.validUntil)}`}</div></>) },
                { key: 'code', label: 'Code', render: (p) => <span className="num" style={{ fontWeight: 700, letterSpacing: '.15em' }}>{p.code}</span> },
                { key: 'state', label: 'Status', render: (p) => (<><Badge status={p.state} />{p.checkedInAt && <div className="muted small">in {dateTime(p.checkedInAt)}</div>}{p.revokeReason && <div className="muted small">{p.revokeReason}</div>}</>) },
                { key: 'act', label: '', align: 'right', render: (p) => p.status === 'ACTIVE' && !p.onSite && <button className="btn btn-ghost btn-small" onClick={(e) => (e.stopPropagation(), cancel(p))}>Cancel</button> },
              ]}
            />
          )}
        </Listing>
      </Card>
      {issuing && <IssuePass onClose={() => setIssuing(false)} onDone={(p) => (setIssuing(false), setShow(p), set({ scope: 'live' }), list.reload())} />}
      {show && <ShowPass p={show} onClose={() => setShow(null)} />}
      <Flash message={flash} onDone={() => setFlash('')} />
    </>
  );
}

function IssuePass({ onClose, onDone }) {
  const { units, unitId } = useUnit();
  const [v, setV] = useState({ kind: 'GUEST', visitorName: '', visitorPhone: '', company: '', purpose: '', vehiclePlate: '', recurring: false, hours: '12', when: '', days: [0, 1, 2, 3, 4], windowStart: '08:00', windowEnd: '18:00', durationDays: '30', smsVisitor: true, unitId: unitId || '' });
  const set = (k) => (e) => setV({ ...v, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const toggleDay = (d) => setV({ ...v, days: v.days.includes(d) ? v.days.filter((x) => x !== d) : [...v.days, d].sort() });
  const { busy, error, run } = useSubmit(async () => {
    const body = {
      kind: v.kind,
      visitorName: v.visitorName,
      visitorPhone: v.visitorPhone || null,
      company: v.company || null,
      purpose: v.purpose || null,
      vehiclePlate: v.vehiclePlate || null,
      smsVisitor: v.smsVisitor && !!v.visitorPhone,
      unitId: v.unitId ? Number(v.unitId) : undefined,
      recurring: v.recurring,
    };
    if (v.when) body.validFrom = new Date(v.when).toISOString();
    if (v.recurring) Object.assign(body, { days: v.days, windowStart: v.windowStart, windowEnd: v.windowEnd, durationDays: Number(v.durationDays) });
    else body.hours = Number(v.hours);
    onDone(await api.post('/api/visitors', body));
  });
  const fe = fieldErrors(error);
  return (
    <Drawer title="New visitor pass" onClose={onClose} footer={<><button className="btn btn-ghost" onClick={onClose}>Cancel</button><SubmitButton form="pass" busy={busy}>Issue pass</SubmitButton></>}>
      <form id="pass" onSubmit={run} noValidate>
        {error && !Object.keys(fe).length && <ErrorNote error={error} />}
        <Field label="Who is coming">
          <Segmented label="Kind" value={v.kind} onChange={(kind) => setV({ ...v, kind, recurring: kind === 'STAFF' ? true : v.recurring })} options={Object.entries(KIND).map(([value, label]) => ({ value, label }))} />
        </Field>
        <Field label={v.kind === 'DELIVERY' ? 'Rider or driver name' : "Visitor's name"} error={fe.visitorName}><input value={v.visitorName} onChange={set('visitorName')} maxLength={100} aria-invalid={!!fe.visitorName} /></Field>
        {(v.kind === 'DELIVERY' || v.kind === 'ARTISAN') && (
          <Field label={v.kind === 'DELIVERY' ? 'Company' : 'Company or trade'} error={fe.company}><input value={v.company} onChange={set('company')} maxLength={100} placeholder={v.kind === 'DELIVERY' ? 'Jumia, Chowdeck, DHL…' : 'Plumber, AC repair…'} /></Field>
        )}
        <div className="form-row">
          <Field label="Phone" error={fe.visitorPhone}><input type="tel" value={v.visitorPhone} onChange={set('visitorPhone')} maxLength={30} /></Field>
          <Field label="Vehicle plate" error={fe.vehiclePlate}><input value={v.vehiclePlate} onChange={set('vehiclePlate')} maxLength={20} /></Field>
        </div>
        <Field label="Purpose" error={fe.purpose}><input value={v.purpose} onChange={set('purpose')} maxLength={200} /></Field>
        <label className="check"><input type="checkbox" checked={v.recurring} onChange={set('recurring')} /> Comes regularly (cleaner, driver, artisan on a job)</label>
        {v.recurring ? (
          <>
            <Field label="Days" error={fe.days}>
              <div className="days-pick">
                {DAYS.map((d, i) => (
                  <label key={d}><input type="checkbox" checked={v.days.includes(i)} onChange={() => toggleDay(i)} />{d}</label>
                ))}
              </div>
            </Field>
            <div className="form-row">
              <Field label="From" error={fe.windowStart}><input type="time" value={v.windowStart} onChange={set('windowStart')} /></Field>
              <Field label="Until" error={fe.windowEnd}><input type="time" value={v.windowEnd} onChange={set('windowEnd')} /></Field>
              <Field label="For" error={fe.durationDays}>
                <select value={v.durationDays} onChange={set('durationDays')}>{[7, 14, 30, 60, 90].map((d) => <option key={d} value={d}>{d} days</option>)}</select>
              </Field>
            </div>
          </>
        ) : (
          <div className="form-row">
            <Field label="Arriving" hint="Blank: now" error={fe.validFrom}><input type="datetime-local" value={v.when} onChange={set('when')} /></Field>
            <Field label="Valid for" error={fe.hours}><select value={v.hours} onChange={set('hours')}>{[2, 4, 8, 12, 24, 48, 72].map((h) => <option key={h} value={h}>{h} hours</option>)}</select></Field>
          </div>
        )}
        {units.length > 1 && (
          <Field label="To unit">
            <select value={v.unitId} onChange={set('unitId')}>{units.map((u) => <option key={u.unit.id} value={u.unit.id}>{unitName(u.unit)}</option>)}</select>
          </Field>
        )}
        {v.visitorPhone && <label className="check"><input type="checkbox" checked={v.smsVisitor} onChange={set('smsVisitor')} /> Text the code to the visitor</label>}
      </form>
    </Drawer>
  );
}

function ShowPass({ p, onClose }) {
  const live = p.status === 'ACTIVE' || p.state === 'CHECKED_IN';
  const share = async () => {
    const text = `Gate code for ${p.visitorName}: ${p.code}`;
    try {
      if (navigator.share) await navigator.share({ text });
      else await navigator.clipboard.writeText(text);
    } catch {
      /* cancelled */
    }
  };
  return (
    <Modal title={`Pass for ${p.visitorName}`} onClose={onClose}>
      <div style={{ textAlign: 'center' }}>
        <div className="pass-code">{p.code}</div>
        {live && p.status === 'ACTIVE' && (
          <div className="qr-box" style={{ margin: '12px auto' }}>
            <img src={`/api/visitors/${p.id}/qr.svg`} alt={`QR code for ${p.visitorName}'s pass`} />
          </div>
        )}
        <p className="muted">
          {p.recurring ? `${p.days?.join(', ')}, ${p.windowStart}–${p.windowEnd}, until ${dateTime(p.validUntil)}` : `Valid ${dateTime(p.validFrom)} – ${dateTime(p.validUntil)}`}
          {p.smsSent && <><br />Sent to your visitor by SMS.</>}
        </p>
        <div className="actions" style={{ justifyContent: 'center' }}>
          <Badge status={p.state} />
          {live && <button className="btn btn-ghost btn-small" onClick={share}>Share code</button>}
        </div>
      </div>
    </Modal>
  );
}
