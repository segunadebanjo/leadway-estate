import { Router } from 'express';
import { prisma, isUniqueViolation } from '../db.js';
import { audit } from '../lib/audit.js';
import { conflict, notFound } from '../lib/errors.js';
import { id, isoDate, optionalText, pageQuery, paging, parse, text, z } from '../lib/validate.js';
import { MAX_AMOUNT } from '../lib/money.js';
import { requireAuth, requireFacility, requireResident } from '../middleware/auth.js';
import { cancelBooking, createBooking, decideBooking, localDateTime } from '../services/bookings.js';
import { resolveMemberUnit, unitSelect } from '../services/units.js';

// Amenities (clubhouse, courts, hall, guest parking) and their bookings.
export const router = Router();

const isStaff = (u) => ['ADMIN', 'FACILITY_MANAGER'].includes(u.role);
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a time like 08:00');
const money = z.number().int('must be whole kobo').min(0).max(MAX_AMOUNT);
const person = { select: { id: true, membershipId: true, firstName: true, lastName: true, phone: true } };

router.get('/', requireAuth, async (req, res) => {
  const rows = await prisma.amenity.findMany({ where: isStaff(req.user) ? {} : { isActive: true }, orderBy: { name: 'asc' } });
  res.json({ rows });
});

const amenityBody = z.object({
  name: text(80),
  description: optionalText(1000),
  location: optionalText(120),
  openTime: hhmm.default('07:00'),
  closeTime: hhmm.default('22:00'),
  maxHours: z.number().int().min(1).max(24).default(4),
  maxAdvanceDays: z.number().int().min(1).max(365).default(60),
  fee: money.default(0),
  deposit: money.default(0),
  requiresApproval: z.boolean().default(false),
  capacity: z.number().int().min(1).max(10_000).nullable().optional(),
  rules: optionalText(2000),
  isActive: z.boolean().optional(),
});

router.post('/', requireFacility, async (req, res) => {
  const body = parse(amenityBody, req.body);
  if (body.closeTime <= body.openTime) throw conflict('closeTime: must be after the opening time');
  try {
    const row = await prisma.amenity.create({ data: body });
    await audit(req, 'amenity.create', 'Amenity', row.id, body);
    res.status(201).json(row);
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('An amenity with that name already exists');
    throw err;
  }
});

router.patch('/:id', requireFacility, async (req, res) => {
  const aId = parse(id, req.params.id);
  const body = parse(amenityBody.partial(), req.body);
  // .partial() keeps defaults; only send what was given.
  const given = Object.fromEntries(Object.entries(body).filter(([k]) => k in req.body));
  const before = await prisma.amenity.findUnique({ where: { id: aId } });
  if (!before) throw notFound('Amenity not found');
  if ((given.closeTime ?? before.closeTime) <= (given.openTime ?? before.openTime)) throw conflict('closeTime: must be after the opening time');
  try {
    const row = await prisma.amenity.update({ where: { id: aId }, data: given });
    await audit(req, 'amenity.update', 'Amenity', aId, given);
    res.json(row);
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('An amenity with that name already exists');
    if (err.code === 'P2025') throw notFound('Amenity not found');
    throw err;
  }
});

// Booked times on one day (no names: residents see only that a slot is taken).
router.get('/:id/availability', requireAuth, async (req, res) => {
  const aId = parse(id, req.params.id);
  const { date } = parse(z.object({ date: isoDate }), req.query);
  const amenity = await prisma.amenity.findFirst({ where: { id: aId, ...(isStaff(req.user) ? {} : { isActive: true }) } });
  if (!amenity) throw notFound('Amenity not found');
  const dayStart = localDateTime(date, '00:00');
  const dayEnd = new Date(dayStart.getTime() + 86_400_000);
  const rows = await prisma.amenityBooking.findMany({
    where: { amenityId: aId, status: { in: ['PENDING', 'APPROVED'] }, startsAt: { lt: dayEnd }, endsAt: { gt: dayStart } },
    orderBy: { startsAt: 'asc' },
    select: { id: true, startsAt: true, endsAt: true, status: true, userId: true },
  });
  res.json({ amenity, booked: rows.map(({ userId, ...r }) => ({ ...r, mine: userId === req.user.id })) });
});

// ---- Bookings ------------------------------------------------------------------------

router.get('/bookings/list', requireAuth, async (req, res) => {
  const q = parse(
    pageQuery.extend({
      scope: z.enum(['mine', 'all']).default('mine'),
      status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'UPCOMING']).optional(),
      amenityId: id.optional(),
      q: z.string().trim().max(100).optional(),
    }),
    req.query,
  );
  const all = q.scope === 'all' && isStaff(req.user);
  const where = {
    ...(all ? {} : { userId: req.user.id }),
    ...(q.amenityId ? { amenityId: q.amenityId } : {}),
    ...(q.status === 'UPCOMING' ? { status: { in: ['PENDING', 'APPROVED'] }, endsAt: { gte: new Date() } } : q.status ? { status: q.status } : {}),
    ...(all && q.q ? { user: { OR: [{ firstName: { contains: q.q, mode: 'insensitive' } }, { lastName: { contains: q.q, mode: 'insensitive' } }, { membershipId: { contains: q.q, mode: 'insensitive' } }] } } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.amenityBooking.count({ where }),
    prisma.amenityBooking.findMany({
      where,
      orderBy: q.status === 'UPCOMING' ? { startsAt: 'asc' } : { startsAt: 'desc' },
      include: { amenity: { select: { id: true, name: true } }, user: person, unit: { select: unitSelect }, invoice: { select: { id: true, amount: true, amountPaid: true, status: true } } },
      ...paging(q),
    }),
  ]);
  res.json({ total, rows });
});

router.post('/bookings', requireResident, async (req, res) => {
  const body = parse(
    z.object({ amenityId: id, date: isoDate, start: hhmm, end: hhmm, guests: z.number().int().min(1).max(10_000).optional(), purpose: optionalText(300), unitId: id.optional() }),
    req.body,
  );
  const unit = await resolveMemberUnit(req.user, body.unitId ?? null);
  const row = await createBooking({ user: req.user, ...body, unitId: unit?.id ?? null });
  res.status(201).json(row);
});

router.post('/bookings/:id/approve', requireFacility, async (req, res) => {
  const bId = parse(id, req.params.id);
  const { note } = parse(z.object({ note: optionalText(300) }), req.body);
  const row = await decideBooking(bId, { approve: true, note, actorId: req.user.id });
  await audit(req, 'booking.approve', 'AmenityBooking', bId, { note });
  await prisma.notification.create({ data: { userId: row.userId, title: `${row.amenity.name} booking approved`, body: note || 'See your bookings for details.', link: '/amenities' } });
  res.json(row);
});

router.post('/bookings/:id/reject', requireFacility, async (req, res) => {
  const bId = parse(id, req.params.id);
  const { note } = parse(z.object({ note: text(300) }), req.body);
  const row = await decideBooking(bId, { approve: false, note, actorId: req.user.id });
  await audit(req, 'booking.reject', 'AmenityBooking', bId, { note });
  await prisma.notification.create({ data: { userId: row.userId, title: `${row.amenity.name} booking not approved`, body: note, link: '/amenities' } });
  res.json(row);
});

router.post('/bookings/:id/cancel', requireAuth, async (req, res) => {
  const bId = parse(id, req.params.id);
  const { reason } = parse(z.object({ reason: text(300) }), req.body);
  const staff = isStaff(req.user);
  const row = await cancelBooking(bId, { actorId: req.user.id, reason, ownerId: staff ? null : req.user.id });
  if (staff) await audit(req, 'booking.cancel', 'AmenityBooking', bId, { reason });
  res.json(row);
});

router.post('/bookings/:id/deposit', requireFacility, async (req, res) => {
  const bId = parse(id, req.params.id);
  const body = parse(z.object({ status: z.enum(['REFUNDED', 'FORFEITED']), note: text(300) }), req.body);
  const r = await prisma.amenityBooking.updateMany({ where: { id: bId, depositStatus: 'HELD' }, data: { depositStatus: body.status, depositSettledAt: new Date() } });
  if (!r.count) throw conflict('No deposit is being held for this booking');
  await audit(req, `booking.deposit_${body.status.toLowerCase()}`, 'AmenityBooking', bId, { note: body.note });
  res.json(await prisma.amenityBooking.findUnique({ where: { id: bId }, include: { amenity: true } }));
});
