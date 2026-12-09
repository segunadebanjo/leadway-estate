import { useState } from 'react';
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
import { dateTime, fullName } from '../format.js';
import { unitName, useUnit } from '../unit.jsx';

const SEVERITY = { LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High', CRITICAL: 'Critical' };
const STATUS = { ACTIVE: 'Active', OPEN: 'Open', INVESTIGATING: 'Investigating', RESOLVED: 'Resolved', CLOSED: 'Closed', '': 'All' };
const CATEGORIES = ['Theft', 'Burglary', 'Trespass', 'Suspicious activity', 'Fire', 'Medical', 'Accident', 'Dispute', 'Vandalism', 'Noise', 'Other'];

export default function Incidents() {
  const { user } = useAuth();
  const handler = ['ADMIN', 'SECURITY', 'FACILITY_MANAGER'].includes(user.role);
  const [f, set] = useUrlState({ status: handler ? 'ACTIVE' : '', severity: '', category: '', q: '', sort: handler ? 'severity' : 'recent', page: 1, open: '' });
  const list = useFetch(`/api/security/incidents${qs({ status: f.status, severity: f.severity, category: f.category, q: f.q, sort: f.sort, page: f.page, pageSize: 25 })}`);
  const [reporting, setReporting] = useState(false);
  useCreateIntent(() => setReporting(true));
  const [flash, setFlash] = useState('');
  const filtered = f.severity || f.category || f.q;
  return (
    <>
      <PageHeader
        title="Incidents"
        subtitle={handler ? 'Security and safety reports from across the estate' : 'Report a security or safety concern. For emergencies, call the numbers on Emergency contacts first.'}
        actions={<button className="btn" onClick={() => setReporting(true)}><Icon name="plus" size={17} /> Report an incident</button>}
      />
      <Card>
        <div className="toolbar">
          <Segmented label="Status" value={f.status} onChange={(status) => set({ status })} options={Object.entries(STATUS).map(([value, label]) => ({ value, label }))} />
        </div>
        <div className="filters">
          <UrlSearch value={f.q} onChange={(q) => set({ q })} placeholder="Title, location or details" />
          <Field label="Severity">
            <select value={f.severity} onChange={(e) => set({ severity: e.target.value })}>
              <option value="">Any</option>
              {Object.entries(SEVERITY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
          <Field label="Category">
            <select value={f.category} onChange={(e) => set({ category: e.target.value })}>
              <option value="">Any</option>
              {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
            </select>
          </Field>
          <Field label="Sort">
            <select value={f.sort} onChange={(e) => set({ sort: e.target.value })}>
              <option value="severity">Most severe</option>
              <option value="recent">Newest</option>
              <option value="oldest">Oldest</option>
            </select>
          </Field>
        </div>
        <Listing state={list} cols={4}>
          {(d) => (
            <>
              <Table
                rows={d.rows}
                activeKey={Number(f.open) || undefined}
                onRowClick={(r) => set({ open: r.id, page: f.page })}
                empty={<Empty icon="shield" title={filtered ? 'No incidents match' : 'No incidents'} action={filtered && <button className="btn btn-ghost" onClick={() => set({ q: '', severity: '', category: '' })}>Clear filters</button>}>{filtered ? 'Try another search or filter.' : 'Nothing has been reported here.'}</Empty>}
                columns={[
                  { key: 'title', label: 'Incident', render: (r) => (<><strong>{r.title}</strong><div className="muted small">{r.category} · {r.location}</div></>) },
                  { key: 'when', label: 'When', render: (r) => (<>{dateTime(r.occurredAt)}{handler && <div className="muted small">by {fullName(r.reportedBy)}</div>}</>) },
                  { key: 'sev', label: 'Severity', render: (r) => <Badge status={r.severity} label={SEVERITY[r.severity]} /> },
                  { key: 'status', label: 'Status', render: (r) => <Badge status={r.status} /> },
                ]}
              />
              <Pager page={f.page} pageSize={25} total={d.total} onPage={(page) => set({ page })} />
            </>
          )}
        </Listing>
      </Card>
      {reporting && <ReportIncident onClose={() => setReporting(false)} onDone={(r) => (setReporting(false), setFlash(['HIGH', 'CRITICAL'].includes(r.severity) ? 'Reported. Security has been alerted.' : 'Reported. Security will follow up.'), list.reload())} />}
      {f.open && <IncidentDrawer key={f.open} id={Number(f.open)} handler={handler} onClose={() => set({ open: '', page: f.page })} onChanged={list.reload} />}
      <Flash message={flash} onDone={() => setFlash('')} />
    </>
  );
}

const nowLocal = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

function ReportIncident({ onClose, onDone }) {
  const { units } = useUnit();
  const [v, setV] = useState({ title: '', category: '', severity: 'MEDIUM', location: '', description: '', occurredAt: nowLocal(), unitId: '' });
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const { busy, error, run } = useSubmit(async () => {
    const r = await api.post('/api/security/incidents', { ...v, occurredAt: new Date(v.occurredAt).toISOString(), unitId: v.unitId ? Number(v.unitId) : undefined });
    onDone(r);
  });
  const fe = fieldErrors(error);
  return (
    <Drawer title="Report an incident" subtitle="In an emergency, call security first" onClose={onClose} footer={<><button className="btn btn-ghost" onClick={onClose}>Cancel</button><SubmitButton form="incident" busy={busy}>Submit report</SubmitButton></>}>
      <form id="incident" onSubmit={run} noValidate>
        {error && !Object.keys(fe).length && <ErrorNote error={error} />}
        <Field label="What happened, in a few words" error={fe.title}><input value={v.title} onChange={set('title')} maxLength={120} aria-invalid={!!fe.title} /></Field>
        <div className="form-row">
          <Field label="Category" error={fe.category}>
            <select value={v.category} onChange={set('category')} aria-invalid={!!fe.category}>
              <option value="">Choose…</option>
              {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
            </select>
          </Field>
          <Field label="Severity" hint="High and critical alert security straight away">
            <select value={v.severity} onChange={set('severity')}>
              {Object.entries(SEVERITY).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Field>
        </div>
        <div className="form-row">
          <Field label="Where" error={fe.location}><input value={v.location} onChange={set('location')} maxLength={120} aria-invalid={!!fe.location} /></Field>
          <Field label="When" error={fe.occurredAt}><input type="datetime-local" value={v.occurredAt} max={nowLocal()} onChange={set('occurredAt')} /></Field>
        </div>
        {units.length > 0 && (
          <Field label="Related to my unit">
            <select value={v.unitId} onChange={set('unitId')}>
              <option value="">No</option>
              {units.map((u) => <option key={u.unit.id} value={u.unit.id}>{unitName(u.unit)}</option>)}
            </select>
          </Field>
        )}
        <Field label="Details" error={fe.description}><textarea value={v.description} onChange={set('description')} maxLength={4000} aria-invalid={!!fe.description} /></Field>
      </form>
    </Drawer>
  );
}

function IncidentDrawer({ id, handler, onClose, onChanged }) {
  const { data: r, error, reload } = useFetch(`/api/security/incidents/${id}`);
  const refresh = () => (reload(), onChanged());
  return (
    <Drawer title={r?.title || 'Incident'} subtitle={r && `${r.category} · ${r.location} · ${dateTime(r.occurredAt)}`} onClose={onClose}>
      {error && <ErrorNote error={error} onRetry={reload} />}
      {!r && !error && <Skeleton lines={6} />}
      {r && (
        <>
          <div className="actions" style={{ marginBottom: 12 }}>
            <Badge status={r.severity} label={`${SEVERITY[r.severity]} severity`} />
            <Badge status={r.status} />
            {r.unit && <span className="chip">{unitName(r.unit)}</span>}
          </div>
          <p style={{ whiteSpace: 'pre-wrap', marginTop: 0 }}>{r.description}</p>
          <dl className="kv">
            <dt>Reported by</dt>
            <dd>{fullName(r.reportedBy)}{handler && r.reportedBy?.phone ? ` · ${r.reportedBy.phone}` : ''}</dd>
            {r.resolution && (<><dt>Resolution</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{r.resolution}</dd></>)}
          </dl>
          {handler && <HandleIncident r={r} onSaved={refresh} />}
          <h3 className="section-title">Log</h3>
          {r.notes.length ? (
            <ol className="timeline">
              {r.notes.map((n) => (
                <li key={n.id}>
                  <div style={{ whiteSpace: 'pre-wrap' }}>{n.note}</div>
                  <div className="when">{fullName(n.author)} · {dateTime(n.createdAt)}</div>
                </li>
              ))}
            </ol>
          ) : (
            <p className="muted">No updates yet.</p>
          )}
        </>
      )}
    </Drawer>
  );
}

function HandleIncident({ r, onSaved }) {
  const [v, setV] = useState({ status: r.status, severity: r.severity, resolution: r.resolution || '', note: '' });
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const closing = ['RESOLVED', 'CLOSED'].includes(v.status);
  const { busy, error, run } = useSubmit(async () => {
    const body = {};
    if (v.status !== r.status) body.status = v.status;
    if (v.severity !== r.severity) body.severity = v.severity;
    if ((v.resolution || null) !== (r.resolution || null)) body.resolution = v.resolution || null;
    if (v.note.trim()) body.note = v.note.trim();
    await api.patch(`/api/security/incidents/${r.id}`, body);
    setV((x) => ({ ...x, note: '' }));
    onSaved();
  });
  const fe = fieldErrors(error);
  return (
    <form onSubmit={run} className="card" style={{ background: 'var(--surface-2)', marginTop: 14 }}>
      <h3>Update</h3>
      {error && !fe.resolution && <ErrorNote error={error} />}
      <div className="form-row">
        <Field label="Status">
          <select value={v.status} onChange={set('status')}>
            {['OPEN', 'INVESTIGATING', 'RESOLVED', 'CLOSED'].map((s) => <option key={s} value={s}>{STATUS[s]}</option>)}
          </select>
        </Field>
        <Field label="Severity">
          <select value={v.severity} onChange={set('severity')}>
            {Object.entries(SEVERITY).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </Field>
      </div>
      {(closing || r.resolution) && (
        <Field label="Resolution" hint="Required to resolve or close; the reporter sees it" error={fe.resolution}>
          <textarea value={v.resolution} onChange={set('resolution')} maxLength={2000} style={{ minHeight: 70 }} aria-invalid={!!fe.resolution} />
        </Field>
      )}
      <Field label="Log note"><input value={v.note} onChange={set('note')} maxLength={2000} /></Field>
      <SubmitButton busy={busy}>Save</SubmitButton>
    </form>
  );
}
