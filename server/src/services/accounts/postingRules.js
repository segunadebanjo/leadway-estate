// Pure rules: what journal each record should have in the books. No database, no clock.
// Each rule returns { sourceType, sourceId, date: 'YYYY-MM-DD', memo, lines: [{ key | accountId, debit, credit, memo? }] }
// or null when the record should have no journal.
//
// Members' bills and payments go through one control account, "Members' accounts"
// (what members owe less what they have paid ahead). Only the records that never change
// afterwards are posted: the bill as first charged, each reduction or reversal of a bill,
// each payment as received, and its reversal. Moving a payment between bills, or using a
// member's credit on a bill, doesn't change what the member owes overall, so it has no
// journal. The control account therefore always equals the total of members' statements.

import { METHOD_ACCOUNT } from './chartData.js';

const dr = (ref, amount, memo) => ({ ...ref, debit: amount, credit: 0, ...(memo ? { memo } : {}) });
const cr = (ref, amount, memo) => ({ ...ref, debit: 0, credit: amount, ...(memo ? { memo } : {}) });
const key = (k) => ({ key: k });
const acct = (id) => ({ accountId: id });
const incomeKey = (category) => `income_${category || 'OTHER'}`;
const memberName = (u) => (u ? `${u.firstName} ${u.lastName} (${u.membershipId})` : '');

/** A bill as first charged (before any reduction). Bills voided without a record of the reversal are left out. */
export function invoiceJournal(inv, dateOf) {
  const reductions = inv.adjustments.filter((a) => a.kind === 'REDUCE').reduce((s, a) => s + a.amount, 0);
  if (inv.status === 'VOID' && !inv.adjustments.length) return null;
  const amount = inv.amount + reductions;
  if (amount <= 0) return null;
  const date = dateOf(inv.debitNote?.issueDate ?? inv.createdAt);
  const memo = `${inv.debitNote ? `${inv.debitNote.noteNo}: ` : ''}${inv.description} – ${memberName(inv.user)}`;
  return { sourceType: 'invoice', sourceId: String(inv.id), date, memo, lines: [dr(key('members'), amount), cr(key(incomeKey(inv.feeType?.category)), amount)] };
}

/** A bill lowered or reversed. */
export function adjustmentJournal(adj, dateOf) {
  if (adj.amount <= 0) return null;
  const memo = `${adj.kind === 'REVERSE' ? 'Bill reversed' : 'Bill reduced'}: ${adj.invoice.description} – ${memberName(adj.user)} (${adj.reason})`;
  return { sourceType: 'bill_adjustment', sourceId: String(adj.id), date: dateOf(adj.createdAt), memo, lines: [dr(key(incomeKey(adj.invoice.feeType?.category)), adj.amount), cr(key('members'), adj.amount)] };
}

/** Money received from a member (whatever later happened to it). Credit-only receipts move no money. */
export function paymentJournal(p, dateOf) {
  const bank = METHOD_ACCOUNT[p.method];
  if (!bank || p.amount <= 0) return null;
  const memo = `Receipt ${p.receiptNo} – ${memberName(p.user)}${p.reference ? ` (${p.reference})` : ''}`;
  return { sourceType: 'payment', sourceId: String(p.id), date: dateOf(p.paidAt), memo, lines: [dr(key(bank), p.amount), cr(key('members'), p.amount)] };
}

/** A payment reversed (recorded in error, or the money never arrived). */
export function paymentReversalJournal(p, dateOf) {
  const bank = METHOD_ACCOUNT[p.method];
  if (!bank || p.status !== 'REVERSED' || p.amount <= 0) return null;
  const memo = `Receipt ${p.receiptNo} reversed – ${memberName(p.user)}${p.reverseReason ? ` (${p.reverseReason})` : ''}`;
  return { sourceType: 'payment_reversal', sourceId: String(p.id), date: dateOf(p.reversedAt ?? p.paidAt), memo, lines: [dr(key('members'), p.amount), cr(key(bank), p.amount)] };
}

/** What Paystack kept from an online payment. */
export function paystackFeeJournal(op, dateOf) {
  if (op.status !== 'SUCCESS' || !op.payment || !(op.fee > 0)) return null;
  return { sourceType: 'paystack_fee', sourceId: String(op.id), date: dateOf(op.payment.paidAt), memo: `Paystack charge on ${op.payment.receiptNo}`, lines: [dr(key('bank_charges'), op.fee), cr(key('paystack'), op.fee)] };
}

/**
 * A manual change to a member's credit. Credit given (goodwill, a waiver) is a concession;
 * credit taken away is money paid back to the member from the main bank account.
 */
export function creditAdjustmentJournal(c, dateOf) {
  if (!c.amount) return null;
  const memo = `${c.amount > 0 ? 'Credit given to' : 'Credit refunded to'} ${memberName(c.user)}${c.note ? ` (${c.note})` : ''}`;
  const amount = Math.abs(c.amount);
  const lines = c.amount > 0 ? [dr(key('concessions'), amount), cr(key('members'), amount)] : [dr(key('members'), amount), cr(key('bank_main'), amount)];
  return { sourceType: 'credit_adjustment', sourceId: String(c.id), date: dateOf(c.createdAt), memo, lines };
}

/** An expense paid (cancelled expenses have no journal). */
export function expenseJournal(e, dateOf, fallback) {
  if (e.voidedAt || e.amount <= 0) return null;
  const debit = e.accountId ? acct(e.accountId) : key(fallback.expense);
  const credit = e.paidFromId ? acct(e.paidFromId) : key(fallback.paidFrom);
  const memo = [e.description, e.payee].filter(Boolean).join(' – ');
  return { sourceType: 'expense', sourceId: String(e.id), date: dateOf(e.date), memo: `Expense: ${memo}${e.reference ? ` (${e.reference})` : ''}`, lines: [dr(debit, e.amount), cr(credit, e.amount)] };
}

/** A booking deposit taken (held for the member). */
export function depositHeldJournal(b, dateOf) {
  if (!(b.deposit > 0) || !['HELD', 'REFUNDED', 'FORFEITED'].includes(b.depositStatus)) return null;
  const memo = `Deposit held: ${b.amenity?.name ?? 'amenity'} booking #${b.id} – ${memberName(b.user)}`;
  return { sourceType: 'deposit_held', sourceId: String(b.id), date: dateOf(b.decidedAt ?? b.createdAt), memo, lines: [dr(key('bank_main'), b.deposit), cr(key('deposits'), b.deposit)] };
}

/** A booking deposit given back, or kept by the estate. */
export function depositSettledJournal(b, dateOf) {
  if (!(b.deposit > 0) || !['REFUNDED', 'FORFEITED'].includes(b.depositStatus)) return null;
  const refunded = b.depositStatus === 'REFUNDED';
  const memo = `Deposit ${refunded ? 'refunded' : 'forfeited'}: ${b.amenity?.name ?? 'amenity'} booking #${b.id} – ${memberName(b.user)}`;
  const date = dateOf(b.depositSettledAt ?? b.cancelledAt ?? b.decidedAt ?? b.createdAt);
  return { sourceType: 'deposit_settled', sourceId: String(b.id), date, memo, lines: [dr(key('deposits'), b.deposit), cr(key(refunded ? 'bank_main' : 'forfeits'), b.deposit)] };
}

/** Same lines in a fixed order, as text, so two journals can be compared. */
export function fingerprint(j, resolve) {
  const lines = j.lines.map((l) => `${resolve(l)}:${l.debit}:${l.credit}`).sort();
  return `${j.date}|${j.memo}|${lines.join(',')}`;
}

/** Throws unless the lines are whole debits or credits and balance. */
export function assertBalanced(lines) {
  if (lines.length < 2) throw new Error('A journal needs at least two lines');
  let d = 0;
  let c = 0;
  for (const l of lines) {
    const ok = Number.isInteger(l.debit) && Number.isInteger(l.credit) && l.debit >= 0 && l.credit >= 0 && (l.debit === 0) !== (l.credit === 0);
    if (!ok) throw new Error('Each line must be a debit or a credit of a whole number of kobo');
    d += l.debit;
    c += l.credit;
  }
  if (d !== c) throw new Error(`The journal does not balance: debits ${d}, credits ${c}`);
}
