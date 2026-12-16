import { lockMember, transaction } from '../db.js';
import { config } from '../config.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { todayIso } from '../lib/dates.js';
import { applyCredit, reduceBillTx } from './ledger.js';
import { toMinutes } from './passes.js';

// Amenity bookings. Two live (PENDING or APPROVED) bookings of one amenity can
// never overlap: writes lock the amenity row and check, and the database's
// exclusion constraint refuses an overlap even if a check is ever skipped.
// A confirmed booking with a fee raises an ordinary invoice, so it is paid,
// receipted and reported like every other bill.

/** Milliseconds the timezone is ahead of UTC at `instant`. */
function tzOffset(instant, timeZone) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(instant);
  const g = (t) => Number(p.find((x) => x.type === t).value);
  return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second')) - instant.getTime();
}

/** "2026-12-24" + "14:30" in the estate's timezone → Date (UTC instant). */
export function localDateTime(dateIso, hhmm, timeZone = config.timezone) {
  const [y, m, d] = dateIso.split('-').map(Number);
  const mins = toMinutes(hhmm);
  if (mins == null) throw badRequest('Times must look like 14:30');
  const guess = new Date(Date.UTC(y, m - 1, d, Math.floor(mins / 60), mins % 60));
  return new Date(guess.getTime() - tzOffset(guess, timeZone));
}

/** Why this slot cannot be booked, or null. Pure. */
export function slotProblem(amenity, dateIso, start, end, now = new Date()) {
  const s = toMinutes(start);
  const e = toMinutes(end);
  if (s == null || e == null) return 'Times must look like 14:30';
  if (e <= s) return 'The end time must be after the start time';
  if (s < toMinutes(amenity.openTime) || e > toMinutes(amenity.closeTime)) return `${amenity.name} is open ${amenity.openTime}–${amenity.closeTime}`;
  if (e - s > amenity.maxHours * 60) return `A booking can be at most ${amenity.maxHours} hour${amenity.maxHours > 1 ? 's' : ''}`;
  const startsAt = localDateTime(dateIso, start);
  if (startsAt <= now) return 'Choose a time in the future';
  const today = todayIso(now);
  const days = (Date.parse(`${dateIso}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000;
  if (days > amenity.maxAdvanceDays) return `Bookings open at most ${amenity.maxAdvanceDays} days ahead`;
  return null;
}

const LIVE = ['PENDING', 'APPROVED'];
const isOverlapError = (err) => String(err?.message || '').includes('AmenityBooking_no_overlap') || err?.meta?.code === '23P01';

async function amenityFeeType(tx) {
  return tx.feeType.upsert({
    where: { code: 'AMENITY_BOOKING' },
    update: {},
    // amount is nominal (fee types must be positive); each booking bills its amenity's fee.
    create: { code: 'AMENITY_BOOKING', name: 'Amenity booking', amount: 100, frequency: 'ONE_OFF', category: 'AMENITY', description: 'Fees for booking estate facilities (amount set per amenity)' },
  });
}

/** Raise the booking's fee as an invoice (once) and use any credit on it. */
async function billBooking(tx, booking, amenity, actorId) {
  if (booking.fee <= 0 || booking.invoiceId) return null;
  const ft = await amenityFeeType(tx);
  const when = booking.startsAt.toLocaleString('en-NG', { timeZone: config.timezone, dateStyle: 'medium', timeStyle: 'short' });
  const inv = await tx.invoice.create({
    data: { userId: booking.userId, feeTypeId: ft.id, unitId: booking.unitId, period: `booking-${booking.id}`, description: `${amenity.name} booking, ${when}`, amount: booking.fee, dueDate: new Date(`${todayIso()}T00:00:00Z`) },
  });
  await tx.amenityBooking.update({ where: { id: booking.id }, data: { invoiceId: inv.id } });
  await applyCredit(tx, booking.userId, actorId);
  return inv;
}

export async function createBooking({ user, amenityId, date, start, end, guests, purpose, unitId }) {
  try {
    return await transaction(async (tx) => {
      // Serialise all bookings of this amenity, then check for overlaps.
      const [locked] = await tx.$queryRaw`SELECT id FROM "Amenity" WHERE id = ${amenityId} AND "isActive" FOR UPDATE`;
      if (!locked) throw notFound('Amenity not found');
      const amenity = await tx.amenity.findUnique({ where: { id: amenityId } });
      const problem = slotProblem(amenity, date, start, end);
      if (problem) throw badRequest(problem);
      if (guests && amenity.capacity && guests > amenity.capacity) throw badRequest(`${amenity.name} takes at most ${amenity.capacity} people`);
      const startsAt = localDateTime(date, start);
      const endsAt = localDateTime(date, end);
      const clash = await tx.amenityBooking.findFirst({ where: { amenityId, status: { in: LIVE }, startsAt: { lt: endsAt }, endsAt: { gt: startsAt } } });
      if (clash) throw conflict('That time is already booked. Pick another slot.');
      await lockMember(tx, user.id);
      const status = amenity.requiresApproval ? 'PENDING' : 'APPROVED';
      const booking = await tx.amenityBooking.create({
        data: {
          amenityId, userId: user.id, unitId, startsAt, endsAt, status, guests, purpose,
          fee: amenity.fee, deposit: amenity.deposit,
          depositStatus: amenity.deposit > 0 && status === 'APPROVED' ? 'HELD' : 'NONE',
          ...(status === 'APPROVED' ? { decidedAt: new Date() } : {}),
        },
      });
      if (status === 'APPROVED') await billBooking(tx, booking, amenity, user.id);
      return tx.amenityBooking.findUnique({ where: { id: booking.id }, include: { amenity: true } });
    });
  } catch (err) {
    if (isOverlapError(err)) throw conflict('That time is already booked. Pick another slot.');
    throw err;
  }
}

export async function decideBooking(bookingId, { approve, note, actorId }) {
  return transaction(async (tx) => {
    const [locked] = await tx.$queryRaw`SELECT id FROM "AmenityBooking" WHERE id = ${bookingId} FOR UPDATE`;
    if (!locked) throw notFound('Booking not found');
    const b = await tx.amenityBooking.findUnique({ where: { id: bookingId }, include: { amenity: true } });
    if (b.status !== 'PENDING') throw conflict('Only a pending booking can be approved or rejected');
    await lockMember(tx, b.userId);
    const updated = await tx.amenityBooking.update({
      where: { id: bookingId },
      data: approve
        ? { status: 'APPROVED', decidedById: actorId, decidedAt: new Date(), decisionNote: note, depositStatus: b.deposit > 0 ? 'HELD' : 'NONE' }
        : { status: 'REJECTED', decidedById: actorId, decidedAt: new Date(), decisionNote: note },
    });
    if (approve) await billBooking(tx, updated, b.amenity, actorId);
    return tx.amenityBooking.findUnique({ where: { id: bookingId }, include: { amenity: true } });
  });
}

/** Cancel a live booking. Its unpaid fee is reversed; money paid becomes credit. */
export async function cancelBooking(bookingId, { actorId, reason, ownerId = null }) {
  return transaction(async (tx) => {
    const [locked] = await tx.$queryRaw`SELECT id FROM "AmenityBooking" WHERE id = ${bookingId} FOR UPDATE`;
    if (!locked) throw notFound('Booking not found');
    const b = await tx.amenityBooking.findUnique({ where: { id: bookingId } });
    if (ownerId != null && b.userId !== ownerId) throw notFound('Booking not found');
    if (!LIVE.includes(b.status)) throw conflict('This booking is not live');
    if (ownerId != null && b.startsAt <= new Date()) throw conflict('A booking that has started cannot be cancelled; contact the office');
    await lockMember(tx, b.userId);
    if (b.invoiceId) {
      const inv = await tx.invoice.findUnique({ where: { id: b.invoiceId } });
      if (inv && inv.status !== 'VOID') {
        await reduceBillTx(tx, inv.id, 0, `Booking cancelled: ${reason}`, actorId);
        await applyCredit(tx, b.userId, actorId);
      }
    }
    return tx.amenityBooking.update({
      where: { id: bookingId },
      data: { status: 'CANCELLED', cancelledAt: new Date(), decisionNote: reason, depositStatus: b.depositStatus === 'HELD' ? 'REFUNDED' : b.depositStatus, ...(b.depositStatus === 'HELD' ? { depositSettledAt: new Date() } : {}) },
      include: { amenity: true },
    });
  });
}

