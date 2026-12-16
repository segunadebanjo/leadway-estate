import { Router } from 'express';
import { prisma } from '../db.js';
import { audit } from '../lib/audit.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { addDays, dateOnly, monthName, todayIso, toIso } from '../lib/dates.js';
import { naira, sendCsv } from '../lib/csv.js';
import { parse, paging, pageQuery, z, id, text, isoDate } from '../lib/validate.js';
import { getSetting, saveSetting } from '../services/settings.js';
import { DEBIT_TYPES, POSTING_KEYS, TYPE_LABEL } from '../services/accounts/chart.js';
import { createDraft, deleteDraft, journalInclude, postDraft, reverseManual, updateDraft } from '../services/accounts/journals.js';
import { assertOpen } from '../services/accounts/periods.js';
import { openingSuggestion, syncLedger } from '../services/accounts/sync.js';
import { accountLedger, balanceSheet, incomeExpenditure, trialBalance } from '../services/accounts/reports.js';

// Accounts: chart of accounts, journals, monthly close and the financial statements.
// Mounted behind requireAdmin.
export const router = Router();

const fmt = z.enum(['json', 'csv']).default('json');
const users = async (ids) => {
  const list = [...new Set(ids.filter(Boolean))];
  const rows = list.length ? await prisma.user.findMany({ where: { id: { in: list } }, select: { id: true, firstName: true, lastName: true } }) : [];
  return new Map(rows.map((u) => [u.id, `${u.firstName} ${u.lastName}`]));
};

// ---- Status and keeping the books up to date -------------------------------------

async function status() {
  const [settings, sync, drafts] = await Promise.all([
    getSetting('accounts'),
    prisma.setting.findUnique({ where: { key: 'accountsSync' } }),
    prisma.journal.count({ where: { status: 'DRAFT' } }),
  ]);
  return { goLiveDate: settings.goLiveDate, lastSync: sync?.value ?? null, drafts };
}

router.get('/status', async (_req, res) => res.json(await status()));

router.post('/sync', async (req, res) => {
  const r = await syncLedger();
  if (r.posted || r.reversed) await audit(req, 'accounts.sync', 'Journal', null, { posted: r.posted, reversed: r.reversed, errors: r.errorCount });
  res.json(await status());
});

router.put('/settings', async (req, res) => {
  const body = parse(z.object({ goLiveDate: isoDate }), req.body);
  if (body.goLiveDate.slice(8) !== '01') throw badRequest('Start the accounts on the first day of a month');
  await assertOpen(body.goLiveDate, 'The start date');
  const before = await getSetting('accounts');
  const saved = await saveSetting('accounts', body);
  await audit(req, 'accounts.settings', 'Setting', 'accounts', { from: before.goLiveDate, to: saved.goLiveDate });
  res.json(await status());
});

// ---- Chart of accounts ---------------------------------------------------------

router.get('/chart', async (_req, res) => {
  await syncLedger();
  const [accounts, sums] = await Promise.all([
    prisma.account.findMany({ orderBy: { code: 'asc' } }),
    prisma.journalLine.groupBy({ by: ['accountId'], where: { journal: { status: 'POSTED' } }, _sum: { debit: true, credit: true }, _count: true }),
  ]);
  const by = new Map(sums.map((s) => [s.accountId, s]));
  res.json({
    types: TYPE_LABEL,
    rows: accounts.map((a) => {
      const s = by.get(a.id);
      const d = s?._sum.debit || 0;
      const c = s?._sum.credit || 0;
      return { ...a, balance: DEBIT_TYPES.has(a.type) ? d - c : c - d, lines: s?._count || 0, usedByPostings: POSTING_KEYS.has(a.key) };
    }),
  });
});

const accountBody = z.object({
  code: z.string().trim().regex(/^\d{3,6}$/, 'must be 3 to 6 digits'),
  name: text(120),
  type: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE']),
  isBank: z.boolean().default(false),
  description: z.string().trim().max(300).nullable().optional(),
});

router.post('/chart', async (req, res) => {
  const body = parse(accountBody, req.body);
  if (body.isBank && body.type !== 'ASSET') throw badRequest('Only an asset account can be a bank or cash account');
  if (await prisma.account.findUnique({ where: { code: body.code } })) throw conflict(`Code ${body.code} is already used`);
  const row = await prisma.account.create({ data: { ...body, description: body.description || null } });
  await audit(req, 'account.create', 'Account', row.id, body);
  res.status(201).json(row);
});

router.patch('/chart/:id', async (req, res) => {
  const aId = parse(id, req.params.id);
  const body = parse(accountBody.partial().extend({ isActive: z.boolean().optional() }), req.body);
  const before = await prisma.account.findUnique({ where: { id: aId } });
  if (!before) throw notFound('Account not found');
  const used = await prisma.journalLine.count({ where: { accountId: aId } });
  if (body.type && body.type !== before.type && used) throw conflict('This account already has entries, so its type cannot change. Add a new account instead.');
  const type = body.type ?? before.type;
  if ((body.isBank ?? before.isBank) && type !== 'ASSET') throw badRequest('Only an asset account can be a bank or cash account');
  if (body.isActive === false && POSTING_KEYS.has(before.key)) throw conflict('The app posts to this account automatically, so it cannot be made inactive. You can rename it.');
  if (body.code && body.code !== before.code && (await prisma.account.findUnique({ where: { code: body.code } }))) throw conflict(`Code ${body.code} is already used`);
  const row = await prisma.account.update({ where: { id: aId }, data: { ...body, ...(body.description !== undefined ? { description: body.description || null } : {}) } });
  await audit(req, 'account.update', 'Account', aId, { before: { code: before.code, name: before.name, type: before.type, isActive: before.isActive, isBank: before.isBank }, after: body });
  res.json(row);
});

// ---- Journals -------------------------------------------------------------------

const lineBody = z.object({
  accountId: id,
  debit: z.number().int().min(0).max(100_000_000_000).default(0),
  credit: z.number().int().min(0).max(100_000_000_000).default(0),
  memo: z.string().trim().max(300).nullable().optional(),
});
const journalBody = z.object({ date: isoDate, memo: text(500), lines: z.array(lineBody).min(2).max(100), kind: z.enum(['manual', 'opening']).default('manual') });

router.get('/journals', async (req, res) => {
  const q = parse(pageQuery.extend({
    from: isoDate.optional(), to: isoDate.optional(), q: z.string().trim().max(100).optional(),
    kind: z.enum(['auto', 'manual', 'opening', 'reversal']).optional(), status: z.enum(['DRAFT', 'POSTED']).optional(), accountId: id.optional(),
  }), req.query);
  const where = {
    ...(q.kind ? { kind: q.kind } : {}),
    ...(q.status ? { status: q.status } : {}),
    ...(q.accountId ? { lines: { some: { accountId: q.accountId } } } : {}),
    ...(q.from || q.to ? { date: { ...(q.from ? { gte: dateOnly(q.from) } : {}), ...(q.to ? { lte: dateOnly(q.to) } : {}) } } : {}),
    ...(q.q ? { OR: [{ memo: { contains: q.q, mode: 'insensitive' } }, { journalNo: { contains: q.q, mode: 'insensitive' } }] } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.journal.count({ where }),
    prisma.journal.findMany({ where, include: journalInclude, orderBy: [{ date: 'desc' }, { id: 'desc' }], ...paging(q) }),
  ]);
  const names = await users(rows.flatMap((r) => [r.createdById, r.postedById]));
  res.json({ total, rows: rows.map((r) => withPeople(r, names)) });
});

const withPeople = (j, names) => ({ ...j, createdBy: names.get(j.createdById) ?? null, postedBy: names.get(j.postedById) ?? null, amount: j.lines.reduce((s, l) => s + l.debit, 0) });

router.get('/journals/:id', async (req, res) => {
  const jId = parse(id, req.params.id);
  const j = await prisma.journal.findUnique({ where: { id: jId }, include: journalInclude });
  if (!j) throw notFound('Journal not found');
  res.json(withPeople(j, await users([j.createdById, j.postedById])));
});

router.post('/journals', async (req, res) => {
  const body = parse(journalBody, req.body);
  const j = await createDraft(body, req.user.id);
  await audit(req, 'journal.draft', 'Journal', j.id, { date: body.date, memo: body.memo, kind: body.kind, lines: body.lines });
  res.status(201).json(j);
});

router.put('/journals/:id', async (req, res) => {
  const jId = parse(id, req.params.id);
  const body = parse(journalBody.omit({ kind: true }), req.body);
  const j = await updateDraft(jId, body, req.user.id);
  await audit(req, 'journal.update', 'Journal', jId, { date: body.date, memo: body.memo, lines: body.lines });
  res.json(j);
});

router.delete('/journals/:id', async (req, res) => {
  const jId = parse(id, req.params.id);
  await deleteDraft(jId);
  await audit(req, 'journal.delete_draft', 'Journal', jId);
  res.json({ ok: true });
});

router.post('/journals/:id/post', async (req, res) => {
  const jId = parse(id, req.params.id);
  const j = await postDraft(jId, req.user.id);
  await audit(req, 'journal.post', 'Journal', jId, { journalNo: j.journalNo });
  res.json(j);
});

router.post('/journals/:id/reverse', async (req, res) => {
  const jId = parse(id, req.params.id);
  const { reason } = parse(z.object({ reason: text(300) }), req.body);
  const r = await reverseManual(jId, reason, req.user.id);
  await audit(req, 'journal.reverse', 'Journal', jId, { reason, reversal: r.journalNo });
  res.json(r);
});

// Balances the app can work out for the opening balances journal.
router.get('/opening', async (_req, res) => {
  const [suggestion, journals] = await Promise.all([
    openingSuggestion(),
    prisma.journal.findMany({ where: { kind: 'opening' }, include: journalInclude, orderBy: { id: 'desc' } }),
  ]);
  res.json({ ...suggestion, journals });
});

// ---- Months (closing the books) ---------------------------------------------------

router.get('/periods', async (req, res) => {
  const { year } = parse(z.object({ year: z.coerce.number().int().min(2000).max(2100).default(Number(todayIso().slice(0, 4))) }), req.query);
  const [closed, drafts, counts] = await Promise.all([
    prisma.accountingPeriod.findMany({ where: { year } }),
    prisma.journal.findMany({ where: { status: 'DRAFT', date: { gte: dateOnly(`${year}-01-01`), lte: dateOnly(`${year}-12-31`) } }, select: { date: true } }),
    prisma.journal.findMany({ where: { status: 'POSTED', date: { gte: dateOnly(`${year}-01-01`), lte: dateOnly(`${year}-12-31`) } }, select: { date: true } }),
  ]);
  const names = await users(closed.map((c) => c.closedById));
  const month = (d) => Number(toIso(d).slice(5, 7));
  res.json({
    year,
    status: await status(),
    months: Array.from({ length: 12 }, (_, k) => {
      const m = k + 1;
      const c = closed.find((p) => p.month === m);
      return { month: m, name: monthName(m), closed: Boolean(c), closedAt: c?.closedAt ?? null, closedBy: c ? names.get(c.closedById) ?? null : null, drafts: drafts.filter((d) => month(d.date) === m).length, journals: counts.filter((d) => month(d.date) === m).length };
    }),
  });
});

const ymBody = z.object({ year: z.number().int().min(2000).max(2100), month: z.number().int().min(1).max(12) });

router.post('/periods/close', async (req, res) => {
  const { year, month } = parse(ymBody, req.body);
  const first = `${year}-${String(month).padStart(2, '0')}-01`;
  const last = addDays(`${month === 12 ? year + 1 : year}-${String(month === 12 ? 1 : month + 1).padStart(2, '0')}-01`, -1);
  if (last >= todayIso()) throw badRequest(`${monthName(month)} ${year} hasn't ended yet`);
  if (await prisma.accountingPeriod.findUnique({ where: { year_month: { year, month } } })) throw conflict(`${monthName(month)} ${year} is already closed`);
  // Post everything for the month first, so nothing dated in it is left waiting.
  const sync = await syncLedger();
  if (sync.errorCount) throw conflict(`${sync.errorCount} record(s) could not be posted (see Accounts › Months). Fix them before closing.`);
  const drafts = await prisma.journal.count({ where: { status: 'DRAFT', date: { gte: dateOnly(first), lte: dateOnly(last) } } });
  if (drafts) throw conflict(`${drafts} draft journal(s) are dated in ${monthName(month)} ${year}. Post or delete them first.`);
  const row = await prisma.accountingPeriod.create({ data: { year, month, closedById: req.user.id } });
  await audit(req, 'period.close', 'AccountingPeriod', row.id, { year, month });
  res.status(201).json(row);
});

router.post('/periods/reopen', async (req, res) => {
  const body = parse(ymBody.extend({ reason: text(300) }), req.body);
  const row = await prisma.accountingPeriod.findUnique({ where: { year_month: { year: body.year, month: body.month } } });
  if (!row) throw conflict(`${monthName(body.month)} ${body.year} is not closed`);
  await prisma.accountingPeriod.delete({ where: { id: row.id } });
  await audit(req, 'period.reopen', 'AccountingPeriod', row.id, body);
  res.json({ ok: true });
});

// ---- Statements ------------------------------------------------------------------

const asOfQuery = z.object({ asOf: isoDate.default(() => todayIso()), format: fmt });

router.get('/reports/trial-balance', async (req, res) => {
  const q = parse(asOfQuery, req.query);
  await syncLedger();
  const tb = await trialBalance(q.asOf);
  if (q.format === 'csv') {
    return sendCsv(res, `trial_balance_${q.asOf}.csv`, [
      { key: 'code', label: 'Code' }, { key: 'name', label: 'Account' }, { key: 'type', label: 'Type', map: (r) => TYPE_LABEL[r.type] ?? '' },
      { key: 'debit', label: 'Debit (NGN)', map: (r) => (r.debit ? naira(r.debit) : '') }, { key: 'credit', label: 'Credit (NGN)', map: (r) => (r.credit ? naira(r.credit) : '') },
    ], [...tb.rows, { code: '', name: 'Total', type: null, debit: tb.totals.debit, credit: tb.totals.credit }]);
  }
  res.json(tb);
});

router.get('/reports/income-expenditure', async (req, res) => {
  const today = todayIso();
  const q = parse(z.object({ from: isoDate.default(`${today.slice(0, 4)}-01-01`), to: isoDate.default(today), format: fmt }), req.query);
  if (q.from > q.to) throw badRequest('The start date must be on or before the end date');
  await syncLedger();
  const r = await incomeExpenditure(q.from, q.to);
  if (q.format === 'csv') {
    const rows = [
      ...r.income.map((x) => ({ section: 'Income', ...x })), { section: 'Income', name: 'Total income', amount: r.totalIncome, prior: r.prior.totalIncome },
      ...r.expenditure.map((x) => ({ section: 'Expenditure', ...x })), { section: 'Expenditure', name: 'Total expenditure', amount: r.totalExpenditure, prior: r.prior.totalExpenditure },
      { section: 'Result', name: r.surplus >= 0 ? 'Surplus' : 'Deficit', amount: r.surplus, prior: r.prior.surplus },
    ];
    return sendCsv(res, `income_expenditure_${q.from}_${q.to}.csv`, [
      { key: 'section', label: 'Section' }, { key: 'code', label: 'Code' }, { key: 'name', label: 'Item' },
      { key: 'amount', label: `${q.from} to ${q.to} (NGN)`, map: (x) => naira(x.amount) }, { key: 'prior', label: `${r.priorFrom} to ${r.priorTo} (NGN)`, map: (x) => naira(x.prior) },
    ], rows);
  }
  res.json(r);
});

router.get('/reports/balance-sheet', async (req, res) => {
  const q = parse(asOfQuery, req.query);
  await syncLedger();
  const r = await balanceSheet(q.asOf);
  if (q.format === 'csv') {
    const rows = [
      ...r.assets.map((x) => ({ section: 'Assets', ...x })), { section: 'Assets', name: 'Total assets', amount: r.totalAssets },
      ...r.liabilities.map((x) => ({ section: 'Liabilities', ...x })), { section: 'Liabilities', name: 'Total liabilities', amount: r.totalLiabilities },
      { section: 'Net assets', name: 'Net assets', amount: r.netAssets },
      ...r.fund.map((x) => ({ section: 'Accumulated fund', ...x })), { section: 'Accumulated fund', name: 'Total fund', amount: r.totalFund },
    ];
    return sendCsv(res, `balance_sheet_${q.asOf}.csv`, [
      { key: 'section', label: 'Section' }, { key: 'code', label: 'Code' }, { key: 'name', label: 'Item' }, { key: 'amount', label: 'Amount (NGN)', map: (x) => naira(x.amount) },
    ], rows);
  }
  res.json(r);
});

router.get('/ledger/:id', async (req, res) => {
  const aId = parse(id, req.params.id);
  const today = todayIso();
  const q = parse(z.object({ from: isoDate.default(`${today.slice(0, 4)}-01-01`), to: isoDate.default(today), format: fmt }), req.query);
  await syncLedger();
  const r = await accountLedger(aId, q.from, q.to);
  if (!r) throw notFound('Account not found');
  if (q.format === 'csv') {
    const rows = [{ date: null, journalNo: '', memo: 'Opening balance', debit: 0, credit: 0, balance: r.opening }, ...r.rows];
    return sendCsv(res, `ledger_${r.account.code}_${q.from}_${q.to}.csv`, [
      { key: 'date', label: 'Date', map: (x) => (x.date ? toIso(x.date) : q.from) }, { key: 'journalNo', label: 'Journal' }, { key: 'memo', label: 'Details' },
      { key: 'debit', label: 'Debit (NGN)', map: (x) => (x.debit ? naira(x.debit) : '') }, { key: 'credit', label: 'Credit (NGN)', map: (x) => (x.credit ? naira(x.credit) : '') },
      { key: 'balance', label: 'Balance (NGN)', map: (x) => naira(x.balance) },
    ], rows);
  }
  res.json(r);
});

