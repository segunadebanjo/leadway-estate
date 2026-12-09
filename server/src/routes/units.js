import { Router } from 'express';
import { prisma, isUniqueViolation, transaction } from '../db.js';
import { audit } from '../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { dateOnly, todayIso } from '../lib/dates.js';
import { id, isoDate, optionalText, pageQuery, paging, parse, text, z } from '../lib/validate.js';
import { isMember, memberRole } from '../lib/roles.js';
import { requireAdmin, requireAuth, requireRole } from '../middleware/auth.js';
import { myOccupancies, syncAddress, unitSelect } from '../services/units.js';

// Courts/streets, units and who owns or rents them (with history).
export const router = Router();

const staffRead = requireRole('ADMIN', 'FACILITY_MANAGER', 'SECURITY');
const person = { select: { id: true, membershipId: true, firstName: true, lastName: true, phone: true, email: true, role: true, isActive: true } };

// ---- The signed-in member's own units ------------------------------------------

router.get('/mine', requireAuth, async (req, res) => {
  if (!isMember(req.user)) return res.json({ rows: [] });
  const occ = await myOccupancies(req.user.id);
  // An owner sees who currently occupies each of their units (e.g. their tenants).
  const owned = occ.filter((o) => o.kind === 'OWNER').map((o) => o.unitId);
  const others = owned.length
    ? await prisma.occupancy.findMany({ where: { unitId: { in: owned }, endDate: null, userId: { not: req.user.id } }, include: { user: { select: { id: true, firstName: true, lastName: true, phone: true } } } })
    : [];
  res.json({
    rows: occ.map((o) => ({
      occupancyId: o.id,
      kind: o.kind,
      residesHere: o.residesHere,
      startDate: o.startDate,
      unit: o.unit,
      occupants: others.filter((x) => x.unitId === o.unitId).map((x) => ({ kind: x.kind, residesHere: x.residesHere, startDate: x.startDate, user: x.user })),
    })),
  });
});

// ---- Blocks (courts, streets, buildings) ----------------------------------------

router.get('/blocks', requireAuth, async (_req, res) => {
  // Every signed-in user may list block names (notice targeting, forms).
  const rows = await prisma.block.findMany({ orderBy: { name: 'asc' }, include: { _count: { select: { units: true } } } });
  res.json({ rows: rows.map(({ _count, ...b }) => ({ ...b, units: _count.units })) });
});

const blockBody = z.object({ name: text(80), kind: z.enum(['COURT', 'STREET', 'BUILDING']).default('STREET'), description: optionalText(300), isActive: z.boolean().optional() });

router.post('/blocks', requireAdmin, async (req, res) => {
  const body = parse(blockBody, req.body);
  try {
    const row = await prisma.block.create({ data: body });
    await audit(req, 'block.create', 'Block', row.id, body);
    res.status(201).json(row);
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('A court or street with that name already exists');
    throw err;
  }
});

router.patch('/blocks/:id', requireAdmin, async (req, res) => {
  const bId = parse(id, req.params.id);
  const body = parse(blockBody.partial(), req.body);
  try {
    const row = await prisma.block.update({ where: { id: bId }, data: body });
    await audit(req, 'block.update', 'Block', bId, body);
    res.json(row);
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('A court or street with that name already exists');
    if (err.code === 'P2025') throw notFound('Court or street not found');
    throw err;
  }
});

// ---- Units -----------------------------------------------------------------------

const SORTS = { label: [{ block: { name: 'asc' } }, { label: 'asc' }], recent: [{ createdAt: 'desc' }] };

router.get('/', staffRead, async (req, res) => {
  const q = parse(
    pageQuery.extend({
      q: z.string().trim().max(100).optional(),
      blockId: id.optional(),
      occupancy: z.enum(['occupied', 'vacant', 'owner', 'tenant']).optional(),
      status: z.enum(['active', 'inactive', 'all']).default('active'),
      sort: z.enum(['label', 'recent']).default('label'),
    }),
    req.query,
  );
  const open = { endDate: null };
  const where = {
    ...(q.status === 'all' ? {} : { isActive: q.status === 'active' }),
    ...(q.blockId ? { blockId: q.blockId } : {}),
    ...(q.occupancy === 'occupied' ? { occupancies: { some: open } } : {}),
    ...(q.occupancy === 'vacant' ? { occupancies: { none: open } } : {}),
    ...(q.occupancy === 'owner' ? { occupancies: { some: { ...open, kind: 'OWNER' } } } : {}),
    ...(q.occupancy === 'tenant' ? { occupancies: { some: { ...open, kind: 'TENANT' } } } : {}),
  };
  if (q.q) {
    where.OR = [
      { label: { contains: q.q, mode: 'insensitive' } },
      { block: { name: { contains: q.q, mode: 'insensitive' } } },
      { occupancies: { some: { ...open, user: { OR: [{ firstName: { contains: q.q, mode: 'insensitive' } }, { lastName: { contains: q.q, mode: 'insensitive' } }, { membershipId: { contains: q.q, mode: 'insensitive' } }] } } } },
    ];
  }
  const [total, rows] = await Promise.all([
    prisma.unit.count({ where }),
    prisma.unit.findMany({
      where,
      orderBy: SORTS[q.sort],
      include: { block: { select: { id: true, name: true, kind: true } }, occupancies: { where: open, include: { user: person } } },
      ...paging(q),
    }),
  ]);
  res.json({ total, rows });
});

router.get('/:id', requireAuth, async (req, res) => {
  const uId = parse(id, req.params.id);
  if (isMember(req.user)) {
    const mine = await prisma.occupancy.findFirst({ where: { unitId: uId, userId: req.user.id, endDate: null } });
    if (!mine) throw notFound('Unit not found'); // same answer as a missing unit
  } else if (!['ADMIN', 'FACILITY_MANAGER', 'SECURITY'].includes(req.user.role)) throw forbidden();
  const unit = await prisma.unit.findUnique({
    where: { id: uId },
    include: { block: true, occupancies: { orderBy: [{ endDate: { sort: 'desc', nulls: 'first' } }, { startDate: 'desc' }], include: { user: person } } },
  });
  if (!unit) throw notFound('Unit not found');
  const current = unit.occupancies.filter((o) => !o.endDate).map((o) => o.userId);
  const [household, vehicles] = await Promise.all([
    prisma.householdMember.findMany({ where: { userId: { in: current } }, orderBy: { name: 'asc' } }),
    prisma.vehicle.findMany({ where: { userId: { in: current } }, orderBy: { plateNumber: 'asc' } }),
  ]);
  res.json({ ...unit, household, vehicles });
});

const unitBody = z.object({ blockId: id, label: text(40), unitType: optionalText(80), notes: optionalText(500), isActive: z.boolean().optional() });

router.post('/', requireAdmin, async (req, res) => {
  const body = parse(unitBody, req.body);
  try {
    const row = await prisma.unit.create({ data: body, select: unitSelect });
    await audit(req, 'unit.create', 'Unit', row.id, body);
    res.status(201).json(row);
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('That unit already exists in this court or street');
    if (err.code === 'P2003') throw badRequest('Court or street not found');
    throw err;
  }
});

router.patch('/:id', requireAdmin, async (req, res) => {
  const uId = parse(id, req.params.id);
  const body = parse(unitBody.partial(), req.body);
  try {
    const row = await prisma.unit.update({ where: { id: uId }, data: body, select: unitSelect });
    await audit(req, 'unit.update', 'Unit', uId, body);
    res.json(row);
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('That unit already exists in this court or street');
    if (err.code === 'P2025') throw notFound('Unit not found');
    throw err;
  }
});

// ---- Occupancy (admin) -------------------------------------------------------------

router.post('/:id/occupancies', requireAdmin, async (req, res) => {
  const uId = parse(id, req.params.id);
  const body = parse(
    z.object({ userId: id, kind: z.enum(['OWNER', 'TENANT']), residesHere: z.boolean().default(true), startDate: isoDate.optional() }),
    req.body,
  );
  body.startDate ??= todayIso();
  const row = await transaction(async (tx) => {
    const member = await tx.user.findFirst({ where: { id: body.userId, role: memberRole } });
    if (!member) throw badRequest('Only residents and landlords can occupy a unit');
    const unit = await tx.unit.findUnique({ where: { id: uId } });
    if (!unit) throw notFound('Unit not found');
    let occ;
    try {
      occ = await tx.occupancy.create({ data: { unitId: uId, userId: body.userId, kind: body.kind, residesHere: body.residesHere, startDate: dateOnly(body.startDate), createdById: req.user.id } });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('This member already occupies this unit');
      throw err;
    }
    await syncAddress(body.userId, tx);
    await audit(req, 'occupancy.start', 'Unit', uId, { userId: body.userId, kind: body.kind, residesHere: body.residesHere, startDate: body.startDate }, tx);
    return occ;
  });
  res.status(201).json(row);
});

router.post('/occupancies/:id/end', requireAdmin, async (req, res) => {
  const oId = parse(id, req.params.id);
  const body = parse(z.object({ endDate: isoDate.optional(), reason: text(300) }), req.body);
  body.endDate ??= todayIso();
  const row = await transaction(async (tx) => {
    const occ = await tx.occupancy.findUnique({ where: { id: oId } });
    if (!occ || occ.endDate) throw notFound('No current occupancy to end');
    if (body.endDate < occ.startDate.toISOString().slice(0, 10)) throw badRequest('The end date is before the start date');
    const r = await tx.occupancy.update({ where: { id: oId }, data: { endDate: dateOnly(body.endDate), endReason: body.reason } });
    await syncAddress(occ.userId, tx);
    await audit(req, 'occupancy.end', 'Unit', occ.unitId, { userId: occ.userId, kind: occ.kind, endDate: body.endDate, reason: body.reason }, tx);
    return r;
  });
  res.json(row);
});
