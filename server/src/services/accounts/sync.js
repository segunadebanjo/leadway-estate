import { prisma, transaction } from '../../db.js';
import { todayIso } from '../../lib/dates.js';
import { getSetting } from '../settings.js';
import { accountsByKey } from './chart.js';
import { openChecker, postingDate } from './periods.js';
import { writeJournal, writeReversal } from './journals.js';
import * as rules from './postingRules.js';

// Keeps the books in step with the records. For every record it works out the journal
// the posting rules say it should have, compares that with the journal already posted for
// it (by fingerprint) and posts the difference: a new journal, a reversal, or a reversal
// and a new journal. Running it twice in a row changes nothing.

const dateOf = (d) => todayIso(new Date(d));
const person = { select: { firstName: true, lastName: true, membershipId: true } };

/** Every journal the records call for, whatever their date. */
export async function desiredJournals(client = prisma) {
  const [invoices, adjustments, payments, online, credits, expenses, bookings] = await Promise.all([
    client.invoice.findMany({ select: { id: true, amount: true, status: true, description: true, createdAt: true, user: person, feeType: { select: { category: true } }, debitNote: { select: { noteNo: true, issueDate: true } }, adjustments: { select: { kind: true, amount: true } } } }),
    client.billAdjustment.findMany({ include: { user: person, invoice: { select: { description: true, feeType: { select: { category: true } } } } } }),
    client.payment.findMany({ where: { method: { not: 'ACCOUNT_CREDIT' } }, include: { user: person } }),
    client.onlinePayment.findMany({ where: { status: 'SUCCESS', fee: { gt: 0 }, paymentId: { not: null } } }),
    client.creditEntry.findMany({ where: { kind: 'ADJUSTMENT' }, include: { user: person } }),
    client.expense.findMany({ select: { id: true, date: true, category: true, amount: true, description: true, payee: true, reference: true, accountId: true, paidFromId: true, voidedAt: true } }),
    client.amenityBooking.findMany({ where: { deposit: { gt: 0 }, depositStatus: { not: 'NONE' } }, include: { user: person, amenity: { select: { name: true } } } }),
  ]);
  const paymentById = new Map(payments.map((p) => [p.id, p]));
  // Expenses saved before accounts existed carry only a category name.
  const expenseAccounts = await client.account.findMany({ where: { type: 'EXPENSE' }, select: { id: true, name: true } });
  const byName = new Map(expenseAccounts.map((a) => [a.name.toLowerCase(), a.id]));
  for (const e of expenses) if (!e.accountId) e.accountId = byName.get(String(e.category).toLowerCase()) ?? null;
  const fallback = { expense: 'exp_other', paidFrom: 'bank_main' };
  return [
    ...invoices.map((i) => rules.invoiceJournal(i, dateOf)),
    ...adjustments.map((a) => rules.adjustmentJournal(a, dateOf)),
    ...payments.map((p) => rules.paymentJournal(p, dateOf)),
    ...payments.map((p) => rules.paymentReversalJournal(p, dateOf)),
    ...online.map((o) => rules.paystackFeeJournal({ ...o, payment: paymentById.get(o.paymentId) }, dateOf)),
    ...credits.map((c) => rules.creditAdjustmentJournal(c, dateOf)),
    ...expenses.map((e) => rules.expenseJournal(e, dateOf, fallback)),
    ...bookings.map((b) => rules.depositHeldJournal(b, dateOf)),
    ...bookings.map((b) => rules.depositSettledJournal(b, dateOf)),
  ].filter(Boolean);
}

/** Resolve `key` lines to account ids. Throws when an account the rules need is missing. */
function resolver(byKey) {
  return (l) => {
    if (l.accountId) return l.accountId;
    const a = byKey.get(l.key);
    if (!a) throw new Error(`The account "${l.key}" is missing from the chart of accounts`);
    return a.id;
  };
}

let running = null;

/** Bring the books up to date. Runs one at a time; a second caller waits for the first. */
export function syncLedger(options = {}) {
  if (running) return running;
  running = runSync(options).finally(() => {
    running = null;
  });
  return running;
}

async function runSync({ today = todayIso() } = {}) {
  const { goLiveDate } = await getSetting('accounts');
  const byKey = await accountsByKey();
  const resolve = resolver(byKey);
  const isOpen = await openChecker();
  const desired = new Map();
  for (const j of await desiredJournals()) if (j.date >= goLiveDate) desired.set(`${j.sourceType}:${j.sourceId}`, j);
  const live = await prisma.journal.findMany({ where: { liveKey: { not: null }, kind: 'auto' }, include: { lines: true } });
  const liveByKey = new Map(live.map((j) => [j.liveKey, j]));

  const result = { posted: 0, reversed: 0, unchanged: 0, errors: [] };
  const work = [];
  for (const [liveKey, want] of desired) {
    let fp;
    try {
      fp = rules.fingerprint(want, resolve);
    } catch (err) {
      result.errors.push({ record: liveKey, memo: want.memo, message: err.message });
      continue;
    }
    const have = liveByKey.get(liveKey);
    if (have && have.fingerprint === fp) {
      result.unchanged++;
      continue;
    }
    work.push({ liveKey, want, fp, have });
  }
  for (const have of live) if (!desired.has(have.liveKey)) work.push({ liveKey: have.liveKey, want: null, have });

  for (const { liveKey, want, fp, have } of work) {
    try {
      await transaction(async (tx) => {
        if (have) {
          const date = postingDate(dateOf(have.date), isOpen, today);
          await writeReversal(tx, have, { date, memo: `Reversed (${want ? 'record changed' : 'record cancelled or removed'}): ${have.memo}` });
          result.reversed++;
        }
        if (want) {
          const lines = want.lines.map((l) => ({ accountId: resolve(l), debit: l.debit, credit: l.credit, memo: l.memo }));
          await writeJournal(tx, { date: postingDate(want.date, isOpen, today), memo: want.memo, kind: 'auto', lines, sourceType: want.sourceType, sourceId: want.sourceId, fingerprint: fp, liveKey });
          result.posted++;
        }
      });
    } catch (err) {
      result.errors.push({ record: liveKey, memo: want?.memo ?? have?.memo, message: err.message });
    }
  }
  const status = { at: new Date().toISOString(), ...result, errors: result.errors.slice(0, 50), errorCount: result.errors.length };
  await prisma.setting.upsert({ where: { key: 'accountsSync' }, create: { key: 'accountsSync', value: status }, update: { value: status } });
  if (result.errors.length) console.error(`[accounts] ${result.errors.length} record(s) could not be posted, e.g. ${result.errors[0].record}: ${result.errors[0].message}`);
  return status;
}

/**
 * Balances the records left before the go-live date, for the opening balances journal:
 * members' accounts and deposits held (bank balances come from the bank statements).
 */
export async function openingSuggestion() {
  const { goLiveDate } = await getSetting('accounts');
  const sums = { members: 0, deposits: 0 };
  for (const j of await desiredJournals()) {
    if (j.date >= goLiveDate) continue;
    for (const l of j.lines) if (l.key in sums) sums[l.key] += l.debit - l.credit;
  }
  return { goLiveDate, members: sums.members, deposits: -sums.deposits };
}
