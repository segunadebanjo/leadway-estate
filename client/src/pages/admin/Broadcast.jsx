import { useState } from 'react';
import { api } from '../../api.js';
import { Card, ErrorNote, Field, Listing, MemberPicker, Modal, PageHeader, Table, useFetch, useSubmit } from '../../components/ui.jsx';
import { dateTime, fullName, humanize, plot } from '../../format.js';

export default function Broadcast() {
  const history = useFetch('/api/broadcasts');
  const [v, setV] = useState({ title: '', body: '', audience: 'ALL', sendEmail: true, sendSms: false });
  const [members, setMembers] = useState([]);
  const [blockIds, setBlockIds] = useState([]);
  const [sent, setSent] = useState(null);
  const [receipts, setReceipts] = useState(null);
  const blocks = useFetch('/api/units/blocks');
  const blockNames = (blocks.data?.rows || []).filter((b) => blockIds.includes(b.id)).map((b) => b.name);
  const set = (k) => (e) => setV({ ...v, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const { busy, error, run, setError } = useSubmit(async () => {
    if (v.audience === 'SELECTED' && !members.length) return setError(new Error('Add at least one resident'));
    if (v.audience === 'BLOCKS' && !blockIds.length) return setError(new Error('Choose at least one court or street'));
    const who = v.audience === 'SELECTED' ? `${members.length} resident(s)` : v.audience === 'BLOCKS' ? `residents of ${blockNames.join(', ')}` : humanize(v.audience).toLowerCase() + ' residents';
    if (!confirm(`Send "${v.title}" to ${who}${v.sendSms ? ' (SMS costs apply)' : ''}?`)) return;
    setSent(await api.post('/api/broadcasts', { ...v, userIds: members.map((m) => m.id), blockIds }));
    setV({ ...v, title: '', body: '' });
    setMembers([]);
    setBlockIds([]);
    history.reload();
  });
  return (
    <>
      <PageHeader title="Notices" subtitle="In-app notice to every recipient, plus email and SMS if chosen. See who has read each one." />
      <div className="grid grid-2">
        <Card title="New message">
          <form onSubmit={run}>
            <ErrorNote error={error} />
            {sent && <div className="alert alert-good">Sent to {sent.recipients} resident(s){sent.sendEmail && ` · email ${sent.emailSent} delivered, ${sent.emailFailed} failed`}{sent.sendSms && ` · SMS ${sent.smsSent} sent, ${sent.smsFailed} not sent`}.</div>}
            <Field label="Audience">
              <select value={v.audience} onChange={set('audience')}><option value="ALL">All active residents</option><option value="OWNERS">Owners</option><option value="TENANTS">Tenants</option><option value="BLOCKS">Courts or streets</option><option value="SELECTED">Chosen residents</option></select>
            </Field>
            {v.audience === 'BLOCKS' && (
              <Field label={`Courts or streets (${blockIds.length})`} hint="Everyone who currently owns or lives in a unit there">
                <div className="days-pick">
                  {(blocks.data?.rows || []).map((b) => (
                    <label key={b.id}><input type="checkbox" checked={blockIds.includes(b.id)} onChange={() => setBlockIds(blockIds.includes(b.id) ? blockIds.filter((x) => x !== b.id) : [...blockIds, b.id])} />{b.name}</label>
                  ))}
                </div>
              </Field>
            )}
            {v.audience === 'SELECTED' && (
              <Field label={`Residents (${members.length})`}>
                <MemberPicker value={null} onChange={(m) => m && !members.some((x) => x.id === m.id) && setMembers([...members, m])} placeholder="Search and add…" />
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>{members.map((m) => <span key={m.id} className="badge badge-info">{m.firstName} {m.lastName} <button type="button" style={{ border: 0, background: 'none', color: 'inherit', cursor: 'pointer' }} onClick={() => setMembers(members.filter((x) => x.id !== m.id))}>×</button></span>)}</div>
              </Field>
            )}
            <Field label="Title"><input value={v.title} onChange={set('title')} required maxLength={150} /></Field>
            <Field label="Message" hint={v.sendSms ? `SMS carries the title and the first ${Math.max(0, 440 - v.title.length)} characters.` : ''}><textarea value={v.body} onChange={set('body')} required maxLength={5000} /></Field>
            <label className="check"><input type="checkbox" checked={v.sendEmail} onChange={set('sendEmail')} /> Also email</label>
            <label className="check"><input type="checkbox" checked={v.sendSms} onChange={set('sendSms')} /> Also SMS (Termii)</label>
            <button className="btn" disabled={busy}>{busy ? 'Sending…' : 'Send'}</button>
          </form>
        </Card>
        <Card title="Sent">
          <Listing state={history} cols={3}>
            {(d) => (
              <Table rows={d.rows} empty="Nothing sent yet." onRowClick={setReceipts} columns={[
                { key: 'createdAt', label: 'When', render: (a) => dateTime(a.createdAt) },
                { key: 'title', label: 'Title', render: (a) => <><strong>{a.title}</strong><div className="muted small">{a.audience === 'BLOCKS' ? a.blockNames.join(', ') : humanize(a.audience)} · by {fullName(a.sentBy)}</div></> },
                { key: 'read', label: 'Read', align: 'right', render: (a) => <><span className="num">{a.readCount}/{a.recipients}</span><div className="muted small">{a.sendEmail ? `${a.emailSent} email` : ''}{a.sendSms ? ` · ${a.smsSent} SMS` : ''}</div></> },
              ]} />
            )}
          </Listing>
        </Card>
      </div>
      {receipts && <Receipts a={receipts} onClose={() => setReceipts(null)} />}
    </>
  );
}

function Receipts({ a, onClose }) {
  const state = useFetch(`/api/broadcasts/${a.id}/receipts`);
  const [unreadOnly, setUnreadOnly] = useState(false);
  return (
    <Modal title={`Who has read "${a.title}"`} onClose={onClose} wide>
      <Listing state={state} cols={3}>
        {(d) => (
          <>
            <div className="toolbar">
              <strong className="num">{d.read} of {d.total} read</strong>
              <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} /> Not read yet only</label>
            </div>
            <Table
              rows={d.rows.filter((r) => !unreadOnly || !r.readAt)}
              rowKey="key"
              empty="Everyone has read it."
              columns={[
                { key: 'who', label: 'Member', render: (r) => <><strong>{fullName(r.user)}</strong><div className="muted small">{r.user.membershipId}{r.user.plotNumber ? ` · ${plot(r.user.plotNumber)}` : ''}</div></> },
                { key: 'read', label: 'Read', render: (r) => (r.readAt ? dateTime(r.readAt) : <span className="muted">Not yet</span>) },
              ]}
            />
          </>
        )}
      </Listing>
    </Modal>
  );
}
