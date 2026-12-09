import crypto from 'node:crypto';
import { Router } from 'express';
import QRCode from 'qrcode';
import { prisma, isUniqueViolation, transaction } from '../db.js';
import { audit } from '../lib/audit.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { parse, z, id, text, optionalText, pageQuery, paging } from '../lib/validate.js';
import { memberRole } from '../lib/roles.js';
import { requireGate, requireResident } from '../middleware/auth.js';
import { sendSms } from '../lib/messaging.js';
import { config } from '../config.js';
import { OVERRIDABLE, daysFromMask, displayState, entryState, maskFromDays, toMinutes } from '../services/passes.js';
import { resolveMemberUnit, unitSelect } from '../services/units.js';
import { memberSearch } from './residents.js';

// Visitor gate passes. A resident issues a pass: one visit (a 6-digit code
// valid for up to 72 hours) or recurring (set weekdays and hours, up to 90
// days, e.g. a cleaner or driver). Security checks visitors in and out; every
// movement is written to the append-only GateLog. A guard may let in a live
// pass outside its time with a reason (an audited override); cancelled,
// revoked or used passes cannot be overridden.
export const router = Router();

const MAX_HOURS = 72;
const MAX_RECURRING_DAYS = 90;
const hostSelect = { select: { id: true, membershipId: true, firstName: true, lastName: true, plotNumber: true, street: true, phone: true } };
const passInclude = { host: hostSelect, unit: { select: unitSelect } };

function present(p, now = new Date()) {
  const { qrToken: _t, ...rest } = p;
  return { ...rest, state: displayState(p, now), entry: entryState(p, now), days: p.recurring && p.daysMask != null ? daysFromMask(p.daysMask) : null };
}

// ---- Residents and landlords --------------------------------------------------

router.get('/mine', requireResident, async (req, res) => {
  const q = parse(z.object({ scope: z.enum(['live', 'past', 'all']).default('all') }), req.query);
  const now = new Date();
  const where = { hostId: req.user.id };
  if (q.scope === 'live') where.OR = [{ status: 'CHECKED_IN' }, { status: 'ACTIVE', validUntil: { gte: now } }];
  if (q.scope === 'past') where.OR = [{ status: { in: ['CHECKED_OUT', 'CANCELLED', 'REVOKED'] } }, { status: 'ACTIVE', validUntil: { lt: now } }];
  const rows = await prisma.visitorPass.findMany({ where, include: { unit: { select: unitSelect } }, orderBy: { createdAt: 'desc' }, take: 200 });
  res.json({ rows: rows.map((p) => present(p, now)) });
});

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a time like 08:00');

router.post('/', requireResident, async (req, res) => {
  const body = parse(
    z.object({
      visitorName: text(100),
      visitorPhone: optionalText(30),
      purpose: optionalText(200),
      vehiclePlate: optionalText(20),
      kind: z.enum(['GUEST', 'DELIVERY', 'ARTISAN', 'STAFF']).default('GUEST'),
      company: optionalText(100),
      unitId: id.optional(),
      validFrom: z.coerce.date().optional(),
      hours: z.number().int().min(1).max(MAX_HOURS).default(12),
      recurring: z.boolean().default(false),
      days: z.array(z.number().int().min(0).max(6)).min(1, 'pick at least one day').max(7).optional(),
      windowStart: hhmm.optional(),
      windowEnd: hhmm.optional(),
      durationDays: z.number().int().min(1).max(MAX_RECURRING_DAYS).default(30),
      smsVisitor: z.boolean().default(false),
    }),
    req.body,
  );
  const unit = await resolveMemberUnit(req.user, body.unitId ?? null);
  const validFrom = body.validFrom && body.validFrom > new Date() ? body.validFrom : new Date();
  if (validFrom.getTime() - Date.now() > 30 * 86_400_000) throw badRequest('A pass can be issued at most 30 days ahead');
  let validUntil;
  const recurring = {};
  if (body.recurring) {
    if (!body.days) throw badRequest('days: pick at least one day');
    if (!body.windowStart || !body.windowEnd) throw badRequest('windowStart: give the hours the visitor may come');
    if (toMinutes(body.windowEnd) <= toMinutes(body.windowStart)) throw badRequest('windowEnd: must be after the start time');
    validUntil = new Date(validFrom.getTime() + body.durationDays * 86_400_000);
    Object.assign(recurring, { recurring: true, daysMask: maskFromDays(body.days), windowStart: body.windowStart, windowEnd: body.windowEnd });
  } else {
    validUntil = new Date(validFrom.getTime() + body.hours * 3600_000);
  }
  let pass;
  for (let attempt = 0; attempt < 8 && !pass; attempt++) {
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    try {
      pass = await prisma.visitorPass.create({
        data: {
          code,
          qrToken: crypto.randomBytes(18).toString('base64url'),
          hostId: req.user.id,
          unitId: unit?.id ?? null,
          visitorName: body.visitorName,
          visitorPhone: body.visitorPhone,
          purpose: body.purpose,
          vehiclePlate: body.vehiclePlate,
          kind: body.kind,
          company: body.company,
          validFrom,
          validUntil,
          ...recurring,
        },
        include: { unit: { select: unitSelect } },
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }
  if (!pass) throw conflict('Could not issue a code; please try again');
  let smsSent = false;
  if (body.smsVisitor && body.visitorPhone) {
    const until = validUntil.toLocaleString('en-NG', { timeZone: config.timezone });
    const when = pass.recurring ? `${daysFromMask(pass.daysMask).join(', ')} ${pass.windowStart}-${pass.windowEnd}, until ${until}` : `valid until ${until}`;
    smsSent = await sendSms({ to: body.visitorPhone, message: `${config.estateName}: your gate code from ${req.user.firstName} is ${pass.code} (${when}).` });
  }
  res.status(201).json({ ...present(pass), qrToken: pass.qrToken, smsSent });
});

router.post('/:id/cancel', requireResident, async (req, res) => {
  const pId = parse(id, req.params.id);
  const r = await prisma.visitorPass.updateMany({ where: { id: pId, hostId: req.user.id, status: 'ACTIVE', onSite: false }, data: { status: 'CANCELLED' } });
  if (!r.count) throw notFound('No active pass to cancel');
  res.json({ ok: true });
});

// The QR code carries the pass's long token, so it cannot be guessed from the code.
router.get('/:id/qr.svg', requireResident, async (req, res) => {
  const pId = parse(id, req.params.id);
  const pass = await prisma.visitorPass.findFirst({ where: { id: pId, hostId: req.user.id } });
  if (!pass?.qrToken) throw notFound('Pass not found');
  const svg = await QRCode.toString(`LWE:${pass.qrToken}`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  res.type('image/svg+xml').set('Cache-Control', 'private, no-store').send(svg);
});

// ---- Gate (security staff and admins) ---------------------------------------

router.post('/verify', requireGate, async (req, res) => {
  const { code } = parse(z.object({ code: z.string().trim().min(6).max(80) }), req.body);
  const token = code.startsWith('LWE:') ? code.slice(4) : null;
  if (!token && !/^\d{6}$/.test(code)) throw badRequest('code: must be 6 digits or a scanned pass');
  const pass = await prisma.visitorPass.findFirst({
    where: token ? { qrToken: token, status: { in: ['ACTIVE', 'CHECKED_IN'] } } : { code, status: { in: ['ACTIVE', 'CHECKED_IN'] } },
    include: passInclude,
  });
  if (!pass) throw notFound('No live pass with that code');
  res.json(present(pass));
});

router.post('/:id/check-in', requireGate, async (req, res) => {
  const pId = parse(id, req.params.id);
  const body = parse(z.object({ override: z.boolean().default(false), reason: optionalText(300) }), req.body ?? {});
  const now = new Date();
  const pass = await transaction(async (tx) => {
    // Lock the pass so two guards cannot both let it in.
    const [locked] = await tx.$queryRaw`SELECT id FROM "VisitorPass" WHERE id = ${pId} FOR UPDATE`;
    if (!locked) throw notFound('Pass not found');
    const p = await tx.visitorPass.findUnique({ where: { id: pId } });
    const state = entryState(p, now);
    const overriding = state !== 'OK';
    if (overriding) {
      if (!body.override || !OVERRIDABLE.has(state)) {
        throw conflict('This pass is not valid for entry now (used, cancelled, expired or not yet valid)', { state, canOverride: OVERRIDABLE.has(state) });
      }
      if (!body.reason) throw badRequest('reason: say why you are letting the visitor in');
    }
    await tx.visitorPass.update({
      where: { id: pId },
      data: p.recurring ? { onSite: true, checkedInAt: now, guardId: req.user.id } : { status: 'CHECKED_IN', checkedInAt: now, guardId: req.user.id },
    });
    await tx.gateLog.create({
      data: { passId: pId, direction: 'IN', at: now, guardId: req.user.id, hostId: p.hostId, visitorName: p.visitorName, vehiclePlate: p.vehiclePlate, override: overriding, overrideReason: overriding ? body.reason : null },
    });
    if (overriding) await audit(req, 'pass.override', 'VisitorPass', pId, { state, reason: body.reason, visitor: p.visitorName, code: p.code }, tx);
    return tx.visitorPass.findUnique({ where: { id: pId }, include: passInclude });
  });
  await prisma.notification.create({ data: { userId: pass.hostId, title: `${pass.visitorName} has arrived`, body: 'Checked in at the gate.', link: '/visitors' } });
  res.json(present(pass));
});

router.post('/:id/check-out', requireGate, async (req, res) => {
  const pId = parse(id, req.params.id);
  const now = new Date();
  const pass = await transaction(async (tx) => {
    const p = await tx.visitorPass.findUnique({ where: { id: pId } });
    if (!p) throw notFound('Pass not found');
    const r = p.recurring
      ? await tx.visitorPass.updateMany({ where: { id: pId, onSite: true }, data: { onSite: false, checkedOutAt: now } })
      : await tx.visitorPass.updateMany({ where: { id: pId, status: 'CHECKED_IN' }, data: { status: 'CHECKED_OUT', checkedOutAt: now } });
    if (!r.count) throw conflict('This visitor is not checked in');
    await tx.gateLog.create({ data: { passId: pId, direction: 'OUT', at: now, guardId: req.user.id, hostId: p.hostId, visitorName: p.visitorName, vehiclePlate: p.vehiclePlate } });
    return tx.visitorPass.findUnique({ where: { id: pId }, include: passInclude });
  });
  res.json(present(pass));
});

// Security or the office stops a pass (lost phone, host request, misuse).
router.post('/:id/revoke', requireGate, async (req, res) => {
  const pId = parse(id, req.params.id);
  const { reason } = parse(z.object({ reason: text(300) }), req.body);
  const r = await prisma.visitorPass.updateMany({
    where: { id: pId, status: 'ACTIVE' },
    data: { status: 'REVOKED', revokedAt: new Date(), revokedById: req.user.id, revokeReason: reason, onSite: false },
  });
  if (!r.count) throw conflict('Only a pass that is not in use can be revoked');
  const pass = await prisma.visitorPass.findUnique({ where: { id: pId }, include: passInclude });
  await audit(req, 'pass.revoke', 'VisitorPass', pId, { reason, visitor: pass.visitorName, code: pass.code });
  await prisma.notification.create({ data: { userId: pass.hostId, title: `Pass for ${pass.visitorName} revoked`, body: reason, link: '/visitors' } });
  res.json(present(pass));
});

// A visitor with no pass, let in after the guard confirmed with the host.
router.post('/walk-in', requireGate, async (req, res) => {
  const body = parse(z.object({ visitorName: text(100), hostId: id, vehiclePlate: optionalText(20), note: text(300) }), req.body);
  const host = await prisma.user.findFirst({ where: { id: body.hostId, role: memberRole, isActive: true }, select: { id: true } });
  if (!host) throw badRequest('Host not found');
  const row = await prisma.gateLog.create({ data: { direction: 'IN', guardId: req.user.id, hostId: host.id, visitorName: body.visitorName, vehiclePlate: body.vehiclePlate, note: body.note } });
  await prisma.notification.create({ data: { userId: host.id, title: `${body.visitorName} let in without a pass`, body: body.note, link: '/visitors' } });
  res.status(201).json(row);
});

router.get('/gate-log', requireGate, async (req, res) => {
  const q = parse(pageQuery.extend({ q: z.string().trim().max(100).optional(), overrides: z.enum(['1']).optional(), from: z.coerce.date().optional(), to: z.coerce.date().optional() }), req.query);
  const where = {
    ...(q.overrides ? { override: true } : {}),
    ...(q.from || q.to ? { at: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {}),
    ...(q.q ? { OR: [{ visitorName: { contains: q.q, mode: 'insensitive' } }, { vehiclePlate: { contains: q.q, mode: 'insensitive' } }] } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.gateLog.count({ where }),
    prisma.gateLog.findMany({ where, orderBy: { at: 'desc' }, include: { guard: { select: { firstName: true, lastName: true } }, host: hostSelect, pass: { select: { code: true, kind: true } } }, ...paging(q) }),
  ]);
  res.json({ total, rows });
});

// Gate check: who does this car or person belong to? Matches registered
// vehicles, household members and members (only active members count).
router.get('/lookup', requireGate, async (req, res) => {
  const q = parse(z.object({ q: z.string().trim().min(2, 'Type at least 2 characters').max(60) }), req.query).q;
  const key = q.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const host = { select: { ...hostSelect.select, isActive: true } };
  const [vehicles, people, residents] = await Promise.all([
    key.length >= 3 ? prisma.vehicle.findMany({ where: { plateKey: { contains: key } }, include: { user: host }, take: 10 }) : [],
    prisma.householdMember.findMany({ where: { name: { contains: q, mode: 'insensitive' } }, include: { user: host }, take: 10 }),
    prisma.user.findMany({
      where: { role: memberRole, OR: [{ firstName: { contains: q, mode: 'insensitive' } }, { lastName: { contains: q, mode: 'insensitive' } }, { plotNumber: { equals: q, mode: 'insensitive' } }] },
      select: { ...hostSelect.select, isActive: true },
      take: 10,
    }),
  ]);
  res.json({
    vehicles: vehicles.map((v) => ({ plateNumber: v.plateNumber, description: v.description, host: v.user })),
    people: people.map((p) => ({ name: p.name, relationship: p.relationship, phone: p.phone, host: p.user })),
    residents,
  });
});

// Who a walk-in is visiting: active members by name, ID, plot, street or phone.
// Only what a guard needs to pick the host; no balances or contact details.
router.get('/hosts', requireGate, async (req, res) => {
  const q = parse(z.object({ q: z.string().trim().max(100).default('') }), req.query).q;
  const rows = await prisma.user.findMany({
    where: { role: memberRole, isActive: true, ...memberSearch(q) },
    select: { id: true, membershipId: true, firstName: true, lastName: true, plotNumber: true, street: true, isActive: true },
    orderBy: { membershipId: 'asc' },
    take: 20,
  });
  res.json({ rows });
});

// Today's expected and on-site visitors, plus a searchable list of passes.
router.get('/', requireGate, async (req, res) => {
  const q = parse(
    z.object({ scope: z.enum(['today', 'onsite', 'all']).default('today'), q: z.string().max(100).optional(), kind: z.enum(['GUEST', 'DELIVERY', 'ARTISAN', 'STAFF']).optional() }),
    req.query,
  );
  const now = new Date();
  const onsite = [{ status: 'CHECKED_IN' }, { status: 'ACTIVE', onSite: true }];
  const where =
    q.scope === 'onsite'
      ? { OR: onsite }
      : q.scope === 'today'
        ? { OR: [...onsite, { status: 'ACTIVE', validFrom: { lte: new Date(now.getTime() + 12 * 3600_000) }, validUntil: { gte: now } }] }
        : {};
  const and = [];
  if (q.kind) and.push({ kind: q.kind });
  if (q.q) and.push({ OR: [{ visitorName: { contains: q.q, mode: 'insensitive' } }, { code: q.q }, { vehiclePlate: { contains: q.q, mode: 'insensitive' } }, { company: { contains: q.q, mode: 'insensitive' } }] });
  if (and.length) where.AND = and;
  const rows = await prisma.visitorPass.findMany({ where, include: passInclude, orderBy: { validFrom: 'desc' }, take: 300 });
  // Recurring passes that are not for today are still listed, flagged by `entry`.
  res.json({ rows: rows.map((p) => present(p, now)) });
});
