import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, qs } from '../../api.js';
import { Badge, Card, Drawer, ErrorNote, Field, Loading, Modal, Money, PageHeader, Pager, SearchField, Segmented, Stat, Table, downloadCsv, useDebounced, useFetch, useSubmit } from '../../components/ui.jsx';
import { addDaysIso, date, dateTime, koboToInput, naira, toKobo, todayIso } from '../../format.js';

// Accounts: double-entry books kept from the records (bills, payments, expenses,
// deposits) plus journals typed in by an admin, and the statements read from them.

const yearStart = () => `${todayIso().slice(0, 4)}-01-01`;
const TYPE_LABEL = { ASSET: 'Asset', LIABILITY: 'Liability', EQUITY: 'Fund', INCOME: 'Income', EXPENSE: 'Expense' };
const KIND_LABEL = { auto: 'From records', manual: 'Manual', opening: 'Opening balances', reversal: 'Reversal' };
const source = (j) => (j.sourceType ? `${j.sourceType.replace(/_/g, ' ')} #${j.sourceId}` : '');

/** Print and CSV buttons for a statement. */
function StatementActions({ csv, name }) {
  const [err, setErr] = useState(null);
  return (
    <div className="actions no-print">
      <button className="btn btn-ghost" onClick={() => window.print()}>Print / PDF</button>
      <button className="btn btn-ghost" onClick={() => downloadCsv(csv, name).catch(setErr)}>Download CSV (Excel)</button>
      <ErrorNote error={err} />
    </div>
  );
}

/** When the books were last brought up to date, and anything that couldn't be posted. */
function SyncStatus({ status, onSynced }) {
  const { busy, error, run } = useSubmit(async () => {
    await api.post('/api/accounts/sync');
    onSynced?.();
  });
  const last = status?.lastSync;
  return (
    <div className="no-print">
      <ErrorNote error={error} />
      {last?.errorCount > 0 && (
        <div className="note warn">
          <strong>{last.errorCount} record(s) could not be posted to the books.</strong>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{last.errors.slice(0, 5).map((e) => <li key={e.record}>{e.memo || e.record}: {e.message}</li>)}</ul>
        </div>
      )}
      <p className="muted" style={{ margin: '0 0 12px' }}>
        Books kept from {date(status?.goLiveDate)}. {last ? <>Last brought up to date {dateTime(last.at)}.</> : 'Not brought up to date yet.'}{' '}
        <button type="button" className="link-button" onClick={run} disabled={busy}>{busy ? 'Updating…' : 'Bring up to date now'}</button>
      </p>
    </div>
  );
}

function useStatus() {
  return useFetch('/api/accounts/status');
}

// ---- Journals --------------------------------------------------------------------------

export function Journals() {
  const [f, setF] = useState({ from: yearStart(), to: todayIso(), kind: '', status: new URLSearchParams(window.location.search).get('status') || '', q: '', page: 1 });
  const q = useDebounced(f.q);
  const { data, error, reload } = useFetch(`/api/accounts/journals${qs({ ...f, q, pageSize: 50 })}`);
  const status = useStatus();
  const [open, setOpen] = useState(null);
  const [editing, setEditing] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value, page: 1 });
  const refresh = () => {
    reload();
    status.reload();
  };
  return (
    <>
      <PageHeader title="Journals" subtitle="Every entry in the books. Bills, payments, expenses and deposits post themselves; anything else is a manual journal, checked and posted by a second admin." actions={<button className="btn" onClick={() => setEditing({})}>New journal</button>} />
      <SyncStatus status={status.data} onSynced={refresh} />
      <Card>
        <div className="filters">
          <SearchField placeholder="Journal no. or details" value={f.q} onChange={(v) => setF({ ...f, q: v, page: 1 })} />
          <Field label="From"><input type="date" value={f.from} onChange={set('from')} /></Field>
          <Field label="To"><input type="date" value={f.to} onChange={set('to')} /></Field>
          <Field label="Kind"><select value={f.kind} onChange={set('kind')}><option value="">All</option>{Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          <Segmented label="Status" value={f.status} onChange={(s) => setF({ ...f, status: s, page: 1 })} options={[{ value: '', label: 'All' }, { value: 'DRAFT', label: 'Drafts', count: status.data?.drafts || undefined }, { value: 'POSTED', label: 'Posted' }]} />
        </div>
        <ErrorNote error={error} />
        {!data ? <Loading /> : (
          <>
            <Table rows={data.rows} onRowClick={(j) => setOpen(j.id)} empty="No journals match." columns={[
              { key: 'date', label: 'Date', render: (j) => date(j.date) },
              { key: 'journalNo', label: 'Journal', render: (j) => j.journalNo || <Badge status="PENDING" label="Draft" /> },
              { key: 'memo', label: 'Details' },
              { key: 'kind', label: 'Kind', render: (j) => KIND_LABEL[j.kind] ?? j.kind },
              { key: 'state', label: '', render: (j) => (j.reversedBy ? <Badge status="REVERSED" label="Reversed" /> : null) },
              { key: 'amount', label: 'Amount', align: 'right', render: (j) => <Money v={j.amount} /> },
            ]} />
            <Pager page={f.page} pageSize={50} total={data.total} onPage={(page) => setF({ ...f, page })} />
          </>
        )}
      </Card>
      {open && <JournalDrawer id={open} onClose={() => setOpen(null)} onEdit={(j) => { setOpen(null); setEditing(j); }} onChanged={refresh} />}
      {editing && <JournalForm journal={editing} onClose={() => setEditing(null)} onSaved={(j) => { setEditing(null); refresh(); setOpen(j.id); }} />}
    </>
  );
}

function JournalDrawer({ id, onClose, onEdit, onChanged }) {
  const { data: j, error, reload } = useFetch(`/api/accounts/journals/${id}`);
  const [reversing, setReversing] = useState(false);
  const act = useSubmit(async (what) => {
    if (what === 'post') await api.post(`/api/accounts/journals/${id}/post`);
    if (what === 'delete') {
      if (!confirm('Delete this draft journal?')) return;
      await api.del(`/api/accounts/journals/${id}`);
      onChanged();
      return onClose();
    }
    await reload();
    onChanged();
  });
  const draft = j?.status === 'DRAFT';
  const reversible = j?.status === 'POSTED' && ['manual', 'opening'].includes(j.kind) && !j.reversedBy;
  return (
    <Drawer title={j ? j.journalNo || 'Draft journal' : 'Journal'} subtitle={j ? `${date(j.date)} · ${KIND_LABEL[j.kind] ?? j.kind}` : ''} onClose={onClose} wide footer={j && (draft || reversible) && (
      <div className="actions">
        {draft && <button className="btn" disabled={act.busy} onClick={() => act.run('post')}>Check and post</button>}
        {draft && <button className="btn btn-ghost" onClick={() => onEdit(j)}>Edit</button>}
        {draft && <button className="btn btn-ghost" disabled={act.busy} onClick={() => act.run('delete')}>Delete draft</button>}
        {reversible && <button className="btn btn-ghost" onClick={() => setReversing(true)}>Reverse…</button>}
      </div>
    )}>
      <ErrorNote error={error || act.error} />
      {!j ? <Loading /> : (
        <>
          <p>{j.memo}</p>
          <p className="muted">
            {j.sourceType && <>Made from {source(j)}. </>}
            {j.createdBy && <>Written by {j.createdBy}. </>}
            {j.postedBy && j.postedBy !== j.createdBy && <>Checked and posted by {j.postedBy}. </>}
            {j.reversalOf && <>Reverses {j.reversalOf.journalNo}. </>}
            {j.reversedBy && <>Reversed by {j.reversedBy.journalNo} on {date(j.reversedBy.date)}.</>}
          </p>
          {draft && <p className="note">A draft is not in the books yet. Another admin checks it and posts it (if you are the only admin, you can post it yourself).</p>}
          <table className="fin-table">
            <thead><tr><th>Account</th><th>Details</th><th className="right">Debit</th><th className="right">Credit</th></tr></thead>
            <tbody>
              {j.lines.map((l) => (
                <tr key={l.id}>
                  <td><Link to={`/accounts/ledger/${l.account.id}`}>{l.account.code} · {l.account.name}</Link></td>
                  <td>{l.memo}</td>
                  <td className="num">{l.debit ? naira(l.debit) : ''}</td>
                  <td className="num">{l.credit ? naira(l.credit) : ''}</td>
                </tr>
              ))}
              <tr className="total"><td colSpan={2}>Total</td><td className="num">{naira(j.amount)}</td><td className="num">{naira(j.lines.reduce((s, l) => s + l.credit, 0))}</td></tr>
            </tbody>
          </table>
        </>
      )}
      {reversing && <ReverseJournal journal={j} onClose={() => setReversing(false)} onDone={() => { setReversing(false); reload(); onChanged(); }} />}
    </Drawer>
  );
}

function ReverseJournal({ journal, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useSubmit(async () => {
    await api.post(`/api/accounts/journals/${journal.id}/reverse`, { reason });
    onDone();
  });
  return (
    <Modal title={`Reverse ${journal.journalNo}?`} onClose={onClose}>
      <form onSubmit={run}>
        <ErrorNote error={error} />
        <p className="muted">A posted journal is never changed or deleted. Reversing posts a new journal with the debits and credits swapped, so the two cancel out. Then write a corrected journal if needed.</p>
        <Field label="Reason"><input value={reason} onChange={(e) => setReason(e.target.value)} required autoFocus /></Field>
        <div className="actions"><button className="btn btn-danger" disabled={busy || !reason.trim()}>Reverse journal</button><button type="button" className="btn btn-ghost" onClick={onClose}>Keep it</button></div>
      </form>
    </Modal>
  );
}

const emptyLine = () => ({ accountId: '', debit: '', credit: '', memo: '' });

/** Write or edit a draft journal. `journal.lines` may be prefilled (e.g. opening balances). */
export function JournalForm({ journal, onClose, onSaved }) {
  const isNew = !journal.id;
  const { data: chart } = useFetch('/api/accounts/chart');
  const accounts = useMemo(() => (chart?.rows ?? []).filter((a) => a.isActive), [chart]);
  const [v, setV] = useState({
    date: journal.date?.slice(0, 10) || todayIso(),
    memo: journal.memo || '',
    kind: journal.kind || 'manual',
    lines: journal.lines?.length
      ? journal.lines.map((l) => ({ accountId: String(l.accountId ?? l.account?.id ?? ''), debit: l.debit ? koboToInput(l.debit) : '', credit: l.credit ? koboToInput(l.credit) : '', memo: l.memo || '' }))
      : [emptyLine(), emptyLine()],
  });
  const setLine = (i, k) => (e) => setV({ ...v, lines: v.lines.map((l, n) => (n === i ? { ...l, [k]: e.target.value, ...(k === 'debit' && e.target.value ? { credit: '' } : {}), ...(k === 'credit' && e.target.value ? { debit: '' } : {}) } : l)) });
  const debit = v.lines.reduce((s, l) => s + (toKobo(l.debit) || 0), 0);
  const credit = v.lines.reduce((s, l) => s + (toKobo(l.credit) || 0), 0);
  const { busy, error, run, setError } = useSubmit(async () => {
    const lines = v.lines.filter((l) => l.accountId && (l.debit || l.credit)).map((l) => ({ accountId: Number(l.accountId), debit: toKobo(l.debit) || 0, credit: toKobo(l.credit) || 0, memo: l.memo || null }));
    if (lines.some((l) => !l.debit && !l.credit)) return setError(new Error('Enter amounts as naira, e.g. 25000'));
    if (debit !== credit) return setError(new Error('Debits and credits must be equal'));
    const body = { date: v.date, memo: v.memo, lines, ...(isNew ? { kind: v.kind } : {}) };
    const saved = isNew ? await api.post('/api/accounts/journals', body) : await api.put(`/api/accounts/journals/${journal.id}`, body);
    onSaved(saved);
  });
  return (
    <Modal title={isNew ? (v.kind === 'opening' ? 'Opening balances journal' : 'New journal') : 'Edit draft journal'} onClose={onClose} wide>
      <form onSubmit={run}>
        <ErrorNote error={error} />
        <div className="form-row">
          <Field label="Date"><input type="date" value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} required /></Field>
          <Field label="Details" className="grow"><input value={v.memo} onChange={(e) => setV({ ...v, memo: e.target.value })} required placeholder="e.g. Paystack payout to the main bank account" /></Field>
        </div>
        {!chart ? <Loading /> : (
          <div className="table-wrap">
            <table className="fin-table journal-lines">
              <thead><tr><th style={{ width: '38%' }}>Account</th><th>Line details</th><th className="right" style={{ width: 130 }}>Debit (₦)</th><th className="right" style={{ width: 130 }}>Credit (₦)</th><th /></tr></thead>
              <tbody>
                {v.lines.map((l, i) => (
                  <tr key={i}>
                    <td><select aria-label={`Account, line ${i + 1}`} value={l.accountId} onChange={setLine(i, 'accountId')}><option value="">Choose…</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}</select></td>
                    <td><input aria-label={`Details, line ${i + 1}`} value={l.memo} onChange={setLine(i, 'memo')} /></td>
                    <td><input aria-label={`Debit, line ${i + 1}`} inputMode="decimal" className="right" value={l.debit} onChange={setLine(i, 'debit')} /></td>
                    <td><input aria-label={`Credit, line ${i + 1}`} inputMode="decimal" className="right" value={l.credit} onChange={setLine(i, 'credit')} /></td>
                    <td>{v.lines.length > 2 && <button type="button" className="btn btn-ghost btn-icon" aria-label={`Remove line ${i + 1}`} onClick={() => setV({ ...v, lines: v.lines.filter((_, n) => n !== i) })}>×</button>}</td>
                  </tr>
                ))}
                <tr className="total">
                  <td colSpan={2}><button type="button" className="link-button" onClick={() => setV({ ...v, lines: [...v.lines, emptyLine()] })}>Add a line</button></td>
                  <td className="num">{naira(debit)}</td>
                  <td className="num">{naira(credit)}</td>
                  <td />
                </tr>
              </tbody>
            </table>
          </div>
        )}
        <p className={debit === credit && debit > 0 ? 'muted' : 'note warn'} style={{ marginTop: 10 }}>
          {debit === credit ? (debit > 0 ? 'Balanced.' : 'Enter the amounts.') : `Out of balance by ${naira(Math.abs(debit - credit))}.`} Saving keeps it as a draft; it reaches the books when it is posted.
        </p>
        <div className="actions"><button className="btn" disabled={busy}>Save draft</button><button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Modal>
  );
}

// ---- Chart of accounts --------------------------------------------------------------------

export function ChartOfAccounts() {
  const { data, error, reload } = useFetch('/api/accounts/chart');
  const [editing, setEditing] = useState(null);
  const groups = Object.keys(TYPE_LABEL).map((type) => ({ type, rows: (data?.rows ?? []).filter((a) => a.type === type) }));
  return (
    <>
      <PageHeader title="Chart of accounts" subtitle="The accounts the books are kept in. Balances include everything posted to date." actions={<button className="btn" onClick={() => setEditing({})}>Add account</button>} />
      <ErrorNote error={error} />
      {!data ? <Loading /> : groups.map((g) => (
        <Card key={g.type} title={`${TYPE_LABEL[g.type]} accounts`}>
          <Table rows={g.rows} onRowClick={setEditing} columns={[
            { key: 'code', label: 'Code' },
            { key: 'name', label: 'Account', render: (a) => <>{a.name}{a.isBank && <> <Badge status="ON_SITE" label="Bank / cash" /></>}{!a.isActive && <> <Badge status="INACTIVE" label="Inactive" /></>}</> },
            { key: 'description', label: 'Notes', render: (a) => a.description || (a.usedByPostings ? <span className="muted">Posted to automatically</span> : '') },
            { key: 'ledger', label: '', render: (a) => (a.lines ? <Link to={`/accounts/ledger/${a.id}`} onClick={(e) => e.stopPropagation()}>Ledger</Link> : '') },
            { key: 'balance', label: 'Balance', align: 'right', render: (a) => <Money v={a.balance} /> },
          ]} />
        </Card>
      ))}
      {editing && <AccountForm account={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
    </>
  );
}

function AccountForm({ account, onClose, onSaved }) {
  const isNew = !account.id;
  const [v, setV] = useState({ code: account.code || '', name: account.name || '', type: account.type || 'EXPENSE', isBank: Boolean(account.isBank), isActive: account.isActive ?? true, description: account.description || '' });
  const { busy, error, run } = useSubmit(async () => {
    const body = { ...v, description: v.description || null };
    if (isNew) {
      delete body.isActive;
      await api.post('/api/accounts/chart', body);
    } else await api.patch(`/api/accounts/chart/${account.id}`, body);
    onSaved();
  });
  const set = (k) => (e) => setV({ ...v, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  return (
    <Modal title={isNew ? 'Add account' : `${account.code} · ${account.name}`} onClose={onClose}>
      <form onSubmit={run}>
        <ErrorNote error={error} />
        <div className="form-row">
          <Field label="Code" hint="3 to 6 digits. 1xxx assets, 2xxx liabilities, 3xxx fund, 4xxx income, 5xxx expenses."><input value={v.code} onChange={set('code')} required inputMode="numeric" /></Field>
          <Field label="Type"><select value={v.type} onChange={set('type')} disabled={!isNew && account.lines > 0}>{Object.entries(TYPE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        </div>
        <Field label="Name"><input value={v.name} onChange={set('name')} required /></Field>
        <Field label="Notes"><input value={v.description} onChange={set('description')} /></Field>
        {v.type === 'ASSET' && <label className="check"><input type="checkbox" checked={v.isBank} onChange={set('isBank')} /> A bank or cash account (money can be paid from it)</label>}
        {!isNew && <label className="check"><input type="checkbox" checked={v.isActive} onChange={set('isActive')} disabled={account.usedByPostings} /> Active{account.usedByPostings ? ' (the app posts to this account, so it stays active)' : ''}</label>}
        <div className="actions"><button className="btn" disabled={busy}>Save</button><button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Modal>
  );
}

// ---- Statements --------------------------------------------------------------------------

export function TrialBalance() {
  const [asOf, setAsOf] = useState(todayIso());
  const url = `/api/accounts/reports/trial-balance${qs({ asOf })}`;
  const { data, error } = useFetch(url);
  return (
    <>
      <PageHeader title="Trial balance" subtitle={`Every account's balance at the end of ${date(asOf)}. Debits must equal credits.`} actions={<StatementActions csv={`${url}&format=csv`} name="trial_balance.csv" />} />
      <Card>
        <div className="filters"><Field label="As at"><input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} /></Field></div>
        <ErrorNote error={error} />
        {!data ? <Loading /> : (
          <>
            {!data.balanced && <p className="note warn">The trial balance does not balance. Please report this.</p>}
            <table className="fin-table">
              <thead><tr><th>Code</th><th>Account</th><th>Type</th><th className="right">Debit</th><th className="right">Credit</th></tr></thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.accountId}>
                    <td>{r.code}</td>
                    <td><Link to={`/accounts/ledger/${r.accountId}?to=${asOf}`}>{r.name}</Link></td>
                    <td>{TYPE_LABEL[r.type]}</td>
                    <td className="num">{r.debit ? naira(r.debit) : ''}</td>
                    <td className="num">{r.credit ? naira(r.credit) : ''}</td>
                  </tr>
                ))}
                <tr className="grand"><td colSpan={3}>Total</td><td className="num">{naira(data.totals.debit)}</td><td className="num">{naira(data.totals.credit)}</td></tr>
              </tbody>
            </table>
          </>
        )}
      </Card>
    </>
  );
}

export function IncomeStatement() {
  const [r, setR] = useState({ from: yearStart(), to: todayIso() });
  const url = `/api/accounts/reports/income-expenditure${qs(r)}`;
  const { data, error } = useFetch(url);
  const section = (title, rows, total, prior) => (
    <>
      <tr className="section"><td colSpan={3}>{title}</td></tr>
      {rows.map((x) => <tr key={x.accountId}><td className="indent"><Link to={`/accounts/ledger/${x.accountId}?from=${r.from}&to=${r.to}`}>{x.name}</Link></td><td className="num">{naira(x.amount)}</td><td className="num muted">{naira(x.prior)}</td></tr>)}
      {!rows.length && <tr><td className="indent muted" colSpan={3}>None</td></tr>}
      <tr className="total"><td>Total {title.toLowerCase()}</td><td className="num">{naira(total)}</td><td className="num muted">{naira(prior)}</td></tr>
    </>
  );
  return (
    <>
      <PageHeader title="Income & expenditure" subtitle={`${date(r.from)} to ${date(r.to)}. Income is counted when it is billed; money paid ahead of bills is not income until it is used.`} actions={<StatementActions csv={`${url}&format=csv`} name="income_expenditure.csv" />} />
      <Card>
        <div className="filters">
          <Field label="From"><input type="date" value={r.from} onChange={(e) => setR({ ...r, from: e.target.value })} /></Field>
          <Field label="To"><input type="date" value={r.to} onChange={(e) => setR({ ...r, to: e.target.value })} /></Field>
        </div>
        <ErrorNote error={error} />
        {!data ? <Loading /> : (
          <>
            <div className="stats">
              <Stat label="Income" value={naira(data.totalIncome)} tone="good" />
              <Stat label="Expenditure" value={naira(data.totalExpenditure)} />
              <Stat label={data.surplus >= 0 ? 'Surplus' : 'Deficit'} value={naira(Math.abs(data.surplus))} tone={data.surplus >= 0 ? 'good' : 'bad'} />
            </div>
            <table className="fin-table">
              <thead><tr><th /><th className="right">This period</th><th className="right">{date(data.priorFrom)} – {date(data.priorTo)}</th></tr></thead>
              <tbody>
                {section('Income', data.income, data.totalIncome, data.prior.totalIncome)}
                {section('Expenditure', data.expenditure, data.totalExpenditure, data.prior.totalExpenditure)}
                <tr className="grand"><td>{data.surplus >= 0 ? 'Surplus' : 'Deficit'} for the period</td><td className="num">{naira(data.surplus)}</td><td className="num muted">{naira(data.prior.surplus)}</td></tr>
              </tbody>
            </table>
          </>
        )}
      </Card>
    </>
  );
}

export function BalanceSheet() {
  const [asOf, setAsOf] = useState(todayIso());
  const url = `/api/accounts/reports/balance-sheet${qs({ asOf })}`;
  const { data, error } = useFetch(url);
  const rows = (list) => list.map((x, i) => <tr key={`${x.name}${i}`}><td className="indent">{x.accountId ? <Link to={`/accounts/ledger/${x.accountId}?to=${asOf}`}>{x.name}</Link> : x.name}</td><td className="num">{naira(x.amount)}</td></tr>);
  return (
    <>
      <PageHeader title="Balance sheet" subtitle={`What the association owns and owes at the end of ${date(asOf)}.`} actions={<StatementActions csv={`${url}&format=csv`} name="balance_sheet.csv" />} />
      <Card>
        <div className="filters"><Field label="As at"><input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} /></Field></div>
        <ErrorNote error={error} />
        {!data ? <Loading /> : (
          <>
            {!data.balanced && <p className="note warn">The balance sheet does not balance. Please report this.</p>}
            <table className="fin-table">
              <tbody>
                <tr className="section"><td colSpan={2}>Assets</td></tr>
                {rows(data.assets)}
                <tr className="total"><td>Total assets</td><td className="num">{naira(data.totalAssets)}</td></tr>
                <tr className="section"><td colSpan={2}>Liabilities</td></tr>
                {rows(data.liabilities)}
                {!data.liabilities.length && <tr><td className="indent muted" colSpan={2}>None</td></tr>}
                <tr className="total"><td>Total liabilities</td><td className="num">{naira(data.totalLiabilities)}</td></tr>
                <tr className="grand"><td>Net assets</td><td className="num">{naira(data.netAssets)}</td></tr>
                <tr className="section"><td colSpan={2}>Accumulated fund</td></tr>
                {rows(data.fund)}
                <tr className="grand"><td>Total fund</td><td className="num">{naira(data.totalFund)}</td></tr>
              </tbody>
            </table>
          </>
        )}
      </Card>
    </>
  );
}

// ---- General ledger / cash book ----------------------------------------------------------------

export function AccountLedger() {
  const { id } = useParams();
  const navigate = useNavigate();
  const params = new URLSearchParams(window.location.search);
  const [r, setR] = useState({ from: params.get('from') || yearStart(), to: params.get('to') || todayIso() });
  const { data: chart } = useFetch('/api/accounts/chart');
  const url = id ? `/api/accounts/ledger/${id}${qs(r)}` : null;
  const { data, error } = useFetch(url);
  const [open, setOpen] = useState(null);
  const banks = (chart?.rows ?? []).filter((a) => a.isBank);
  return (
    <>
      <PageHeader title={data ? `${data.account.code} · ${data.account.name}` : 'General ledger'} subtitle={data?.account.isBank ? 'Cash book: every amount in and out of this account.' : 'Every entry posted to one account, with the running balance.'} actions={url && <StatementActions csv={`${url}&format=csv`} name="ledger.csv" />} />
      <Card>
        <div className="filters">
          <Field label="Account">
            <select value={id || ''} onChange={(e) => navigate(`/accounts/ledger/${e.target.value}`)}>
              <option value="" disabled>Choose an account…</option>
              {banks.length > 0 && <optgroup label="Bank and cash (cash book)">{banks.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}</optgroup>}
              {Object.entries(TYPE_LABEL).map(([type, label]) => <optgroup key={type} label={label}>{(chart?.rows ?? []).filter((a) => a.type === type && !a.isBank).map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}</optgroup>)}
            </select>
          </Field>
          <Field label="From"><input type="date" value={r.from} onChange={(e) => setR({ ...r, from: e.target.value })} /></Field>
          <Field label="To"><input type="date" value={r.to} onChange={(e) => setR({ ...r, to: e.target.value })} /></Field>
        </div>
        <ErrorNote error={error} />
        {!id ? <p className="muted">Choose an account to see its entries.</p> : !data ? <Loading /> : (
          <table className="fin-table">
            <thead><tr><th>Date</th><th>Journal</th><th>Details</th><th className="right">Debit</th><th className="right">Credit</th><th className="right">Balance</th></tr></thead>
            <tbody>
              <tr><td>{date(r.from)}</td><td /><td className="muted">Balance brought forward</td><td /><td /><td className="num">{naira(data.opening)}</td></tr>
              {data.rows.map((l) => (
                <tr key={l.id} className="clickable" onClick={() => setOpen(l.journalId)}>
                  <td>{date(l.date)}</td>
                  <td>{l.journalNo}</td>
                  <td>{l.memo}</td>
                  <td className="num">{l.debit ? naira(l.debit) : ''}</td>
                  <td className="num">{l.credit ? naira(l.credit) : ''}</td>
                  <td className="num">{naira(l.balance)}</td>
                </tr>
              ))}
              <tr className="grand"><td colSpan={3}>Totals and closing balance</td><td className="num">{naira(data.totals.debit)}</td><td className="num">{naira(data.totals.credit)}</td><td className="num">{naira(data.closing)}</td></tr>
            </tbody>
          </table>
        )}
      </Card>
      {open && <JournalDrawer id={open} onClose={() => setOpen(null)} onEdit={() => {}} onChanged={() => {}} />}
    </>
  );
}

// ---- Months, start date and opening balances ------------------------------------------------------

export function AccountsSetup() {
  const [year, setYear] = useState(Number(todayIso().slice(0, 4)));
  const { data, error, reload } = useFetch(`/api/accounts/periods${qs({ year })}`);
  const opening = useFetch('/api/accounts/opening');
  const [reopening, setReopening] = useState(null);
  const [journal, setJournal] = useState(null);
  const [flash, setFlash] = useState(null);
  const close = useSubmit(async (m) => {
    if (!confirm(`Close ${m.name} ${year}? Nothing dated in it can then be added or changed until it is reopened.`)) return;
    await api.post('/api/accounts/periods/close', { year, month: m.month });
    reload();
  });
  const refresh = () => {
    reload();
    opening.reload();
  };
  const thisMonth = todayIso().slice(0, 7);
  return (
    <>
      <PageHeader title="Months & setup" subtitle="Close a month once its figures are final, set when the books start, and enter the opening balances." />
      <SyncStatus status={data?.status} onSynced={refresh} />
      <Card title="Months" actions={<div className="actions"><button className="btn btn-ghost" onClick={() => setYear(year - 1)}>‹ {year - 1}</button><button className="btn btn-ghost" onClick={() => setYear(year + 1)}>{year + 1} ›</button></div>}>
        <ErrorNote error={error || close.error} />
        {!data ? <Loading /> : (
          <Table rows={data.months} rowKey="month" columns={[
            { key: 'name', label: `${year}`, render: (m) => m.name },
            { key: 'journals', label: 'Journals', align: 'right' },
            { key: 'drafts', label: 'Drafts', align: 'right', render: (m) => (m.drafts ? <Badge status="PENDING" label={`${m.drafts} draft`} /> : '') },
            { key: 'state', label: 'Status', render: (m) => (m.closed ? <><Badge status="CLOSED" label="Closed" /> <span className="muted">{m.closedBy} · {date(m.closedAt)}</span></> : <Badge status="ACTIVE" label="Open" />) },
            { key: 'act', label: '', align: 'right', render: (m) => {
              const ym = `${year}-${String(m.month).padStart(2, '0')}`;
              if (m.closed) return <button className="btn btn-ghost" onClick={() => setReopening(m)}>Reopen…</button>;
              return ym < thisMonth ? <button className="btn btn-ghost" disabled={close.busy} onClick={() => close.run(m)}>Close month</button> : null;
            } },
          ]} />
        )}
      </Card>
      <StartDate status={data?.status} onSaved={refresh} />
      <Card title="Opening balances">
        {flash && <p className="note">{flash}</p>}
        {!opening.data ? <Loading /> : (
          <OpeningBalances data={opening.data} onPrepare={setJournal} />
        )}
      </Card>
      {reopening && <ReopenMonth year={year} month={reopening} onClose={() => setReopening(null)} onDone={() => { setReopening(null); reload(); }} />}
      {journal && <JournalForm journal={journal} onClose={() => setJournal(null)} onSaved={(j) => { setJournal(null); refresh(); setFlash(`Draft saved. Open Journals to have another admin check and post it (${date(j.date)}).`); }} />}
    </>
  );
}

function StartDate({ status, onSaved }) {
  const [v, setV] = useState(null);
  const value = v ?? status?.goLiveDate ?? '';
  const { busy, error, run } = useSubmit(async () => {
    await api.put('/api/accounts/settings', { goLiveDate: value });
    setV(null);
    onSaved();
  });
  return (
    <Card title="When the books start">
      <form onSubmit={run} className="filters">
        <Field label="First day of the books" hint="Records dated from this day post themselves. Everything before it comes in through the opening balances."><input type="date" value={value} onChange={(e) => setV(e.target.value)} required /></Field>
        <div><button className="btn btn-ghost" disabled={busy || value === status?.goLiveDate}>Save</button></div>
      </form>
      <ErrorNote error={error} />
    </Card>
  );
}

function OpeningBalances({ data, onPrepare }) {
  const live = data.journals.find((j) => j.status === 'POSTED' && !j.reversedBy);
  const draft = data.journals.find((j) => j.status === 'DRAFT');
  const asAt = addDaysIso(data.goLiveDate, -1);
  const prepare = async () => {
    const chart = await api.get('/api/accounts/chart');
    const byKey = Object.fromEntries(chart.rows.filter((a) => a.key).map((a) => [a.key, a]));
    const lines = [];
    if (data.members > 0) lines.push({ accountId: byKey.members.id, debit: data.members, memo: 'What members owed' });
    if (data.members < 0) lines.push({ accountId: byKey.members.id, credit: -data.members, memo: 'Paid in advance by members' });
    if (data.deposits > 0) lines.push({ accountId: byKey.deposits.id, credit: data.deposits, memo: 'Booking deposits held' });
    lines.push({ accountId: byKey.bank_main.id, debit: 0, memo: 'Bank statement balance' });
    lines.push({ accountId: byKey.cash.id, debit: 0, memo: 'Petty cash counted' });
    lines.push({ accountId: byKey.fund.id, credit: 0, memo: 'Accumulated fund (the balancing figure)' });
    onPrepare({ kind: 'opening', date: asAt, memo: `Opening balances at ${date(asAt)}`, lines });
  };
  return (
    <>
      <p>The balances on {date(asAt)}, the day before the books start. The app works out the first two from its records; bank and cash come from the bank statement and a cash count, and the accumulated fund is the balancing figure.</p>
      <table className="fin-table" style={{ maxWidth: 560 }}>
        <tbody>
          <tr><td>Members owed (less paid in advance)</td><td className="num">{naira(data.members)}</td></tr>
          <tr><td>Booking deposits held for members</td><td className="num">{naira(data.deposits)}</td></tr>
        </tbody>
      </table>
      <div className="actions" style={{ marginTop: 12 }}>
        {live ? <p className="muted">Opening balances are posted ({live.journalNo}). To change them, reverse that journal in Journals and prepare a new one.</p>
          : draft ? <p className="muted">A draft opening balances journal is waiting to be checked and posted in <Link to="/accounts/journals?status=DRAFT">Journals</Link>.</p>
            : <button className="btn" onClick={prepare}>Prepare opening balances journal</button>}
      </div>
    </>
  );
}

function ReopenMonth({ year, month, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useSubmit(async () => {
    await api.post('/api/accounts/periods/reopen', { year, month: month.month, reason });
    onDone();
  });
  return (
    <Modal title={`Reopen ${month.name} ${year}?`} onClose={onClose}>
      <form onSubmit={run}>
        <ErrorNote error={error} />
        <p className="muted">Reopening lets records dated in this month be added or changed again. The reason is kept in the audit log.</p>
        <Field label="Reason"><input value={reason} onChange={(e) => setReason(e.target.value)} required autoFocus /></Field>
        <div className="actions"><button className="btn" disabled={busy || !reason.trim()}>Reopen month</button><button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Modal>
  );
}
