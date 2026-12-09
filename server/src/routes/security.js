import { Router } from 'express';
import { prisma, transaction } from '../db.js';
import { audit } from '../lib/audit.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { id, optionalText, pageQuery, paging, parse, text, z } from '../lib/validate.js';
import { isMember } from '../lib/roles.js';
import { requireAdmin, requireAuth, requireGate, requireRole } from '../middleware/auth.js';
import { resolveUnitFor, unitSelect } from '../services/units.js';

// Security log: incident reports (anyone can report; security, the facility
// manager and admins work them), shift handovers between guards, and the
// emergency contacts directory everyone can read.
export const router = Router();

export const INCIDENT_CATEGORIES = ['Theft', 'Burglary', 'Trespass', 'Suspicious activity', 'Fire', 'Medical', 'Accident', 'Dispute', 'Vandalism', 'Noise', 'Other'];
const SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
const STATUSES = ['OPEN', 'INVESTIGATING', 'RESOLVED', 'CLOSED'];
const handlers = requireRole('ADMIN', 'SECURITY', 'FACILITY_MANAGER');
const canHandle = (u) => ['ADMIN', 'SECURITY', 'FACILITY_MANAGER'].includes(u.role);
const who = { select: { id: true, firstName: true, lastName: true, role: true, phone: true } };

// ---- Incidents ---------------------------------------------------------------------------

router.get('/incidents', requireAuth, async (req, res) => {
  const q = parse(
    pageQuery.extend({
      status: z.enum([...STATUSES, 'ACTIVE']).optional(),
      severity: z.enum(SEVERITIES).optional(),
      category: z.string().max(40).optional(),
      q: z.string().trim().max(100).optional(),
      sort: z.enum(['recent', 'oldest', 'severity']).default('recent'),
    }),
    req.query,
  );
  const and = [];
  // Residents see only what they reported themselves.
  if (!canHandle(req.user)) and.push({ reportedById: req.user.id });
  if (q.status === 'ACTIVE') and.push({ status: { in: ['OPEN', 'INVESTIGATING'] } });
  else if (q.status) and.push({ status: q.status });
  if (q.severity) and.push({ severity: q.severity });
  if (q.category) and.push({ category: q.category });
  if (q.q) and.push({ OR: [{ title: { contains: q.q, mode: 'insensitive' } }, { description: { contains: q.q, mode: 'insensitive' } }, { location: { contains: q.q, mode: 'insensitive' } }] });
  const where = { AND: and };
  const orderBy = { recent: [{ occurredAt: 'desc' }], oldest: [{ occurredAt: 'asc' }], severity: [{ severity: 'desc' }, { occurredAt: 'desc' }] }[q.sort];
  const [total, rows] = await Promise.all([
    prisma.incident.count({ where }),
    prisma.incident.findMany({ where, orderBy, include: { reportedBy: who, unit: { select: unitSelect }, _count: { select: { notes: true } } }, ...paging(q) }),
  ]);
  res.json({ total, rows, categories: INCIDENT_CATEGORIES });
});

router.get('/incidents/:id', requireAuth, async (req, res) => {
  const iId = parse(id, req.params.id);
  const row = await prisma.incident.findFirst({
    where: { id: iId, ...(canHandle(req.user) ? {} : { reportedById: req.user.id }) },
    include: { reportedBy: who, unit: { select: unitSelect }, notes: { orderBy: { createdAt: 'asc' }, include: { author: who } } },
  });
  if (!row) throw notFound('Incident not found');
  res.json(row);
});

router.post('/incidents', requireAuth, async (req, res) => {
  const body = parse(
    z.object({
      title: text(120),
      description: text(4000),
      category: z.enum(INCIDENT_CATEGORIES),
      severity: z.enum(SEVERITIES).default('MEDIUM'),
      location: text(120),
      occurredAt: z.coerce.date().optional(),
      unitId: id.optional(),
    }),
    req.body,
  );
  const occurredAt = body.occurredAt ?? new Date();
  if (occurredAt > new Date(Date.now() + 5 * 60_000)) throw badRequest('occurredAt: cannot be in the future');
  const unit = isMember(req.user) || canHandle(req.user) ? await resolveUnitFor(req.user, body.unitId ?? null) : null;
  const row = await prisma.incident.create({
    data: { title: body.title, description: body.description, category: body.category, severity: body.severity, location: body.location, occurredAt, unitId: body.unitId ? unit?.id : null, reportedById: req.user.id },
  });
  await audit(req, 'incident.report', 'Incident', row.id, { title: body.title, severity: body.severity, category: body.category });
  // Alert the security team and admins about serious incidents.
  if (['HIGH', 'CRITICAL'].includes(body.severity)) {
    const team = await prisma.user.findMany({ where: { role: { in: ['ADMIN', 'SECURITY'] }, isActive: true, id: { not: req.user.id } }, select: { id: true } });
    if (team.length) {
      await prisma.notification.createMany({ data: team.map((t) => ({ userId: t.id, title: `${body.severity === 'CRITICAL' ? 'CRITICAL' : 'High'} incident: ${body.title}`, body: `${body.category} at ${body.location}`, link: `/incidents?open=${row.id}` })) });
    }
  }
  res.status(201).json(row);
});

router.patch('/incidents/:id', handlers, async (req, res) => {
  const iId = parse(id, req.params.id);
  const body = parse(z.object({ status: z.enum(STATUSES).optional(), severity: z.enum(SEVERITIES).optional(), resolution: optionalText(2000), note: optionalText(2000) }), req.body);
  const row = await transaction(async (tx) => {
    const before = await tx.incident.findUnique({ where: { id: iId } });
    if (!before) throw notFound('Incident not found');
    const data = {};
    const changes = {};
    if (body.status && body.status !== before.status) {
      if (['RESOLVED', 'CLOSED'].includes(body.status) && !(body.resolution || before.resolution)) throw badRequest('resolution: say how the incident was resolved');
      data.status = body.status;
      data.resolvedAt = ['RESOLVED', 'CLOSED'].includes(body.status) ? before.resolvedAt ?? new Date() : null;
      changes.status = { from: before.status, to: body.status };
    }
    if (body.severity && body.severity !== before.severity) {
      data.severity = body.severity;
      changes.severity = { from: before.severity, to: body.severity };
    }
    if (body.resolution !== undefined && body.resolution !== before.resolution) data.resolution = body.resolution;
    const notes = [];
    if (Object.keys(changes).length) notes.push(Object.entries(changes).map(([k, v]) => `${k}: ${v.from} → ${v.to}`).join('; '));
    if (body.note) notes.push(body.note);
    if (!Object.keys(data).length && !notes.length) throw badRequest('Nothing to change');
    const r = Object.keys(data).length ? await tx.incident.update({ where: { id: iId }, data }) : before;
    for (const note of notes) await tx.incidentNote.create({ data: { incidentId: iId, authorId: req.user.id, note } });
    if (Object.keys(changes).length) await audit(req, 'incident.update', 'Incident', iId, changes, tx);
    return r;
  });
  if (row.reportedById && row.reportedById !== req.user.id && body.status) {
    await prisma.notification.create({ data: { userId: row.reportedById, title: `Incident "${row.title}" is ${row.status.toLowerCase()}`, body: row.resolution || 'See the incident for updates.', link: `/incidents?open=${row.id}` } });
  }
  res.json(row);
});

// ---- Shift handovers -----------------------------------------------------------------------

router.get('/handovers', requireGate, async (req, res) => {
  const q = parse(pageQuery, req.query);
  const [total, rows] = await Promise.all([
    prisma.shiftHandover.count(),
    prisma.shiftHandover.findMany({ orderBy: { createdAt: 'desc' }, include: { guard: who, acknowledgedBy: who }, ...paging(q) }),
  ]);
  res.json({ total, rows });
});

router.post('/handovers', requireGate, async (req, res) => {
  const body = parse(z.object({ shiftStart: z.coerce.date(), shiftEnd: z.coerce.date(), summary: text(4000), outstanding: optionalText(2000) }), req.body);
  if (body.shiftEnd <= body.shiftStart) throw badRequest('shiftEnd: must be after the shift start');
  if (body.shiftEnd.getTime() - body.shiftStart.getTime() > 24 * 3600_000) throw badRequest('A shift can be at most 24 hours');
  const row = await prisma.shiftHandover.create({ data: { ...body, guardId: req.user.id }, include: { guard: who } });
  res.status(201).json(row);
});

router.post('/handovers/:id/acknowledge', requireGate, async (req, res) => {
  const hId = parse(id, req.params.id);
  const r = await prisma.shiftHandover.updateMany({ where: { id: hId, acknowledgedAt: null, guardId: { not: req.user.id } }, data: { acknowledgedById: req.user.id, acknowledgedAt: new Date() } });
  if (!r.count) throw conflict('Already acknowledged, or it is your own handover');
  res.json(await prisma.shiftHandover.findUnique({ where: { id: hId }, include: { guard: who, acknowledgedBy: who } }));
});

// ---- Emergency contacts -------------------------------------------------------------------------

router.get('/contacts', requireAuth, async (req, res) => {
  const all = req.user.role === 'ADMIN' && req.query.all === '1';
  const rows = await prisma.emergencyContact.findMany({ where: all ? {} : { isActive: true }, orderBy: [{ position: 'asc' }, { name: 'asc' }] });
  res.json({ rows });
});

const contactBody = z.object({ name: text(120), category: text(60), phone: text(30), altPhone: optionalText(30), notes: optionalText(500), position: z.number().int().min(0).max(999).default(0), isActive: z.boolean().optional() });

router.post('/contacts', requireAdmin, async (req, res) => {
  const body = parse(contactBody, req.body);
  const row = await prisma.emergencyContact.create({ data: body });
  await audit(req, 'contact.create', 'EmergencyContact', row.id, body);
  res.status(201).json(row);
});

router.patch('/contacts/:id', requireAdmin, async (req, res) => {
  const cId = parse(id, req.params.id);
  const body = parse(contactBody.partial(), req.body);
  const given = Object.fromEntries(Object.entries(body).filter(([k]) => k in req.body));
  const row = await prisma.emergencyContact.update({ where: { id: cId }, data: given }).catch((err) => {
    throw err.code === 'P2025' ? notFound('Contact not found') : err;
  });
  await audit(req, 'contact.update', 'EmergencyContact', cId, given);
  res.json(row);
});
