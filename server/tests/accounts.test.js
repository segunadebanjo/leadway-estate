import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createUser, invoiceFor, login, prisma, setup } from './helpers.js';
import { addDays, todayIso } from '../src/lib/dates.js';
import { syncLedger } from '../src/services/accounts/sync.js';

// The accounts are derived from the records: every bill, payment, expense and deposit
// becomes a journal, and the statements must agree with the members' own balances.
let ctx;
let a;
let b;
let other; // a second admin, the checker for manual journals
const today = todayIso();
const year = today.slice(0, 4);
const acc = async (key) => prisma.account.findUnique({ where: { key } });

before(async () => {
  ctx = await setup({ residents: 2 });
  [a, b] = ctx.residents;
  other = await login(await createUser({ role: 'ADMIN', firstName: 'Bola', lastName: 'Checker' }));
  await invoiceFor(a.id, 500_000, { dueDate: today });
  await invoiceFor(b.id, 4_000_000, { dueDate: today });
  const receive = (body) => ctx.adminAgent.post('/api/payments/receive', { paidAt: today, method: 'CASH', ...body });
  await receive({ userId: a.id, amount: 800_000 }); // ₦3,000 paid in advance
  await receive({ userId: b.id, amount: 1_000_000, method: 'BANK_TRANSFER' });
  const rev = await receive({ userId: b.id, amount: 50_000 });
  await ctx.adminAgent.post(`/api/payments/${rev.body.payment.id}/reverse`, { reason: 'Entered twice' });
  await ctx.adminAgent.post('/api/admin/expenses', { date: today, category: 'Security', description: 'Guards', amount: 900_000 });
});
after(() => prisma.$disconnect());

const tb = async () => (await ctx.adminAgent.get(`/api/accounts/reports/trial-balance?asOf=${today}`)).body;
const balanceOf = (t, name) => {
  const r = t.rows.find((x) => x.name === name);
  return r ? r.debit - r.credit : 0;
};

test('accounts are for admins only', async () => {
  const res = await login(a);
  assert.equal((await res.get('/api/accounts/status')).status, 403);
});

test('trial balance balances and members control equals what members owe less their credit', async () => {
  const t = await tb();
  assert.equal(t.balanced, true);
  assert.equal(t.totals.debit, t.totals.credit);
  // Billed 4,500,000; received 1,800,000 (the reversed payment nets to nothing).
  assert.equal(balanceOf(t, "Members' accounts"), 4_500_000 - 1_800_000);
  let owed = 0;
  let credit = 0;
  for (const m of [a, b]) {
    const bal = (await ctx.adminAgent.get(`/api/residents/${m.id}`)).body.balance;
    owed += bal.outstanding;
    credit += bal.credit ?? 0;
  }
  assert.equal(balanceOf(t, "Members' accounts"), owed - (credit || 300_000));
  assert.equal(balanceOf(t, (await acc('cash')).name), 800_000);
  assert.equal(balanceOf(t, 'Security'), 900_000);
});

test('syncing twice posts nothing the second time', async () => {
  await syncLedger();
  const again = await syncLedger();
  assert.equal(again.posted, 0);
  assert.equal(again.reversed, 0);
  assert.equal(again.errorCount, 0);
});

test('income & expenditure counts bills as income; balance sheet balances with advances as a liability', async () => {
  const ie = (await ctx.adminAgent.get(`/api/accounts/reports/income-expenditure?from=${year}-01-01&to=${today}`)).body;
  assert.equal(ie.totalIncome, 4_500_000);
  assert.equal(ie.totalExpenditure, 900_000);
  assert.equal(ie.surplus, 3_600_000);
  const bs = (await ctx.adminAgent.get(`/api/accounts/reports/balance-sheet?asOf=${today}`)).body;
  assert.equal(bs.balanced, true);
  assert.equal(bs.liabilities.find((l) => l.name === 'Advance payments from members').amount, 300_000);
  assert.equal(bs.assets.find((l) => l.name === 'Members owing').amount, 3_000_000);
  const csv = await ctx.adminAgent.get(`/api/accounts/reports/balance-sheet?asOf=${today}&format=csv`);
  assert.match(csv.headers['content-type'], /text\/csv/);
});

test('cancelling an expense reverses its journal; deleting is refused', async () => {
  const e = (await ctx.adminAgent.post('/api/admin/expenses', { date: today, category: 'Electricity / Diesel', description: 'Diesel', amount: 200_000 })).body;
  await syncLedger();
  assert.equal((await ctx.adminAgent.delete(`/api/admin/expenses/${e.id}`)).status, 409);
  assert.equal((await ctx.adminAgent.post(`/api/admin/expenses/${e.id}/void`, { reason: 'Wrong estate' })).status, 200);
  const r = await syncLedger();
  assert.equal(r.reversed, 1);
  const t = await tb();
  assert.equal(t.balanced, true);
  assert.equal(balanceOf(t, (await acc('exp_power')).name), 0);
});

test('editing an expense reverses and reposts at the new amount', async () => {
  const e = (await ctx.adminAgent.post('/api/admin/expenses', { date: today, category: 'Water', description: 'Borehole', amount: 100_000 })).body;
  await syncLedger();
  assert.equal((await ctx.adminAgent.patch(`/api/admin/expenses/${e.id}`, { amount: 150_000 })).status, 200);
  const r = await syncLedger();
  assert.equal(r.reversed, 1);
  assert.equal(r.posted, 1);
  assert.equal(balanceOf(await tb(), (await acc('exp_water')).name), 150_000);
});

test('posted journals cannot be changed or deleted, even directly in the database', async () => {
  const j = await prisma.journal.findFirst({ where: { status: 'POSTED' }, include: { lines: true } });
  await assert.rejects(prisma.journal.delete({ where: { id: j.id } }));
  await assert.rejects(prisma.journal.update({ where: { id: j.id }, data: { memo: 'changed' } }));
  await assert.rejects(prisma.journalLine.update({ where: { id: j.lines[0].id }, data: { debit: j.lines[0].debit + 1 } }));
});

test('manual journals: balanced, checked by another admin, reversed not deleted', async () => {
  const bank = await acc('bank_main');
  const paystack = await acc('paystack');
  const lines = (n) => [{ accountId: bank.id, debit: n }, { accountId: paystack.id, credit: n }];
  const bad = await ctx.adminAgent.post('/api/accounts/journals', { date: today, memo: 'Move', lines: [{ accountId: bank.id, debit: 10 }, { accountId: paystack.id, credit: 9 }] });
  assert.equal(bad.status, 400);
  const draft = await ctx.adminAgent.post('/api/accounts/journals', { date: today, memo: 'Paystack payout', lines: lines(5_000) });
  assert.equal(draft.status, 201);
  assert.equal((await ctx.adminAgent.post(`/api/accounts/journals/${draft.body.id}/post`, {})).status, 403, 'the maker cannot post it');
  const posted = await other.post(`/api/accounts/journals/${draft.body.id}/post`, {});
  assert.equal(posted.status, 200);
  assert.match(posted.body.journalNo, /^JV-/);
  assert.equal((await ctx.adminAgent.delete(`/api/accounts/journals/${draft.body.id}`)).status, 409);
  assert.equal((await ctx.adminAgent.post(`/api/accounts/journals/${draft.body.id}/reverse`, {})).status, 400, 'a reason is required');
  const rev = await ctx.adminAgent.post(`/api/accounts/journals/${draft.body.id}/reverse`, { reason: 'Wrong amount' });
  assert.equal(rev.status, 200);
  assert.equal((await ctx.adminAgent.post(`/api/accounts/journals/${draft.body.id}/reverse`, { reason: 'Again' })).status, 409);
  const auto = await prisma.journal.findFirst({ where: { kind: 'auto', status: 'POSTED' } });
  assert.equal((await ctx.adminAgent.post(`/api/accounts/journals/${auto.id}/reverse`, { reason: 'x' })).status, 409, 'record journals follow their records');
  assert.equal((await tb()).balanced, true);
});

test('deposits: held is a liability; forfeiting makes it income', async () => {
  const amenity = await prisma.amenity.create({ data: { name: 'Hall', deposit: 2_000_000 } });
  const start = new Date(`${addDays(today, 3)}T10:00:00Z`);
  const booking = await prisma.amenityBooking.create({ data: { amenityId: amenity.id, userId: a.id, startsAt: start, endsAt: new Date(start.getTime() + 3_600_000), status: 'APPROVED', deposit: 2_000_000, depositStatus: 'HELD', decidedAt: new Date() } });
  await syncLedger();
  let t = await tb();
  assert.equal(balanceOf(t, (await acc('deposits')).name), -2_000_000);
  assert.equal((await ctx.adminAgent.post(`/api/amenities/bookings/${booking.id}/deposit`, { status: 'FORFEITED', note: 'Damage' })).status, 200);
  await syncLedger();
  t = await tb();
  assert.equal(balanceOf(t, (await acc('deposits')).name), 0);
  assert.equal(balanceOf(t, (await acc('forfeits')).name), -2_000_000);
  assert.equal(t.balanced, true);
});

test('a Paystack fee is a bank charge', async () => {
  // As the Paystack webhook records it: the payment, and the fee Paystack kept.
  const pay = await prisma.payment.create({ data: { receiptNo: 'LWE-TEST-PSK1', userId: b.id, amount: 100_000, method: 'PAYSTACK', paidAt: new Date(), reference: 'PSK-1' } });
  await prisma.onlinePayment.create({ data: { reference: 'PSK-1', userId: b.id, amount: 100_000, status: 'SUCCESS', paymentId: pay.id, fee: 1_500 } });
  await syncLedger();
  const t = await tb();
  assert.equal(balanceOf(t, (await acc('bank_charges')).name), 1_500);
  assert.equal(balanceOf(t, (await acc('paystack')).name), 100_000 - 1_500);
});

test('a work order cost becomes an expense once', async () => {
  const wo = await prisma.serviceRequest.create({ data: { userId: a.id, category: 'Roads', title: 'Fix pothole', description: 'Gate 1', costActual: 350_000 } });
  const first = await ctx.adminAgent.post(`/api/admin/expenses/from-work-order/${wo.id}`, {});
  assert.equal(first.status, 201);
  assert.equal(first.body.amount, 350_000);
  assert.equal((await ctx.adminAgent.post(`/api/admin/expenses/from-work-order/${wo.id}`, {})).status, 409);
  await syncLedger();
  assert.equal(balanceOf(await tb(), (await acc('exp_repairs')).name), 350_000);
});

test('the chart: a posting account cannot be made inactive; a used account cannot change type', async () => {
  const cash = await acc('cash');
  assert.equal((await ctx.adminAgent.patch(`/api/accounts/chart/${cash.id}`, { isActive: false })).status, 409);
  assert.equal((await ctx.adminAgent.patch(`/api/accounts/chart/${cash.id}`, { type: 'EXPENSE' })).status, 409);
  assert.equal((await ctx.adminAgent.post('/api/accounts/chart', { code: cash.code, name: 'Dup', type: 'ASSET' })).status, 409);
  const made = await ctx.adminAgent.post('/api/accounts/chart', { code: '1030', name: 'Second bank', type: 'ASSET', isBank: true });
  assert.equal(made.status, 201);
  assert.equal((await ctx.adminAgent.post('/api/accounts/chart', { code: '5999', name: 'Bad bank', type: 'EXPENSE', isBank: true })).status, 400);
});

test('closing a month: only ended months; then entries dated in it are refused', async () => {
  const lastMonth = addDays(`${today.slice(0, 7)}-01`, -1);
  const [y, m] = [Number(lastMonth.slice(0, 4)), Number(lastMonth.slice(5, 7))];
  assert.equal((await ctx.adminAgent.post('/api/accounts/periods/close', { year: Number(year), month: Number(today.slice(5, 7)) })).status, 400, 'this month has not ended');
  assert.equal((await ctx.adminAgent.post('/api/accounts/periods/close', { year: y, month: m })).status, 201);
  assert.equal((await ctx.adminAgent.post('/api/accounts/periods/close', { year: y, month: m })).status, 409);
  const late = await ctx.adminAgent.post('/api/admin/expenses', { date: lastMonth, category: 'Other', description: 'Late bill', amount: 10_000 });
  assert.equal(late.status, 409);
  const bank = await acc('bank_main');
  const cash = await acc('cash');
  const back = { date: lastMonth, memo: 'Back-dated', lines: [{ accountId: bank.id, debit: 100 }, { accountId: cash.id, credit: 100 }] };
  assert.equal((await ctx.adminAgent.post('/api/accounts/journals', back)).status, 409);
  assert.equal((await ctx.adminAgent.post('/api/accounts/periods/reopen', { year: y, month: m })).status, 400, 'a reason is required');
  assert.equal((await ctx.adminAgent.post('/api/accounts/periods/reopen', { year: y, month: m, reason: 'Late invoice' })).status, 200);
  assert.equal((await ctx.adminAgent.post('/api/admin/expenses', { date: lastMonth, category: 'Other', description: 'Late bill', amount: 10_000 })).status, 201);
});

test('the general ledger runs a balance per line and the books still balance', async () => {
  const cash = await acc('cash');
  const led = (await ctx.adminAgent.get(`/api/accounts/ledger/${cash.id}?from=${year}-01-01&to=${today}`)).body;
  assert.equal(led.closing, led.opening + led.totals.debit - led.totals.credit);
  assert.equal(led.rows.at(-1).balance, led.closing);
  const t = await tb();
  assert.equal(t.balanced, true);
  assert.equal(balanceOf(t, (await acc('cash')).name), led.closing);
  const status = (await ctx.adminAgent.get('/api/accounts/status')).body;
  assert.equal(status.lastSync.errorCount, 0);
});
