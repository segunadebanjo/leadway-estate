import { prisma, transaction } from '../../db.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { dateOnly, todayIso, toIso } from '../../lib/dates.js';
import { assertBalanced } from './postingRules.js';
import { assertOpen, openChecker, postingDate } from './periods.js';

// The only code that writes Journal and JournalLine. A journal is inserted as a draft,
// its lines added, then flipped to POSTED with its number (the database refuses a post
// that doesn't balance, and any change to a posted journal or its lines).

export const journalInclude = {
  lines: { include: { account: { select: { id: true, code: true, name: true, type: true } } }, orderBy: { id: 'asc' } },
  reversalOf: { select: { id: true, journalNo: true } },
  reversedBy: { select: { id: true, journalNo: true, date: true } },
};

const numberFor = (id) => `JV-${String(id).padStart(6, '0')}`;

/** Insert a journal (already checked). `post` makes it POSTED straight away. Run inside transaction(). */
export async function writeJournal(tx, { date, memo, kind, lines, post = true, sourceType = null, sourceId = null, fingerprint = null, liveKey = null, reversalOfId = null, createdById = null, postedById = null }) {
  assertBalanced(lines);
  const j = await tx.journal.create({ data: { date: dateOnly(date), memo: memo.slice(0, 500), kind, sourceType, sourceId, fingerprint, reversalOfId, createdById } });
  await tx.journalLine.createMany({ data: lines.map((l) => ({ journalId: j.id, accountId: l.accountId, debit: l.debit, credit: l.credit, memo: l.memo?.slice(0, 300) ?? null })) });
  if (!post) return j;
  return tx.journal.update({ where: { id: j.id }, data: { status: 'POSTED', journalNo: numberFor(j.id), postedAt: new Date(), postedById: postedById ?? createdById, liveKey } });
}

/** Post a reversing journal for a posted one (and take its live mark). Run inside transaction(). */
export async function writeReversal(tx, original, { date, memo, createdById = null }) {
  const lines = (original.lines ?? (await tx.journalLine.findMany({ where: { journalId: original.id } }))).map((l) => ({ accountId: l.accountId, debit: l.credit, credit: l.debit, memo: l.memo }));
  if (original.liveKey) await tx.journal.update({ where: { id: original.id }, data: { liveKey: null } });
  return writeJournal(tx, { date, memo, kind: 'reversal', lines, sourceType: original.sourceType, sourceId: original.sourceId, reversalOfId: original.id, createdById });
}

// ---- Manual journals (and the opening balances journal) --------------------------

/** Checks typed-in lines: accounts exist and are active, amounts are whole kobo, it balances. */
async function cleanLines(lines) {
  if (!Array.isArray(lines) || lines.length < 2) throw badRequest('A journal needs at least two lines');
  const ids = [...new Set(lines.map((l) => l.accountId))];
  const accounts = await prisma.account.findMany({ where: { id: { in: ids } } });
  if (accounts.length !== ids.length) throw badRequest('One of the accounts no longer exists');
  const inactive = accounts.find((a) => !a.isActive);
  if (inactive) throw badRequest(`${inactive.code} ${inactive.name} is inactive`);
  const out = lines.map((l) => ({ accountId: l.accountId, debit: l.debit || 0, credit: l.credit || 0, memo: l.memo || null }));
  try {
    assertBalanced(out);
  } catch (err) {
    throw badRequest(err.message);
  }
  return out;
}

export async function createDraft({ date, memo, lines, kind = 'manual' }, actorId) {
  await assertOpen(date, 'This journal');
  const clean = await cleanLines(lines);
  return transaction((tx) => writeJournal(tx, { date, memo, kind, lines: clean, post: false, createdById: actorId }));
}

async function loadDraft(tx, journalId) {
  const j = await tx.journal.findUnique({ where: { id: journalId } });
  if (!j) throw notFound('Journal not found');
  if (j.status !== 'DRAFT') throw conflict('This journal is posted and cannot be changed. Reverse it instead.');
  return j;
}

export async function updateDraft(journalId, { date, memo, lines }, actorId) {
  await assertOpen(date, 'This journal');
  const clean = await cleanLines(lines);
  return transaction(async (tx) => {
    const j = await loadDraft(tx, journalId);
    await assertOpen(toIso(j.date), 'This journal', tx);
    await tx.journalLine.deleteMany({ where: { journalId } });
    await tx.journalLine.createMany({ data: clean.map((l) => ({ ...l, journalId })) });
    return tx.journal.update({ where: { id: journalId }, data: { date: dateOnly(date), memo: memo.slice(0, 500), createdById: j.createdById ?? actorId } });
  });
}

export async function deleteDraft(journalId) {
  return transaction(async (tx) => {
    await loadDraft(tx, journalId);
    await tx.journal.delete({ where: { id: journalId } });
  });
}

/**
 * Post a draft. Someone other than the person who wrote it must post it, unless they are
 * the only active admin (a small committee may have just one).
 */
export async function postDraft(journalId, actorId) {
  return transaction(async (tx) => {
    const j = await loadDraft(tx, journalId);
    await assertOpen(toIso(j.date), 'This journal', tx);
    if (j.createdById === actorId) {
      const admins = await tx.user.count({ where: { role: 'ADMIN', isActive: true } });
      if (admins > 1) throw forbidden('Another admin must check and post a journal you wrote.');
    }
    if (j.kind === 'opening') {
      const other = await tx.journal.findFirst({ where: { kind: 'opening', status: 'POSTED', reversedBy: null, id: { not: j.id } } });
      if (other) throw conflict(`Opening balances are already posted (${other.journalNo}). Reverse that journal first.`);
    }
    return tx.journal.update({ where: { id: journalId }, data: { status: 'POSTED', journalNo: numberFor(j.id), postedAt: new Date(), postedById: actorId } });
  });
}

/** Reverse a posted manual or opening journal (automatic ones follow their records). */
export async function reverseManual(journalId, reason, actorId) {
  return transaction(async (tx) => {
    const j = await tx.journal.findUnique({ where: { id: journalId }, include: { lines: true, reversedBy: true } });
    if (!j) throw notFound('Journal not found');
    if (j.status !== 'POSTED') throw conflict('Only a posted journal can be reversed. Delete a draft instead.');
    if (!['manual', 'opening'].includes(j.kind)) throw conflict('Journals made from records change when the record changes (edit or cancel the expense, reverse the payment, …). Use a manual journal for anything else.');
    if (j.reversedBy) throw conflict(`This journal was already reversed by ${j.reversedBy.journalNo}`);
    const isOpen = await openChecker(tx);
    const date = postingDate(toIso(j.date), isOpen, todayIso());
    return writeReversal(tx, j, { date, memo: `Reversal of ${j.journalNo}: ${reason}`, createdById: actorId });
  });
}

export { prisma };
