import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, qs } from '../../api.js';
import { Badge, Card, ErrorNote, Field, Loading, Modal, Money, PageHeader, Pager, SearchField, Segmented, Table, useDebounced, useFetch, useSubmit } from '../../components/ui.jsx';
import { ImportDialog } from '../../components/ImportDialog.jsx';
import { date, fullName, koboToInput, naira, toKobo, todayIso } from '../../format.js';

export default function Expenses() {
  const [f, setF] = useState({ from: `${todayIso().slice(0, 7)}-01`, to: todayIso(), accountId: '', status: 'active', q: '', page: 1 });
  const q = useDebounced(f.q);
  const { data, error, reload } = useFetch(`/api/admin/expenses${qs({ ...f, q, pageSize: 50 })}`);
  const [importing, setImporting] = useState(false);
  const [editing, setEditing] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value, page: 1 });
  return (
    <>
      <PageHeader title="Expenses" subtitle="What the association spends. Each expense is posted to its expense account and to the bank or cash account it was paid from." actions={<>
        <button className="btn btn-ghost" onClick={() => setImporting(true)}>Upload expenses</button>
        <button className="btn" onClick={() => setEditing({})}>Record expense</button>
      </>} />
      <Card>
        <div className="filters">
          <SearchField placeholder="Description, payee, reference, amount" value={f.q} onChange={(v) => setF({ ...f, q: v, page: 1 })} />
          <Field label="From"><input type="date" value={f.from} onChange={set('from')} /></Field>
          <Field label="To"><input type="date" value={f.to} onChange={set('to')} /></Field>
          <Field label="Account"><select value={f.accountId} onChange={set('accountId')}><option value="">All</option>{data?.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
          <Segmented label="Show" value={f.status} onChange={(status) => setF({ ...f, status, page: 1 })} options={[{ value: 'active', label: 'Current' }, { value: 'cancelled', label: 'Cancelled' }, { value: 'all', label: 'All' }]} />
        </div>
        <ErrorNote error={error} />
        {!data ? <Loading /> : (
          <>
            <Table rows={data.rows} onRowClick={setEditing} empty="No expenses in this period." columns={[
              { key: 'date', label: 'Date', render: (e) => date(e.date) },
              { key: 'category', label: 'Account', render: (e) => e.account?.name ?? e.category },
              { key: 'description', label: 'Description', render: (e) => <>{e.description}{e.voidedAt && <> <Badge status="CANCELLED" label="Cancelled" /></>}</> },
              { key: 'payee', label: 'Payee' },
              { key: 'paidFrom', label: 'Paid from', render: (e) => e.paidFrom?.name ?? '' },
              { key: 'reference', label: 'Reference' },
              { key: 'receipt', label: 'Receipt', render: (e) => (e.hasReceipt ? <a href={`/api/admin/expenses/${e.id}/receipt`} target="_blank" rel="noreferrer" onClick={(ev) => ev.stopPropagation()}>View</a> : '') },
              { key: 'amount', label: 'Amount', align: 'right', render: (e) => <Money v={e.amount} className={e.voidedAt ? 'struck' : ''} /> },
            ]} footer={<tr><td colSpan={7}>Total{f.status !== 'active' ? ' (cancelled expenses not counted)' : ''}</td><td className="right"><Money v={data.totals.amount} /></td></tr>} />
            <Pager page={f.page} pageSize={50} total={data.total} onPage={(page) => setF({ ...f, page })} />
          </>
        )}
      </Card>
      {importing && (
        <ImportDialog
          title="Upload expenses"
          noun={['expense', 'expenses']}
          templateUrl="/api/admin/expenses/import/template"
          templateName="expenses_upload_template.xlsx"
          uploadUrl="/api/admin/expenses/import"
          intro="Record many expenses at once, for example last year's spending from your cash book. The Category column must name an expense account in the chart of accounts. They are treated as paid from the main bank account."
          summary={(p) => (p.ready.length ? ` (${naira(p.amount)} in total)` : '')}
          columns={[
            { key: 'date', label: 'Date' },
            { key: 'category', label: 'Category' },
            { key: 'description', label: 'Description' },
            { key: 'payee', label: 'Payee' },
            { key: 'reference', label: 'Reference' },
            { key: 'amount', label: 'Amount', align: 'right', render: (r) => <Money v={r.amount} /> },
          ]}
          onClose={() => setImporting(false)}
          onImported={reload}
        />
      )}
      {editing && data && <ExpenseForm expense={editing} accounts={data.accounts} banks={data.banks} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
    </>
  );
}

function ExpenseForm({ expense, accounts, banks, onClose, onSaved }) {
  const isNew = !expense.id;
  const cancelled = Boolean(expense.voidedAt);
  const mainBank = banks.find((b) => b.key === 'bank_main') ?? banks[0];
  const [v, setV] = useState({
    date: expense.date?.slice(0, 10) || todayIso(),
    accountId: String(expense.accountId ?? accounts[0]?.id ?? ''),
    paidFromId: String(expense.paidFromId ?? mainBank?.id ?? ''),
    description: expense.description || '',
    payee: expense.payee || '',
    amount: expense.amount ? koboToInput(expense.amount) : '',
    reference: expense.reference || '',
  });
  const [file, setFile] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const { busy, error, run, setError } = useSubmit(async () => {
    const amount = toKobo(v.amount);
    if (!amount) return setError(new Error('Enter a valid amount'));
    const body = { ...v, accountId: Number(v.accountId), paidFromId: Number(v.paidFromId), amount, payee: v.payee || null, reference: v.reference || null };
    const saved = isNew ? await api.post('/api/admin/expenses', body) : await api.patch(`/api/admin/expenses/${expense.id}`, body);
    if (file) {
      const form = new FormData();
      form.append('receipt', file);
      await api.upload(`/api/admin/expenses/${saved.id}/receipt`, form);
    }
    onSaved();
  });
  if (cancelling) return <CancelExpense expense={expense} onClose={() => setCancelling(false)} onDone={onSaved} />;
  return (
    <Modal title={isNew ? 'Record expense' : cancelled ? 'Cancelled expense' : 'Edit expense'} onClose={onClose}>
      <form onSubmit={run}>
        <ErrorNote error={error} />
        {cancelled && <p className="note">Cancelled on {date(expense.voidedAt)}: {expense.voidReason}. Its entry in the books was reversed.</p>}
        <fieldset disabled={cancelled} className="plain">
          <div className="form-row">
            <Field label="Date"><input type="date" value={v.date} onChange={set('date')} required /></Field>
            <Field label="Amount (₦)"><input inputMode="decimal" value={v.amount} onChange={set('amount')} required /></Field>
          </div>
          <div className="form-row">
            <Field label="Expense account" hint={<>Add accounts in <Link to="/accounts/chart">Chart of accounts</Link>.</>}>
              <select value={v.accountId} onChange={set('accountId')} required>{accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}</select>
            </Field>
            <Field label="Paid from"><select value={v.paidFromId} onChange={set('paidFromId')} required>{banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
          </div>
          <Field label="Description"><input value={v.description} onChange={set('description')} required /></Field>
          <div className="form-row">
            <Field label="Payee / supplier"><input value={v.payee} onChange={set('payee')} /></Field>
            <Field label="Reference / voucher no."><input value={v.reference} onChange={set('reference')} /></Field>
          </div>
          <Field label="Receipt or invoice" hint={expense.hasReceipt ? 'A receipt is attached. Choosing a file replaces it.' : 'A photo (JPEG, PNG, WebP) or PDF, up to 5 MB.'}>
            <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </Field>
        </fieldset>
        <div className="actions">
          {!cancelled && <button className="btn" disabled={busy}>Save</button>}
          {expense.hasReceipt && <a className="btn btn-ghost" href={`/api/admin/expenses/${expense.id}/receipt`} target="_blank" rel="noreferrer">View receipt</a>}
          {!isNew && !cancelled && <button type="button" className="btn btn-ghost" onClick={() => setCancelling(true)}>Cancel expense…</button>}
        </div>
      </form>
    </Modal>
  );
}

function CancelExpense({ expense, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useSubmit(async () => {
    await api.post(`/api/admin/expenses/${expense.id}/void`, { reason });
    onDone();
  });
  return (
    <Modal title="Cancel this expense?" onClose={onClose}>
      <form onSubmit={run}>
        <ErrorNote error={error} />
        <p>{expense.description} · {naira(expense.amount)} on {date(expense.date)}, recorded by {fullName(expense.recordedBy)}.</p>
        <p className="muted">The expense stays on record, marked cancelled, and its entry in the books is reversed. Expenses are not deleted.</p>
        <Field label="Reason"><input value={reason} onChange={(e) => setReason(e.target.value)} required autoFocus placeholder="e.g. Entered twice" /></Field>
        <div className="actions">
          <button className="btn btn-danger" disabled={busy || !reason.trim()}>Cancel expense</button>
          <button type="button" className="btn btn-ghost" onClick={onClose}>Keep it</button>
        </div>
      </form>
    </Modal>
  );
}
