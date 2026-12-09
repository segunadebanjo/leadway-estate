import { useEffect, useRef, useState } from 'react';
import { api, qs } from '../../api.js';
import { Icon } from '../../components/icons.jsx';
import {
  Badge,
  Card,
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
  SubmitButton,
  Table,
  Tabs,
  UrlSearch,
  useDebounced,
  useFetch,
  useSubmit,
  useUrlState,
  useCreateIntent,
} from '../../components/ui.jsx';
import { dateTime, fullName, plot } from '../../format.js';
import { unitName } from '../../unit.jsx';

const KIND = { GUEST: 'Guest', DELIVERY: 'Delivery', ARTISAN: 'Artisan', STAFF: 'Domestic staff' };
const ENTRY_TEXT = {
  OK: 'Valid now. Let them in.',
  ON_SITE: 'Already inside the estate.',
  USED: 'This pass has already been used.',
  CANCELLED: 'The resident cancelled this pass.',
  REVOKED: 'This pass was revoked.',
  EXPIRED: 'This pass has expired.',
  NOT_YET_VALID: 'This pass is not valid yet.',
  WRONG_DAY: 'This pass is not for today.',
  OUTSIDE_HOURS: 'Outside the hours on this pass.',
};
const OVERRIDABLE = ['EXPIRED', 'NOT_YET_VALID', 'WRONG_DAY', 'OUTSIDE_HOURS'];
const where = (h) => `${plot(h.plotNumber || '—')}${h.street ? `, ${h.street}` : ''}`;

export default function Gate() {
  const [f, set] = useUrlState({ tab: 'visitors', scope: 'today', kind: '', q: '', overrides: '', page: 1 });
  const [pass, setPass] = useState(null);
  const [flash, setFlash] = useState('');
  const [walkIn, setWalkIn] = useState(false);
  useCreateIntent(() => setWalkIn(true));
  const list = useFetch(f.tab === 'visitors' ? `/api/visitors${qs({ scope: f.scope, kind: f.kind, q: f.q })}` : null);
  const log = useFetch(f.tab === 'log' ? `/api/visitors/gate-log${qs({ q: f.q, overrides: f.overrides, page: f.page, pageSize: 50 })}` : null);
  const changed = (p, msg) => {
    if (p && pass?.id === p.id) setPass(p);
    if (msg) setFlash(msg);
    list.reload();
    log.reload();
  };
  return (
    <>
      <PageHeader
        title="Gate"
        subtitle="Verify passes, check visitors in and out, and log walk-ins"
        actions={<button className="btn btn-ghost" onClick={() => setWalkIn(true)}><Icon name="door" size={17} /> Log a walk-in</button>}
      />
      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <Card title="Verify a pass">
          <Verify onFound={setPass} />
          {pass && <PassPanel p={pass} onChanged={changed} />}
        </Card>
        <Lookup />
      </div>
      <Card>
        <Tabs active={f.tab} onChange={(tab) => set({ tab, q: '', page: 1 })} tabs={[{ key: 'visitors', label: 'Visitors' }, { key: 'log', label: 'Gate log' }]} />
        {f.tab === 'visitors' ? (
          <>
            <div className="toolbar">
              <Segmented label="Show" value={f.scope} onChange={(scope) => set({ scope })} options={[{ value: 'today', label: 'Expected & on site' }, { value: 'onsite', label: 'On site' }, { value: 'all', label: 'All passes' }]} />
            </div>
            <div className="filters">
              <UrlSearch value={f.q} onChange={(q) => set({ q })} placeholder="Name, code, plate or company" />
              <Field label="Kind">
                <select value={f.kind} onChange={(e) => set({ kind: e.target.value })}>
                  <option value="">Any</option>
                  {Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </Field>
            </div>
            <Listing state={list} cols={4}>
              {(d) => (
                <Table
                  rows={d.rows}
                  onRowClick={setPass}
                  empty={<Empty icon="key" title="No visitors">{f.scope === 'onsite' ? 'Nobody with a pass is inside right now.' : 'No passes match.'}</Empty>}
                  columns={[
                    { key: 'v', label: 'Visitor', render: (p) => (<><strong>{p.visitorName}</strong> <span className="muted small">{KIND[p.kind]}{p.company ? ` · ${p.company}` : ''}</span><div className="muted small">to {fullName(p.host)}, {p.unit ? unitName(p.unit) : where(p.host)}</div></>) },
                    { key: 'when', label: 'When', render: (p) => (p.recurring ? <span className="small">{p.days?.join(', ')} {p.windowStart}–{p.windowEnd}</span> : dateTime(p.checkedInAt || p.validFrom)) },
                    { key: 'state', label: 'Status', render: (p) => <Badge status={p.state} /> },
                    {
                      key: 'act',
                      label: '',
                      align: 'right',
                      render: (p) => (
                        <span onClick={(e) => e.stopPropagation()}>
                          {p.entry === 'OK' && <QuickAct p={p} kind="check-in" onChanged={changed} />}
                          {(p.state === 'CHECKED_IN' || p.state === 'ON_SITE') && <QuickAct p={p} kind="check-out" onChanged={changed} />}
                        </span>
                      ),
                    },
                  ]}
                />
              )}
            </Listing>
          </>
        ) : (
          <>
            <div className="filters">
              <UrlSearch value={f.q} onChange={(q) => set({ q })} placeholder="Visitor or plate" />
              <label className="check" style={{ alignSelf: 'center', margin: 0 }}>
                <input type="checkbox" checked={!!f.overrides} onChange={(e) => set({ overrides: e.target.checked ? '1' : '' })} /> Overrides only
              </label>
            </div>
            <Listing state={log} cols={4}>
              {(d) => (
                <>
                  <Table
                    rows={d.rows}
                    empty={<Empty icon="list" title="Nothing logged">Entries and exits are recorded here automatically.</Empty>}
                    columns={[
                      { key: 'at', label: 'Time', render: (g) => <span className="num">{dateTime(g.at)}</span> },
                      { key: 'dir', label: '', render: (g) => <Badge status={g.direction === 'IN' ? 'ACTIVE' : 'CLOSED'} label={g.direction === 'IN' ? 'In' : 'Out'} /> },
                      { key: 'v', label: 'Visitor', render: (g) => (<><strong>{g.visitorName}</strong>{g.vehiclePlate && <span className="muted"> · {g.vehiclePlate}</span>}<div className="muted small">{g.host ? `to ${fullName(g.host)}` : ''}{g.pass ? ` · code ${g.pass.code}` : ' · walk-in'}</div></>) },
                      { key: 'note', label: 'Guard / note', render: (g) => (<>{fullName(g.guard)}{g.override && <div><Badge status="HIGH" label="Override" /> <span className="small">{g.overrideReason}</span></div>}{g.note && <div className="muted small">{g.note}</div>}</>) },
                    ]}
                  />
                  <Pager page={f.page} pageSize={50} total={d.total} onPage={(page) => set({ page })} />
                </>
              )}
            </Listing>
          </>
        )}
      </Card>
      {walkIn && <WalkIn onClose={() => setWalkIn(false)} onDone={() => (setWalkIn(false), changed(null, 'Walk-in logged. The resident has been notified.'))} />}
      <Flash message={flash} onDone={() => setFlash('')} />
    </>
  );
}

function Verify({ onFound }) {
  const [code, setCode] = useState('');
  const [scanning, setScanning] = useState(false);
  const canScan = typeof window !== 'undefined' && 'BarcodeDetector' in window;
  const { busy, error, run } = useSubmit(async (value) => {
    onFound(null);
    onFound(await api.post('/api/visitors/verify', { code: value || code }));
    setCode('');
  });
  return (
    <>
      <form onSubmit={(e) => (e.preventDefault(), run(code))}>
        <ErrorNote error={error} />
        <Field label="6-digit code">
          <input className="code-input" inputMode="numeric" autoComplete="off" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus />
        </Field>
        <div className="actions">
          <SubmitButton busy={busy} disabled={code.length !== 6}>Verify</SubmitButton>
          {canScan && (
            <button type="button" className="btn btn-ghost" onClick={() => setScanning(true)}>
              <Icon name="qr" size={17} /> Scan QR
            </button>
          )}
        </div>
      </form>
      {scanning && <Scanner onClose={() => setScanning(false)} onCode={(text) => (setScanning(false), run(text))} />}
    </>
  );
}

/** Reads a pass QR with the camera (browsers with BarcodeDetector: Chrome/Edge on Android, desktop). */
function Scanner({ onClose, onCode }) {
  const video = useRef(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let stream;
    let timer;
    let stopped = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        video.current.srcObject = stream;
        await video.current.play();
        const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        const tick = async () => {
          if (stopped) return;
          try {
            const found = await detector.detect(video.current);
            const hit = found.find((b) => b.rawValue?.startsWith('LWE:'));
            if (hit) return onCode(hit.rawValue);
          } catch {
            /* frame not ready */
          }
          timer = setTimeout(tick, 250);
        };
        tick();
      } catch {
        setErr('Could not open the camera. Allow camera access, or type the 6-digit code instead.');
      }
    })();
    return () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onCode]);
  return (
    <Modal title="Scan the visitor's QR code" onClose={onClose}>
      {err ? <div className="alert alert-bad">{err}</div> : <video ref={video} className="scan-video" muted playsInline />}
      <p className="muted small">Hold the code steady inside the frame.</p>
    </Modal>
  );
}

function PassPanel({ p, onChanged }) {
  const [mode, setMode] = useState(null); // 'override' | 'revoke'
  const [reason, setReason] = useState('');
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const call = async (path, body, msg) => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post(`/api/visitors/${p.id}/${path}`, body);
      setMode(null);
      setReason('');
      onChanged(r, msg);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  const ok = p.entry === 'OK';
  const inside = p.state === 'CHECKED_IN' || p.state === 'ON_SITE';
  const tone = ok ? 'alert-good' : inside ? 'alert-info' : 'alert-bad';
  return (
    <div className={`alert ${tone}`} style={{ marginTop: 16 }} aria-live="polite">
      <div className="big-state">{p.visitorName}</div>
      <div className="small">
        {KIND[p.kind]}{p.company ? ` from ${p.company}` : ''} visiting <strong>{fullName(p.host)}</strong> ({p.host.membershipId}) · {p.unit ? unitName(p.unit) : where(p.host)}
        {p.host.phone && <> · <a href={`tel:${p.host.phone}`}>{p.host.phone}</a></>}
      </div>
      {p.purpose && <div className="small">Purpose: {p.purpose}</div>}
      {p.vehiclePlate && <div className="small">Vehicle: {p.vehiclePlate}</div>}
      <div className="small">
        {p.recurring ? `${p.days?.join(', ')}, ${p.windowStart}–${p.windowEnd}, until ${dateTime(p.validUntil)}` : `Valid ${dateTime(p.validFrom)} – ${dateTime(p.validUntil)}`}
      </div>
      <div style={{ margin: '10px 0 8px', fontWeight: 700 }}>{ENTRY_TEXT[p.entry] || p.entry}</div>
      <ErrorNote error={err} />
      {mode ? (
        <form onSubmit={(e) => (e.preventDefault(), mode === 'override' ? call('check-in', { override: true, reason }, `${p.visitorName} let in (override recorded).`) : call('revoke', { reason }, 'Pass revoked. The resident has been told.'))}>
          <Field label={mode === 'override' ? 'Why are you letting them in?' : 'Why revoke this pass?'}>
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} autoFocus placeholder={mode === 'override' ? 'e.g. Resident confirmed by phone' : ''} />
          </Field>
          <div className="actions">
            <button className={`btn ${mode === 'revoke' ? 'btn-danger' : ''}`} disabled={busy || !reason.trim()}>{mode === 'override' ? 'Let in' : 'Revoke'}</button>
            <button type="button" className="btn btn-ghost" onClick={() => setMode(null)}>Back</button>
          </div>
        </form>
      ) : (
        <div className="actions">
          {ok && <button className="btn" disabled={busy} onClick={() => call('check-in', {}, `${p.visitorName} checked in. The resident has been told.`)}>Admit</button>}
          {inside && <button className="btn btn-ghost" disabled={busy} onClick={() => call('check-out', undefined, `${p.visitorName} checked out.`)}>Check out</button>}
          {OVERRIDABLE.includes(p.entry) && !inside && <button className="btn btn-ghost" onClick={() => setMode('override')}>Let in anyway…</button>}
          {p.status === 'ACTIVE' && !inside && <button className="btn btn-ghost" onClick={() => setMode('revoke')}>Revoke…</button>}
        </div>
      )}
    </div>
  );
}

function QuickAct({ p, kind, onChanged }) {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/api/visitors/${p.id}/${kind}`, kind === 'check-in' ? {} : undefined);
      onChanged(r, `${p.visitorName} ${kind === 'check-in' ? 'checked in' : 'checked out'}.`);
    } catch (e) {
      onChanged(null, e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button className={`btn btn-small ${kind === 'check-out' ? 'btn-ghost' : ''}`} disabled={busy} onClick={go}>
      {kind === 'check-in' ? 'Check in' : 'Check out'}
    </button>
  );
}

function WalkIn({ onClose, onDone }) {
  const [host, setHost] = useState(null);
  const [v, setV] = useState({ visitorName: '', vehiclePlate: '', note: '' });
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const { busy, error, run } = useSubmit(async () => {
    if (!host) throw new Error('Choose the resident they are visiting.');
    await api.post('/api/visitors/walk-in', { ...v, hostId: host.id, vehiclePlate: v.vehiclePlate || null });
    onDone();
  });
  return (
    <Modal title="Log a walk-in" onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>For a visitor with no pass, after you confirmed with the resident.</p>
      <form onSubmit={run}>
        <ErrorNote error={error} />
        <Field label="Visitor's name"><input value={v.visitorName} onChange={set('visitorName')} maxLength={100} required autoFocus /></Field>
        <Field label="Visiting"><MemberPicker value={host} onChange={setHost} source="gate" /></Field>
        <Field label="Vehicle plate"><input value={v.vehiclePlate} onChange={set('vehiclePlate')} maxLength={20} /></Field>
        <Field label="How it was confirmed"><input value={v.note} onChange={set('note')} maxLength={300} required placeholder="e.g. Called Mrs Ade at 14:05, she confirmed" /></Field>
        <div className="actions"><SubmitButton busy={busy}>Log entry</SubmitButton><button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Modal>
  );
}

/** Does this car or person belong to the estate? Registered vehicles, household members and residents. */
function Lookup() {
  const [q, setQ] = useState('');
  const term = useDebounced(q.trim());
  const { data, error } = useFetch(term.length >= 2 ? `/api/visitors/lookup${qs({ q: term })}` : null);
  const at = (h) => (
    <>
      <strong>{fullName(h)}</strong> ({h.membershipId}), {where(h)}
      {h.phone ? ` · ${h.phone}` : ''}
      {!h.isActive && <> <Badge status="INACTIVE" label="No longer a resident" /></>}
    </>
  );
  const found = data && (data.vehicles.length || data.people.length || data.residents.length);
  return (
    <Card title="Check a car or person">
      <Field label="Plate number or name"><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. KJA 123 AB, or Ngozi" /></Field>
      <ErrorNote error={error} />
      {term.length >= 2 && data && !found && <div className="alert alert-warn">Not registered to any household. Ask for a visitor code or call the resident.</div>}
      {data?.vehicles.map((v, i) => <div key={`v${i}`} className="alert alert-good"><strong>{v.plateNumber}</strong>{v.description ? ` (${v.description})` : ''} belongs to {at(v.host)}</div>)}
      {data?.people.map((p, i) => <div key={`p${i}`} className="alert alert-good"><strong>{p.name}</strong> ({p.relationship}{p.phone ? `, ${p.phone}` : ''}) lives with {at(p.host)}</div>)}
      {data?.residents.map((r) => <div key={`r${r.id}`} className="alert alert-info">Resident: {at(r)}</div>)}
    </Card>
  );
}
