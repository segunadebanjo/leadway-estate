import { Router } from 'express';
import { prisma } from '../db.js';
import { audit } from '../lib/audit.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import multer from 'multer';
import { detectImage } from './workOrders.js';
import { assertOpen, openChecker } from '../services/accounts/periods.js';
import { asDate, asKobo, asText, isBlank, readSheet, sendXlsx, sheetUpload, templateBuffer } from '../lib/sheet.js';
import { memberSearch } from './residents.js';
import { dateOnly, toIso, todayIso } from '../lib/dates.js';
import { parse, paging, pageQuery, z, id, kobo, text, optionalText, isoDate } from '../lib/validate.js';
import { sendEmail } from '../lib/messaging.js';
import { config } from '../config.js';
import { removeSampleData, sampleDataSummary } from '../services/sampleData.js';
import { memberRole } from '../lib/roles.js';
import { sealPending, verifyChain } from '../services/auditChain.js';

// Admin: dashboard, service requests, expenses, audit log.
export const router = Router();

// ---- Dashboard -------------------------------------------------------------

router.get('/dashboard', async (_req, res) => {
  const today = todayIso();
  const monthStart = dateOnly(`${today.slice(0, 7)}-01`);
  const todayDate = dateOnly(today);
  const notCredit = { status: 'COMPLETED', method: { not: 'ACCOUNT_CREDIT' } };
  const [residents, owners, inactive, billedMonth, collectedMonth, open, overdue, expensesMonth, lowStock, openRequests, onsite, recentPayments, collectedYear] =
    await Promise.all([
      prisma.user.count({ where: { role: memberRole, isActive: true } }),
      prisma.user.count({ where: { role: memberRole, isActive: true, occupancyType: 'OWNER' } }),
      prisma.user.count({ where: { role: memberRole, isActive: false } }),
      prisma.invoice.aggregate({ where: { status: { not: 'VOID' }, createdAt: { gte: monthStart } }, _sum: { amount: true } }),
      prisma.payment.aggregate({ where: { ...notCredit, paidAt: { gte: monthStart } }, _sum: { amount: true }, _count: true }),
      prisma.invoice.aggregate({ where: { status: { in: ['UNPAID', 'PARTIAL'] } }, _sum: { amount: true, amountPaid: true }, _count: true }),
      prisma.invoice.aggregate({ where: { status: { in: ['UNPAID', 'PARTIAL'] }, dueDate: { lt: todayDate } }, _sum: { amount: true, amountPaid: true }, _count: true }),
      prisma.expense.aggregate({ where: { date: { gte: monthStart }, voidedAt: null }, _sum: { amount: true } }),
      prisma.$queryRaw`SELECT count(*)::int AS n FROM "Asset" WHERE "isActive" AND "category" = 'CONSUMABLE' AND "quantity" <= "minQuantity"`,
      prisma.serviceRequest.count({ where: { status: { in: ['OPEN', 'IN_PROGRESS'] } } }),
      prisma.visitorPass.count({ where: { status: 'CHECKED_IN' } }),
      prisma.payment.findMany({
        where: { status: 'COMPLETED' },
        orderBy: { createdAt: 'desc' },
        take: 8,
        include: { user: { select: { firstName: true, lastName: true, membershipId: true } } },
      }),
      prisma.payment.aggregate({ where: { ...notCredit, paidAt: { gte: dateOnly(`${today.slice(0, 4)}-01-01`) } }, _sum: { amount: true } }),
    ]);
  const creditHeld = await prisma.user.aggregate({ where: { role: memberRole }, _sum: { creditBalance: true } });
  const debtors = await prisma.invoice.groupBy({ by: ['userId'], where: { status: { in: ['UNPAID', 'PARTIAL'] }, dueDate: { lt: todayDate } } });
  res.json({
    residents: { active: residents, owners, tenants: residents - owners, inactive },
    month: {
      billed: billedMonth._sum.amount || 0,
      collected: collectedMonth._sum.amount || 0,
      payments: collectedMonth._count,
      expenses: expensesMonth._sum.amount || 0,
    },
    yearCollected: collectedYear._sum.amount || 0,
    outstanding: { amount: (open._sum.amount || 0) - (open._sum.amountPaid || 0), invoices: open._count },
    overdue: { amount: (overdue._sum.amount || 0) - (overdue._sum.amountPaid || 0), invoices: overdue._count, members: debtors.length },
    creditHeld: creditHeld._sum.creditBalance || 0,
    lowStock: lowStock[0]?.n || 0,
    openRequests,
    visitorsOnSite: onsite,
    recentPayments,
  });
});

// ---- Service requests ------------------------------------------------------

router.get('/requests', async (req, res) => {
  const q = parse(pageQuery.extend({ status: z.enum(['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED', 'ACTIVE']).optional(), q: z.string().trim().max(100).optional() }), req.query);
  const where = q.status === 'ACTIVE' ? { status: { in: ['OPEN', 'IN_PROGRESS'] } } : q.status ? { status: q.status } : {};
  if (q.q) {
    where.OR = [
      { title: { contains: q.q, mode: 'insensitive' } },
      { description: { contains: q.q, mode: 'insensitive' } },
      { category: { contains: q.q, mode: 'insensitive' } },
      { user: memberSearch(q.q) },
    ];
  }
  const [total, rows] = await Promise.all([
    prisma.serviceRequest.count({ where }),
    prisma.serviceRequest.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }],
      include: { user: { select: { id: true, membershipId: true, firstName: true, lastName: true, plotNumber: true, street: true, phone: true } } },
      ...paging(q),
    }),
  ]);
  res.json({ total, rows });
});

router.patch('/requests/:id', async (req, res) => {
  const rId = parse(id, req.params.id);
  const body = parse(z.object({ status: z.enum(['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED']), adminNote: optionalText(2000) }), req.body);
  const before = await prisma.serviceRequest.findUnique({ where: { id: rId }, include: { user: true } });
  if (!before) throw notFound('Request not found');
  const row = await prisma.serviceRequest.update({
    where: { id: rId },
    data: { status: body.status, adminNote: body.adminNote ?? before.adminNote, resolvedAt: body.status === 'RESOLVED' ? new Date() : before.resolvedAt },
  });
  if (before.status !== body.status || (body.adminNote && body.adminNote !== before.adminNote)) {
    const label = body.status.replace('_', ' ').toLowerCase();
    await prisma.notification.create({
      data: { userId: before.userId, title: `Your request "${before.title}" is ${label}`, body: body.adminNote || 'The estate office has updated your request.', link: '/requests' },
    });
    if (body.status === 'RESOLVED') {
      await sendEmail({
        to: before.user.email,
        subject: `${config.estateName}: request resolved – ${before.title}`,
        text: `Dear ${before.user.firstName},\n\nYour request "${before.title}" has been marked resolved.\n${body.adminNote ? `\nNote from the office: ${body.adminNote}\n` : ''}\n${config.estateName}`,
      });
    }
  }
  await audit(req, 'request.update', 'ServiceRequest', rId, { from: before.status, to: body.status });
  res.json(row);
});

// ---- Expenses (association spending) ---------------------------------------
// Each expense is charged to an expense account and paid from a bank or cash account
// (the books follow automatically). Expenses are cancelled with a reason, never deleted,
// and nothing can be dated in a closed month.

const nameKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Active expense accounts and bank/cash accounts, for the form and for checking. */
export async function expenseChoices() {
  const [accounts, banks] = await Promise.all([
    prisma.account.findMany({ where: { type: 'EXPENSE', isActive: true }, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true, key: true } }),
    prisma.account.findMany({ where: { isBank: true, isActive: true }, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true, key: true } }),
  ]);
  return { accounts, banks };
}

// Older screens and spreadsheets send a category name; newer ones send the account id.
const expenseBody = z.object({
  date: isoDate,
  accountId: id.optional(),
  category: z.string().trim().max(120).optional(),
  paidFromId: id.optional(),
  description: text(300),
  payee: optionalText(120),
  amount: kobo,
  reference: optionalText(100),
});

/** Turns the body's account choice into { accountId, paidFromId, category }, or throws 400. */
async function expenseAccounts(body, current = null) {
  const { accounts, banks } = await expenseChoices();
  let account = null;
  if (body.accountId) account = accounts.find((a) => a.id === body.accountId);
  else if (body.category) account = accounts.find((a) => nameKey(a.name) === nameKey(body.category));
  else if (current) account = { id: current.accountId, name: current.category };
  if (!account) throw badRequest(body.category ? `"${body.category}" is not an active expense account. Choose one from the list, or add it in Chart of accounts.` : 'Choose the expense account');
  const paidFromId = body.paidFromId ?? current?.paidFromId ?? banks.find((b) => b.key === 'bank_main')?.id ?? null;
  if (body.paidFromId && !banks.some((b) => b.id === body.paidFromId)) throw badRequest('Choose the bank or cash account it was paid from');
  return { accountId: account.id, category: account.name, paidFromId };
}

const expenseInclude = {
  recordedBy: { select: { firstName: true, lastName: true } },
  account: { select: { id: true, code: true, name: true } },
  paidFrom: { select: { id: true, code: true, name: true } },
};
// Never send the receipt file in lists.
const expenseOmit = { receiptContent: true };

router.get('/expenses', async (req, res) => {
  const q = parse(pageQuery.extend({ from: isoDate.optional(), to: isoDate.optional(), category: z.string().max(120).optional(), accountId: id.optional(), status: z.enum(['active', 'cancelled', 'all']).default('active'), q: z.string().trim().max(100).optional() }), req.query);
  const where = {
    ...(q.accountId ? { accountId: q.accountId } : q.category ? { category: q.category } : {}),
    ...(q.status === 'active' ? { voidedAt: null } : q.status === 'cancelled' ? { voidedAt: { not: null } } : {}),
  };
  if (q.q) {
    where.OR = ['description', 'payee', 'reference', 'category'].map((k) => ({ [k]: { contains: q.q, mode: 'insensitive' } }));
    const amount = asKobo(q.q);
    if (amount) where.OR.push({ amount });
  }
  if (q.from || q.to) where.date = { ...(q.from ? { gte: dateOnly(q.from) } : {}), ...(q.to ? { lte: dateOnly(q.to) } : {}) };
  const [total, rows, sums, choices] = await Promise.all([
    prisma.expense.count({ where }),
    prisma.expense.findMany({ where, orderBy: [{ date: 'desc' }, { id: 'desc' }], include: expenseInclude, omit: expenseOmit, ...paging(q) }),
    prisma.expense.aggregate({ where: { ...where, voidedAt: null }, _sum: { amount: true } }),
    expenseChoices(),
  ]);
  res.json({
    total,
    rows: rows.map((r) => ({ ...r, hasReceipt: Boolean(r.receiptName) })),
    totals: { amount: sums._sum.amount || 0 },
    categories: choices.accounts.map((a) => a.name),
    ...choices,
  });
});

router.post('/expenses', async (req, res) => {
  const body = parse(expenseBody, req.body);
  await assertOpen(body.date, 'This expense');
  const accounts = await expenseAccounts(body);
  const { accountId: _a, category: _c, paidFromId: _p, ...rest } = body;
  const row = await prisma.expense.create({ data: { ...rest, ...accounts, date: dateOnly(body.date), recordedById: req.user.id }, omit: expenseOmit });
  await audit(req, 'expense.create', 'Expense', row.id, { ...rest, ...accounts });
  res.status(201).json(row);
});

router.patch('/expenses/:id', async (req, res) => {
  const eId = parse(id, req.params.id);
  const body = parse(expenseBody.partial(), req.body);
  const before = await prisma.expense.findUnique({ where: { id: eId }, omit: expenseOmit });
  if (!before) throw notFound('Expense not found');
  if (before.voidedAt) throw conflict('This expense was cancelled and cannot be changed');
  await assertOpen(toIso(before.date), 'This expense');
  if (body.date) await assertOpen(body.date, 'The new date');
  const accounts = body.accountId || body.category || body.paidFromId ? await expenseAccounts(body, before) : {};
  const { accountId: _a, category: _c, paidFromId: _p, ...rest } = body;
  const row = await prisma.expense.update({ where: { id: eId }, data: { ...rest, ...accounts, ...(body.date ? { date: dateOnly(body.date) } : {}) }, omit: expenseOmit });
  await audit(req, 'expense.update', 'Expense', eId, { before: { amount: before.amount, date: before.date, category: before.category, paidFromId: before.paidFromId }, after: { ...rest, ...accounts } });
  res.json(row);
});

// Cancel an expense entered in error. It stays on file (marked cancelled) and the books reverse it.
router.post('/expenses/:id/void', async (req, res) => {
  const eId = parse(id, req.params.id);
  const { reason } = parse(z.object({ reason: text(300) }), req.body);
  const before = await prisma.expense.findUnique({ where: { id: eId }, omit: expenseOmit });
  if (!before) throw notFound('Expense not found');
  if (before.voidedAt) throw conflict('This expense is already cancelled');
  await assertOpen(toIso(before.date), 'This expense');
  const row = await prisma.expense.update({ where: { id: eId }, data: { voidedAt: new Date(), voidReason: reason, voidedById: req.user.id }, omit: expenseOmit });
  await audit(req, 'expense.void', 'Expense', eId, { reason, amount: before.amount, date: before.date, category: before.category });
  res.json(row);
});

router.delete('/expenses/:id', () => {
  throw conflict('Expenses are cancelled with a reason, not deleted, so the books keep a record. Use Cancel.');
});

// A photo or PDF of the receipt or invoice (one per expense; uploading again replaces it).
const MAX_RECEIPT = 5 * 1024 * 1024;
const receiptUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_RECEIPT, files: 1 } });
const receiptType = (buf) => detectImage(buf) ?? (buf?.subarray(0, 5).toString('latin1') === '%PDF-' ? 'application/pdf' : null);

router.post('/expenses/:id/receipt', receiptUpload.single('receipt'), async (req, res) => {
  const eId = parse(id, req.params.id);
  const before = await prisma.expense.findUnique({ where: { id: eId }, select: { id: true, receiptName: true } });
  if (!before) throw notFound('Expense not found');
  if (!req.file) throw badRequest('Choose a photo or PDF of the receipt');
  const mime = receiptType(req.file.buffer);
  if (!mime) throw badRequest(`${req.file.originalname} is not a JPEG, PNG, WebP photo or a PDF`);
  await prisma.expense.update({ where: { id: eId }, data: { receiptName: req.file.originalname.slice(0, 200), receiptMime: mime, receiptContent: req.file.buffer } });
  await audit(req, 'expense.receipt', 'Expense', eId, { file: req.file.originalname, replaced: before.receiptName });
  res.status(201).json({ receiptName: req.file.originalname });
});

router.get('/expenses/:id/receipt', async (req, res) => {
  const eId = parse(id, req.params.id);
  const e = await prisma.expense.findUnique({ where: { id: eId }, select: { receiptName: true, receiptMime: true, receiptContent: true } });
  if (!e?.receiptContent) throw notFound('No receipt is attached to this expense');
  const safeName = e.receiptName.replace(/[^\w.\- ]/g, '_');
  res.set({ 'Content-Type': e.receiptMime, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `inline; filename="${safeName}"` }).send(Buffer.from(e.receiptContent));
});

// Record a work order's actual cost as an expense (once per work order).
router.post('/expenses/from-work-order/:id', async (req, res) => {
  const rId = parse(id, req.params.id);
  const body = parse(z.object({ date: isoDate.optional(), accountId: id.optional(), paidFromId: id.optional(), reference: optionalText(100) }), req.body ?? {});
  const wo = await prisma.serviceRequest.findUnique({ where: { id: rId }, include: { vendor: { select: { name: true } } } });
  if (!wo) throw notFound('Work order not found');
  if (!(wo.costActual > 0)) throw badRequest('Enter the actual cost on the work order first');
  const already = await prisma.expense.findUnique({ where: { workOrderId: rId }, select: { id: true, voidedAt: true } });
  if (already && !already.voidedAt) throw conflict('This work order is already recorded as an expense', { expenseId: already.id });
  const date = body.date ?? todayIso();
  await assertOpen(date, 'This expense');
  const repairs = (await expenseChoices()).accounts.find((a) => a.key === 'exp_repairs');
  const accounts = await expenseAccounts({ accountId: body.accountId ?? repairs?.id, paidFromId: body.paidFromId });
  const data = { date: dateOnly(date), ...accounts, description: `Work order #${wo.id}: ${wo.title}`.slice(0, 300), payee: wo.vendor?.name ?? null, amount: wo.costActual, reference: body.reference ?? null, recordedById: req.user.id };
  const row = await prisma.$transaction(async (tx) => {
    // A cancelled earlier expense for this work order lets go of the link.
    if (already) await tx.expense.update({ where: { id: already.id }, data: { workOrderId: null } });
    return tx.expense.create({ data: { ...data, workOrderId: rId }, omit: expenseOmit });
  });
  await audit(req, 'expense.from_work_order', 'Expense', row.id, { workOrderId: rId, amount: wo.costActual });
  res.status(201).json(row);
});

// Upload a list of expenses (Excel or CSV), e.g. last year's records.
const EXPENSE_FIELDS = [
  { key: 'date', label: 'Date', required: true, aliases: ['expense date', 'date paid', 'payment date', 'value date'] },
  { key: 'category', label: 'Category', required: true, aliases: ['type', 'expense type', 'head', 'account'] },
  { key: 'description', label: 'Description', required: true, aliases: ['details', 'narration', 'particulars', 'item', 'purpose'] },
  { key: 'amount', label: 'Amount (₦)', required: true, aliases: ['amount', 'amount ngn', 'amount naira', 'cost', 'naira', 'total'] },
  { key: 'payee', label: 'Payee', aliases: ['paid to', 'vendor', 'supplier', 'beneficiary'] },
  { key: 'reference', label: 'Reference', text: true, aliases: ['ref', 'voucher', 'voucher no', 'reference no', 'receipt no'] },
];

router.get('/expenses/import/template', async (_req, res) => {
  const names = (await expenseChoices()).accounts.map((a) => a.name);
  sendXlsx(res, 'expenses_upload_template.xlsx', await templateBuffer({
    sheetName: 'Expenses',
    fields: EXPENSE_FIELDS,
    examples: [
      { date: '03/11/2026', category: 'Security', description: 'Night guards, November', amount: 150000, payee: 'Shield Guards Ltd', reference: 'PV-001' },
      { date: '05/11/2026', category: 'Electricity / Diesel', description: '200 litres diesel for the borehole', amount: 240000, payee: 'Total, Mowe', reference: '' },
    ],
    notes: [
      'How to fill the Expenses sheet',
      '',
      'Replace the example rows with your expenses: one per row. Columns marked * must be filled.',
      'Date: such as 03/11/2026 (day first). Amount: in naira, e.g. 150000 or 150,000.00.',
      `Category must be one of your expense accounts: ${names.join(', ')}.`,
      'Imported expenses are recorded as paid from the main bank account; change one on the Expenses page if not.',
      'An expense already in the app with the same date, category, amount and description is skipped, so uploading a file twice does not double-count.',
    ],
  }));
});

router.post('/expenses/import', sheetUpload, async (req, res) => {
  const opts = parse(z.object({ dryRun: z.enum(['true', 'false']).default('true') }), req.body);
  const { rows, ignored } = await readSheet(req.file, EXPENSE_FIELDS);
  if (!rows.length) throw badRequest('The file has column headings but no expenses under them');
  const errors = [];
  const skipped = [];
  const ready = [];
  const seen = new Set();
  const choices = await expenseChoices();
  const byName = new Map(choices.accounts.map((a) => [nameKey(a.name), a]));
  const mainBank = choices.banks.find((b) => b.key === 'bank_main')?.id ?? null;
  for (const { rowNumber: row, values } of rows) {
    const problems = [];
    const date = asDate(values.date);
    if (!date) problems.push(isBlank(values.date) ? 'Date is required' : `Date "${asText(values.date)}" is not a date we can read; use e.g. 03/11/2026`);
    else if (date > todayIso()) problems.push(`Date ${date} is in the future`);
    const account = byName.get(nameKey(asText(values.category)));
    const category = account?.name;
    if (!category) problems.push(`Category "${asText(values.category)}" is not one of your expense accounts: ${choices.accounts.map((a) => a.name).join(', ')}`);
    else if (date) {
      const isOpen = await openChecker();
      if (!isOpen(date)) problems.push(`${date} is in a closed month`);
    }
    const amount = asKobo(values.amount);
    if (!amount) problems.push(`Amount "${asText(values.amount)}" is not an amount above zero`);
    const r = expenseBody.safeParse({ date: date || '2000-01-01', category: category || 'Other', description: asText(values.description), payee: asText(values.payee) || null, amount: amount || 1, reference: asText(values.reference) || null });
    if (!r.success) for (const i of r.error.issues) problems.push(`${EXPENSE_FIELDS.find((f) => f.key === i.path[0])?.label || i.path[0]} ${i.message}`);
    if (problems.length) { errors.push({ row, message: problems.join('; ') }); continue; }
    const key = [r.data.date, r.data.category, r.data.amount, r.data.description.toLowerCase()].join('|');
    if (seen.has(key)) { errors.push({ row, message: 'Same date, category, amount and description as an earlier row' }); continue; }
    seen.add(key);
    ready.push({ row, ...r.data, accountId: account.id, paidFromId: mainBank });
  }
  // Already in the app (e.g. the same file uploaded twice)?
  const dates = [...new Set(ready.map((r) => r.date))].map(dateOnly);
  const onFile = new Set((await prisma.expense.findMany({ where: { date: { in: dates } }, select: { date: true, category: true, amount: true, description: true } }))
    .map((e) => [e.date.toISOString().slice(0, 10), e.category, e.amount, e.description.toLowerCase()].join('|')));
  const fresh = ready.filter((r) => {
    if (!onFile.has([r.date, r.category, r.amount, r.description.toLowerCase()].join('|'))) return true;
    skipped.push({ row: r.row, name: r.description, message: 'Already recorded' });
    return false;
  });
  const total = fresh.reduce((s, r) => s + r.amount, 0);
  const summary = { total: rows.length, ignoredColumns: ignored, errors, skipped, amount: total };
  if (opts.dryRun === 'true') return res.json({ ...summary, ready: fresh });
  const created = await prisma.$transaction(async (tx) => {
    const out = [];
    for (const { row, ...data } of fresh) {
      const e = await tx.expense.create({ data: { ...data, date: dateOnly(data.date), recordedById: req.user.id } });
      out.push({ row, id: e.id, ...data });
    }
    await audit(req, 'expense.import', 'Expense', null, { file: req.file.originalname, rows: rows.length, created: out.length, amount: total }, tx);
    return out;
  });
  res.status(201).json({ ...summary, created });
});

// ---- Sample data -------------------------------------------------------------

router.get('/sample-data', async (_req, res) => {
  res.json({ loaded: await sampleDataSummary() });
});

router.post('/sample-data/remove', async (req, res) => {
  const removed = await removeSampleData();
  if (!removed) throw notFound('No sample data is loaded');
  await audit(req, 'sampleData.remove', 'SampleData', null, removed);
  res.json({ removed });
});

// ---- Audit log ---------------------------------------------------------------

// Check the chain of seals: any entry changed, removed or reordered since it was written.
router.get('/audit/verify', async (_req, res) => {
  await sealPending();
  res.json(await verifyChain());
});

router.get('/audit', async (req, res) => {
  const q = parse(pageQuery.extend({ entity: z.string().max(40).optional(), action: z.string().max(60).optional(), q: z.string().trim().max(100).optional() }), req.query);
  const where = { ...(q.entity ? { entity: q.entity } : {}), ...(q.action ? { action: { startsWith: q.action } } : {}) };
  if (q.q) {
    where.OR = [
      { action: { contains: q.q, mode: 'insensitive' } },
      { entityId: q.q.replace(/^#/, '') },
      { actor: memberSearch(q.q) },
    ];
  }
  const [total, rows] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, include: { actor: { select: { firstName: true, lastName: true, membershipId: true } } }, ...paging(q) }),
  ]);
  res.json({ total, rows });
});
