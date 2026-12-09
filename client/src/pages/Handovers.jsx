import { useState } from 'react';
import { api, qs } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Card, Empty, ErrorNote, Field, Flash, Listing, PageHeader, Pager, SubmitButton, fieldErrors, useFetch, useSubmit, useUrlState } from '../components/ui.jsx';
import { dateTime, fullName } from '../format.js';

const local = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

export default function Handovers() {
  const { user } = useAuth();
  const [f, set] = useUrlState({ page: 1 });
  const list = useFetch(`/api/security/handovers${qs({ page: f.page, pageSize: 20 })}`);
  const [flash, setFlash] = useState('');
  const now = new Date();
  const [v, setV] = useState({ shiftStart: local(new Date(now.getTime() - 12 * 3600_000)), shiftEnd: local(now), summary: '', outstanding: '' });
  const setF = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const { busy, error, run } = useSubmit(async () => {
    await api.post('/api/security/handovers', { shiftStart: new Date(v.shiftStart).toISOString(), shiftEnd: new Date(v.shiftEnd).toISOString(), summary: v.summary, outstanding: v.outstanding || null });
    setV({ ...v, summary: '', outstanding: '' });
    setFlash('Handover recorded. The next guard can acknowledge it.');
    set({ page: 1 });
    list.reload();
  });
  const ack = async (h) => {
    try {
      await api.post(`/api/security/handovers/${h.id}/acknowledge`);
      setFlash('Acknowledged.');
      list.reload();
    } catch (e) {
      setFlash(e.message);
    }
  };
  const fe = fieldErrors(error);
  return (
    <>
      <PageHeader title="Shift handover" subtitle="What the next shift needs to know. Handovers cannot be edited once written." />
      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <Card title="Write a handover">
          <form onSubmit={run} noValidate>
            {error && !Object.keys(fe).length && <ErrorNote error={error} />}
            <div className="form-row">
              <Field label="Shift started" error={fe.shiftStart}><input type="datetime-local" value={v.shiftStart} onChange={setF('shiftStart')} /></Field>
              <Field label="Shift ended" error={fe.shiftEnd}><input type="datetime-local" value={v.shiftEnd} onChange={setF('shiftEnd')} /></Field>
            </div>
            <Field label="Summary" hint="Visitors, patrols, anything unusual" error={fe.summary}>
              <textarea value={v.summary} onChange={setF('summary')} maxLength={4000} aria-invalid={!!fe.summary} />
            </Field>
            <Field label="Outstanding for the next shift" error={fe.outstanding}>
              <textarea value={v.outstanding} onChange={setF('outstanding')} maxLength={2000} style={{ minHeight: 70 }} />
            </Field>
            <SubmitButton busy={busy}>Record handover</SubmitButton>
          </form>
        </Card>
        <Card title="Recent handovers">
          <Listing state={list} cols={1} rows={4}>
            {(d) =>
              !d.rows.length ? (
                <Empty icon="clock" title="No handovers yet">The first one written appears here.</Empty>
              ) : (
                <>
                  <div className="list-rows">
                    {d.rows.map((h) => (
                      <div key={h.id} style={{ padding: '12px 0' }}>
                        <div className="actions" style={{ justifyContent: 'space-between' }}>
                          <strong>{fullName(h.guard)}</strong>
                          <span className="muted small num">{dateTime(h.shiftStart)} – {dateTime(h.shiftEnd)}</span>
                        </div>
                        <p style={{ whiteSpace: 'pre-wrap', margin: '6px 0' }}>{h.summary}</p>
                        {h.outstanding && <div className="alert alert-warn"><div className="alert-text"><strong>Outstanding:</strong> {h.outstanding}</div></div>}
                        {h.acknowledgedAt ? (
                          <div className="muted small">Acknowledged by {fullName(h.acknowledgedBy)} · {dateTime(h.acknowledgedAt)}</div>
                        ) : h.guardId !== user.id ? (
                          <button className="btn btn-ghost btn-small" onClick={() => ack(h)}>Acknowledge</button>
                        ) : (
                          <div className="muted small">Waiting for the next guard to acknowledge</div>
                        )}
                      </div>
                    ))}
                  </div>
                  <Pager page={f.page} pageSize={20} total={d.total} onPage={(page) => set({ page })} />
                </>
              )
            }
          </Listing>
        </Card>
      </div>
      <Flash message={flash} onDone={() => setFlash('')} />
    </>
  );
}
