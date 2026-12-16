import { prisma } from '../../db.js';
import { conflict } from '../../lib/errors.js';
import { monthName, todayIso } from '../../lib/dates.js';

// A month is open unless it has a row here. Closing a month stops anything new being
// dated in it: manual journals and expenses are refused; automatic postings for records
// dated in it are dated today instead.

const ym = (iso) => ({ year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)) });
export const monthLabel = (iso) => `${monthName(ym(iso).month)} ${ym(iso).year}`;

/** A function telling whether a YYYY-MM-DD date is in an open month (reads the closed months once). */
export async function openChecker(client = prisma) {
  const closed = new Set((await client.accountingPeriod.findMany({ select: { year: true, month: true } })).map((p) => `${p.year}-${p.month}`));
  return (iso) => {
    const { year, month } = ym(iso);
    return !closed.has(`${year}-${month}`);
  };
}

/** Throws 409 when the date is in a closed month. */
export async function assertOpen(iso, what = 'This', client = prisma) {
  const isOpen = await openChecker(client);
  if (!isOpen(iso)) throw conflict(`${what} is dated in ${monthLabel(iso)}, which is closed. Reopen the month first, or use a date in an open month.`);
}

/** Where a posting for `iso` lands: its own date if that month is open, else today. */
export function postingDate(iso, isOpen, today = todayIso()) {
  if (isOpen(iso)) return iso;
  if (isOpen(today)) return today;
  throw conflict(`Both ${monthLabel(iso)} and this month are closed, so nothing can be posted. Reopen this month.`);
}
