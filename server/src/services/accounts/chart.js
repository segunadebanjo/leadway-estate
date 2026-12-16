import { prisma } from '../../db.js';
import { DEFAULT_CHART, METHOD_ACCOUNT } from './chartData.js';

export { DEFAULT_CHART, METHOD_ACCOUNT };

// Accounts the automatic postings use: they can be renamed but not made inactive.
export const POSTING_KEYS = new Set(['bank_main', 'cash', 'paystack', 'members', 'deposits', 'fund', 'forfeits', 'bank_charges', 'concessions', 'exp_other', ...DEFAULT_CHART.filter((a) => a.key.startsWith('income_')).map((a) => a.key)]);


// Debit-balance types (a positive balance is debit minus credit).
export const DEBIT_TYPES = new Set(['ASSET', 'EXPENSE']);
export const TYPE_LABEL = { ASSET: 'Asset', LIABILITY: 'Liability', EQUITY: 'Fund', INCOME: 'Income', EXPENSE: 'Expense' };

/** Adds any starting account that is missing (by key). Never changes an existing one. */
export async function ensureChart(client = prisma) {
  const have = new Set((await client.account.findMany({ where: { key: { not: null } }, select: { key: true } })).map((a) => a.key));
  const codes = new Set((await client.account.findMany({ select: { code: true } })).map((a) => a.code));
  for (const a of DEFAULT_CHART) {
    if (have.has(a.key)) continue;
    let code = a.code;
    while (codes.has(code)) code = String(Number(code) + 1);
    codes.add(code);
    await client.account.create({ data: { ...a, code } });
  }
}

/** Map of key -> account for the accounts the postings use. */
export async function accountsByKey(client = prisma) {
  const rows = await client.account.findMany({ where: { key: { not: null } } });
  return new Map(rows.map((a) => [a.key, a]));
}
