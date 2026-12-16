import { prisma } from '../../db.js';
import { addDays, dateOnly } from '../../lib/dates.js';
import { DEBIT_TYPES } from './chart.js';

// Statements read posted journals only. A balance is shown on its natural side:
// debit minus credit for assets and expenses, credit minus debit for the rest.

const natural = (type, debit, credit) => (DEBIT_TYPES.has(type) ? debit - credit : credit - debit);
const ORDER = ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'];
const byCode = (a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type) || a.code.localeCompare(b.code, undefined, { numeric: true });

/** Debit and credit totals per account for posted journals dated in [from, to] (either may be null). */
async function totals({ from = null, to = null } = {}) {
  const date = { ...(from ? { gte: dateOnly(from) } : {}), ...(to ? { lte: dateOnly(to) } : {}) };
  const rows = await prisma.journalLine.groupBy({
    by: ['accountId'],
    where: { journal: { status: 'POSTED', ...(from || to ? { date } : {}) } },
    _sum: { debit: true, credit: true },
  });
  return new Map(rows.map((r) => [r.accountId, { debit: r._sum.debit || 0, credit: r._sum.credit || 0 }]));
}

async function accounts() {
  return (await prisma.account.findMany()).sort(byCode);
}

/** Trial balance at the end of `asOf`: each account's balance in the debit or credit column. */
export async function trialBalance(asOf) {
  const [accs, sums] = await Promise.all([accounts(), totals({ to: asOf })]);
  const rows = [];
  for (const a of accs) {
    const t = sums.get(a.id);
    if (!t || (t.debit === 0 && t.credit === 0)) continue;
    const net = t.debit - t.credit;
    rows.push({ accountId: a.id, code: a.code, name: a.name, type: a.type, debit: net > 0 ? net : 0, credit: net < 0 ? -net : 0 });
  }
  const debit = rows.reduce((s, r) => s + r.debit, 0);
  const credit = rows.reduce((s, r) => s + r.credit, 0);
  return { asOf, rows, totals: { debit, credit }, balanced: debit === credit };
}

/** Income and expenditure for [from, to], with the same span a year earlier for comparison. */
export async function incomeExpenditure(from, to) {
  const prevFrom = `${Number(from.slice(0, 4)) - 1}${from.slice(4)}`;
  const prevTo = `${Number(to.slice(0, 4)) - 1}${to.slice(4)}`;
  const [accs, now, prev] = await Promise.all([accounts(), totals({ from, to }), totals({ from: validDay(prevFrom), to: validDay(prevTo) })]);
  const section = (type) => accs
    .filter((a) => a.type === type)
    .map((a) => {
      const t = now.get(a.id) || { debit: 0, credit: 0 };
      const p = prev.get(a.id) || { debit: 0, credit: 0 };
      return { accountId: a.id, code: a.code, name: a.name, amount: natural(type, t.debit, t.credit), prior: natural(type, p.debit, p.credit) };
    })
    .filter((r) => r.amount !== 0 || r.prior !== 0);
  const income = section('INCOME');
  const expenditure = section('EXPENSE');
  const sum = (rows, k) => rows.reduce((s, r) => s + r[k], 0);
  const totalIncome = sum(income, 'amount');
  const totalExpenditure = sum(expenditure, 'amount');
  const priorIncome = sum(income, 'prior');
  const priorExpenditure = sum(expenditure, 'prior');
  return {
    from, to, priorFrom: validDay(prevFrom), priorTo: validDay(prevTo),
    income, expenditure, totalIncome, totalExpenditure, surplus: totalIncome - totalExpenditure,
    prior: { totalIncome: priorIncome, totalExpenditure: priorExpenditure, surplus: priorIncome - priorExpenditure },
  };
}

// 29 Feb a year earlier is 28 Feb.
const validDay = (iso) => {
  try {
    dateOnly(iso);
    return iso;
  } catch {
    return addDays(`${iso.slice(0, 8)}01`, Number(iso.slice(8)) - 2);
  }
};

/**
 * Balance sheet (statement of financial position) at the end of `asOf`.
 * Members' accounts is split into what members owe and the advance payments members
 * have made (their credit balances on that day), shown as a liability.
 */
export async function balanceSheet(asOf) {
  const yearStart = `${asOf.slice(0, 4)}-01-01`;
  const endOfDay = new Date(`${addDays(asOf, 1)}T00:00:00+01:00`); // midnight in Lagos
  const [accs, all, year, advancesSum] = await Promise.all([
    accounts(),
    totals({ to: asOf }),
    totals({ from: yearStart, to: asOf }),
    prisma.creditEntry.aggregate({ where: { createdAt: { lt: endOfDay } }, _sum: { amount: true } }),
  ]);
  const bal = (a, sums = all) => {
    const t = sums.get(a.id) || { debit: 0, credit: 0 };
    return natural(a.type, t.debit, t.credit);
  };
  const advances = Math.max(0, advancesSum._sum.amount || 0);
  const assets = [];
  const liabilities = [];
  for (const a of accs) {
    if (a.type === 'ASSET') {
      const amount = bal(a) + (a.key === 'members' ? advances : 0);
      if (amount !== 0) assets.push({ accountId: a.id, code: a.code, name: a.key === 'members' ? 'Members owing' : a.name, amount });
    } else if (a.type === 'LIABILITY') {
      const amount = bal(a);
      if (amount !== 0) liabilities.push({ accountId: a.id, code: a.code, name: a.name, amount });
    }
  }
  if (advances) {
    const members = accs.find((a) => a.key === 'members');
    liabilities.unshift({ accountId: members?.id ?? null, code: members?.code ?? '', name: 'Advance payments from members', amount: advances });
  }
  const incomeExpense = accs.filter((a) => a.type === 'INCOME' || a.type === 'EXPENSE');
  const surplusFor = (sums) => incomeExpense.reduce((s, a) => s + (a.type === 'INCOME' ? bal(a, sums) : -bal(a, sums)), 0);
  const yearSurplus = surplusFor(year);
  const allSurplus = surplusFor(all);
  const fundAccounts = accs.filter((a) => a.type === 'EQUITY').map((a) => ({ accountId: a.id, code: a.code, name: a.name, amount: bal(a) })).filter((r) => r.amount !== 0);
  const broughtForward = allSurplus - yearSurplus;
  const fund = [
    ...fundAccounts,
    ...(broughtForward ? [{ accountId: null, code: '', name: 'Surplus of earlier years', amount: broughtForward }] : []),
    { accountId: null, code: '', name: `Surplus (deficit) for ${asOf.slice(0, 4)} to date`, amount: yearSurplus },
  ];
  const sum = (rows) => rows.reduce((s, r) => s + r.amount, 0);
  const totalAssets = sum(assets);
  const totalLiabilities = sum(liabilities);
  const totalFund = sum(fund);
  return { asOf, assets, liabilities, fund, totalAssets, totalLiabilities, totalFund, netAssets: totalAssets - totalLiabilities, balanced: totalAssets === totalLiabilities + totalFund };
}

/** One account's journal lines in [from, to] with the balance before and after each. */
export async function accountLedger(accountId, from, to) {
  const account = await prisma.account.findUnique({ where: { id: accountId } });
  if (!account) return null;
  const before = from ? (await totals({ to: addDays(from, -1) })).get(accountId) || { debit: 0, credit: 0 } : { debit: 0, credit: 0 };
  const opening = natural(account.type, before.debit, before.credit);
  const date = { ...(from ? { gte: dateOnly(from) } : {}), ...(to ? { lte: dateOnly(to) } : {}) };
  const lines = await prisma.journalLine.findMany({
    where: { accountId, journal: { status: 'POSTED', ...(from || to ? { date } : {}) } },
    include: { journal: { select: { id: true, journalNo: true, date: true, memo: true, kind: true, sourceType: true, sourceId: true } } },
    orderBy: [{ journal: { date: 'asc' } }, { journalId: 'asc' }, { id: 'asc' }],
  });
  let balance = opening;
  const rows = lines.map((l) => {
    balance += natural(account.type, l.debit, l.credit);
    return { id: l.id, date: l.journal.date, journalId: l.journal.id, journalNo: l.journal.journalNo, memo: l.memo || l.journal.memo, kind: l.journal.kind, sourceType: l.journal.sourceType, sourceId: l.journal.sourceId, debit: l.debit, credit: l.credit, balance };
  });
  return {
    account, from: from || null, to: to || null, opening, closing: balance,
    totals: { debit: rows.reduce((s, r) => s + r.debit, 0), credit: rows.reduce((s, r) => s + r.credit, 0) },
    rows,
  };
}
