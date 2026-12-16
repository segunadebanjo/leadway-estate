import { Router } from 'express';
import multer from 'multer';
import { prisma, transaction } from '../db.js';
import { audit } from '../lib/audit.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { kobo, id, optionalText, pageQuery, paging, parse, text, z } from '../lib/validate.js';
import { isMember } from '../lib/roles.js';
import { requireAuth, requireFacility } from '../middleware/auth.js';
import { resolveUnitFor, unitSelect } from '../services/units.js';

// Maintenance & work orders. Residents and landlords report issues (with
// photos); the facility manager or an admin triages, assigns a vendor or staff
// member, schedules, tracks cost and moves the status. Every change is a row
// in the append-only WorkOrderEvent timeline.
export const router = Router();

export const CATEGORIES = ['Electricity', 'Water', 'Plumbing', 'Roads', 'Drainage', 'Waste', 'Security', 'Noise', 'Building', 'Other'];
const STATUSES = ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'];
const PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'];
const PRIORITY_RANK = { URGENT: 0, HIGH: 1, NORMAL: 2, LOW: 3 };
const MAX_PHOTO = 5 * 1024 * 1024;
const MAX_PHOTOS = 6;

const isStaff = (u) => ['ADMIN', 'FACILITY_MANAGER'].includes(u.role);
const person = { select: { id: true, membershipId: true, firstName: true, lastName: true, phone: true, plotNumber: true, street: true } };
const listInclude = { user: person, unit: { select: unitSelect }, vendor: { select: { id: true, name: true, trade: true, phone: true } }, assignee: { select: { id: true, firstName: true, lastName: true } }, _count: { select: { photos: true } } };

/**
 * What the user may see: staff everything; a member their own reports plus
 * reports on units they own (a landlord follows repairs to their property).
 */
async function scopeWhere(user) {
  if (isStaff(user)) return {};
  if (!isMember(user)) return { id: -1 };
  const owned = await prisma.occupancy.findMany({ where: { userId: user.id, endDate: null, kind: 'OWNER' }, select: { unitId: true } });
  return { OR: [{ userId: user.id }, ...(owned.length ? [{ unitId: { in: owned.map((o) => o.unitId) } }] : [])] };
}

async function loadVisible(user, rId, include = listInclude) {
  const row = await prisma.serviceRequest.findFirst({ where: { AND: [{ id: rId }, await scopeWhere(user)] }, include });
  if (!row) throw notFound('Work order not found');
  return row;
}

router.get('/meta', requireAuth, async (req, res) => {
  const staff = isStaff(req.user)
    ? await prisma.user.findMany({ where: { role: { in: ['ADMIN', 'FACILITY_MANAGER'] }, isActive: true }, select: { id: true, firstName: true, lastName: true, role: true }, orderBy: { firstName: 'asc' } })
    : [];
  const vendors = isStaff(req.user) ? await prisma.vendor.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } }) : [];
  res.json({ categories: CATEGORIES, statuses: STATUSES, priorities: PRIORITIES, staff, vendors });
});

// ---- Vendors (facility team) ------------------------------------------------------

router.get('/vendors', requireFacility, async (req, res) => {
  const q = parse(z.object({ q: z.string().trim().max(100).optional(), status: z.enum(['active', 'inactive', 'all']).default('active') }), req.query);
  const rows = await prisma.vendor.findMany({
    where: {
      ...(q.status === 'all' ? {} : { isActive: q.status === 'active' }),
      ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { trade: { contains: q.q, mode: 'insensitive' } }] } : {}),
    },
    orderBy: { name: 'asc' },
    include: { _count: { select: { jobs: true } } },
  });
  res.json({ rows });
});

const vendorBody = z.object({ name: text(120), trade: text(60), phone: optionalText(30), email: z.string().trim().email('must be a valid email').max(200).optional().nullable().or(z.literal('').transform(() => null)), notes: optionalText(500), isActive: z.boolean().optional() });

router.post('/vendors', requireFacility, async (req, res) => {
  const body = parse(vendorBody, req.body);
  const row = await prisma.vendor.create({ data: body });
  await audit(req, 'vendor.create', 'Vendor', row.id, { name: body.name, trade: body.trade });
  res.status(201).json(row);
});

router.patch('/vendors/:id', requireFacility, async (req, res) => {
  const vId = parse(id, req.params.id);
  const body = parse(vendorBody.partial(), req.body);
  const row = await prisma.vendor.update({ where: { id: vId }, data: body }).catch((err) => {
    throw err.code === 'P2025' ? notFound('Vendor not found') : err;
  });
  await audit(req, 'vendor.update', 'Vendor', vId, body);
  res.json(row);
});

// ---- Work orders ------------------------------------------------------------------

router.get('/', requireAuth, async (req, res) => {
  const q = parse(
    pageQuery.extend({
      status: z.enum([...STATUSES, 'ACTIVE']).optional(),
      priority: z.enum(PRIORITIES).optional(),
      category: z.string().max(40).optional(),
      vendorId: id.optional(),
      assigneeId: id.optional(),
      unitId: id.optional(),
      q: z.string().trim().max(100).optional(),
      sort: z.enum(['recent', 'oldest', 'priority', 'updated']).default('recent'),
    }),
    req.query,
  );
  const and = [await scopeWhere(req.user)];
  if (q.status === 'ACTIVE') and.push({ status: { in: ['OPEN', 'IN_PROGRESS'] } });
  else if (q.status) and.push({ status: q.status });
  if (q.priority) and.push({ priority: q.priority });
  if (q.category) and.push({ category: q.category });
  if (q.vendorId) and.push({ vendorId: q.vendorId });
  if (q.assigneeId) and.push({ assigneeId: q.assigneeId });
  if (q.unitId) and.push({ unitId: q.unitId });
  if (q.q) {
    and.push({
      OR: [
        { title: { contains: q.q, mode: 'insensitive' } },
        { description: { contains: q.q, mode: 'insensitive' } },
        { location: { contains: q.q, mode: 'insensitive' } },
        { user: { OR: [{ firstName: { contains: q.q, mode: 'insensitive' } }, { lastName: { contains: q.q, mode: 'insensitive' } }] } },
        ...(/^\d+$/.test(q.q) ? [{ id: Number(q.q) }] : []),
      ],
    });
  }
  const where = { AND: and };
  const orderBy = { recent: [{ createdAt: 'desc' }], oldest: [{ createdAt: 'asc' }], updated: [{ updatedAt: 'desc' }], priority: [{ createdAt: 'desc' }] }[q.sort];
  const [total, rowsRaw, byStatus] = await Promise.all([
    prisma.serviceRequest.count({ where }),
    q.sort === 'priority'
      ? prisma.serviceRequest.findMany({ where, orderBy, include: listInclude, take: 1000 })
      : prisma.serviceRequest.findMany({ where, orderBy, include: listInclude, ...paging(q) }),
    prisma.serviceRequest.groupBy({ by: ['status'], where: { AND: [and[0]] }, _count: true }),
  ]);
  // Enum order is not urgency order, so priority sorting happens here.
  const rows =
    q.sort === 'priority'
      ? rowsRaw.sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || b.createdAt - a.createdAt).slice(paging(q).skip, paging(q).skip + q.pageSize)
      : rowsRaw;
  res.json({ total, rows, counts: Object.fromEntries(byStatus.map((s) => [s.status, s._count])) });
});

router.get('/:id', requireAuth, async (req, res) => {
  const rId = parse(id, req.params.id);
  const row = await loadVisible(req.user, rId, {
    ...listInclude,
    events: { orderBy: { createdAt: 'asc' }, include: { actor: { select: { firstName: true, lastName: true, role: true } } } },
    photos: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true, createdAt: true }, orderBy: { createdAt: 'asc' } },
  });
  // Admins see whether the actual cost is already recorded as an expense.
  if (req.user.role === 'ADMIN') row.expense = await prisma.expense.findUnique({ where: { workOrderId: rId }, select: { id: true, amount: true, date: true } });
  // Residents do not see cost figures or vendor contact details.
  if (!isStaff(req.user)) {
    delete row.costEstimate;
    delete row.costActual;
    if (row.vendor) row.vendor = { name: row.vendor.name, trade: row.vendor.trade };
  }
  res.json(row);
});

router.post('/', requireAuth, async (req, res) => {
  if (!isMember(req.user) && !isStaff(req.user)) throw badRequest('Only residents, landlords and the facility team can raise work orders');
  const body = parse(
    z.object({
      category: z.enum(CATEGORIES),
      title: text(120),
      description: text(4000),
      priority: z.enum(PRIORITIES).default('NORMAL'),
      unitId: id.optional(),
      location: optionalText(120),
    }),
    req.body,
  );
  const unit = await resolveUnitFor(req.user, body.unitId ?? null);
  const row = await transaction(async (tx) => {
    const r = await tx.serviceRequest.create({
      data: { userId: req.user.id, category: body.category, title: body.title, description: body.description, priority: body.priority, unitId: unit?.id ?? null, location: body.location },
    });
    await tx.workOrderEvent.create({ data: { requestId: r.id, kind: 'created', toStatus: 'OPEN', actorId: req.user.id, note: `${body.priority.toLowerCase()} priority` } });
    return r;
  });
  res.status(201).json(row);
});

router.patch('/:id', requireFacility, async (req, res) => {
  const rId = parse(id, req.params.id);
  const body = parse(
    z.object({
      status: z.enum(STATUSES).optional(),
      priority: z.enum(PRIORITIES).optional(),
      vendorId: id.nullable().optional(),
      assigneeId: id.nullable().optional(),
      scheduledFor: z.coerce.date().nullable().optional(),
      costEstimate: kobo.nullable().optional(),
      costActual: z.number().int().min(0).max(10_000_000_000).nullable().optional(),
      adminNote: optionalText(2000),
      note: optionalText(2000),
    }),
    req.body,
  );
  const { row, statusChanged } = await transaction(async (tx) => {
    const [locked] = await tx.$queryRaw`SELECT id FROM "ServiceRequest" WHERE id = ${rId} FOR UPDATE`;
    if (!locked) throw notFound('Work order not found');
    const before = await tx.serviceRequest.findUnique({ where: { id: rId }, include: { vendor: true, assignee: true } });
    if (body.assigneeId) {
      const a = await tx.user.findFirst({ where: { id: body.assigneeId, role: { in: ['ADMIN', 'FACILITY_MANAGER'] }, isActive: true } });
      if (!a) throw badRequest('assigneeId: pick a member of the facility team');
    }
    if (body.vendorId) {
      const v = await tx.vendor.findFirst({ where: { id: body.vendorId, isActive: true } });
      if (!v) throw badRequest('vendorId: vendor not found');
    }
    const data = {};
    const events = [];
    const ev = (kind, note, extra = {}) => events.push({ requestId: rId, kind, note, actorId: req.user.id, ...extra });
    if (body.status && body.status !== before.status) {
      data.status = body.status;
      if (body.status === 'RESOLVED') data.resolvedAt = new Date();
      if (body.status === 'OPEN' || body.status === 'IN_PROGRESS') data.resolvedAt = null;
      ev('status', body.note ?? null, { fromStatus: before.status, toStatus: body.status });
    }
    if (body.priority && body.priority !== before.priority) {
      data.priority = body.priority;
      ev('priority', `${before.priority} → ${body.priority}`);
    }
    if ('vendorId' in body && body.vendorId !== before.vendorId) {
      data.vendorId = body.vendorId;
      const v = body.vendorId ? await tx.vendor.findUnique({ where: { id: body.vendorId } }) : null;
      ev('assigned', v ? `Vendor: ${v.name} (${v.trade})` : 'Vendor removed');
    }
    if ('assigneeId' in body && body.assigneeId !== before.assigneeId) {
      data.assigneeId = body.assigneeId;
      const a = body.assigneeId ? await tx.user.findUnique({ where: { id: body.assigneeId } }) : null;
      ev('assigned', a ? `Assigned to ${a.firstName} ${a.lastName}` : 'Unassigned');
    }
    if ('scheduledFor' in body && String(body.scheduledFor ?? '') !== String(before.scheduledFor ?? '')) {
      data.scheduledFor = body.scheduledFor;
      ev('scheduled', body.scheduledFor ? `Scheduled for ${body.scheduledFor.toISOString()}` : 'Schedule cleared');
    }
    for (const k of ['costEstimate', 'costActual']) {
      if (k in body && body[k] !== before[k]) {
        data[k] = body[k];
        ev('cost', `${k === 'costEstimate' ? 'Estimate' : 'Actual cost'}: ${body[k] == null ? 'cleared' : `₦${(body[k] / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })}`}`);
      }
    }
    if (body.adminNote !== undefined && body.adminNote !== before.adminNote) data.adminNote = body.adminNote;
    if (body.note && !data.status) ev('comment', body.note);
    if (!Object.keys(data).length && !events.length) throw badRequest('Nothing to change');
    const r = await tx.serviceRequest.update({ where: { id: rId }, data, include: listInclude });
    if (events.length) await tx.workOrderEvent.createMany({ data: events });
    if (data.costActual !== undefined || data.costEstimate !== undefined) {
      await audit(req, 'work_order.cost', 'ServiceRequest', rId, { costEstimate: { from: before.costEstimate, to: r.costEstimate }, costActual: { from: before.costActual, to: r.costActual } }, tx);
    }
    return { row: r, statusChanged: data.status };
  });
  if (statusChanged) {
    await prisma.notification.create({
      data: { userId: row.userId, title: `Work order #${row.id}: ${statusChanged.replace('_', ' ').toLowerCase()}`, body: row.title, link: `/work-orders?open=${row.id}` },
    });
  }
  res.json(row);
});

router.post('/:id/comments', requireAuth, async (req, res) => {
  const rId = parse(id, req.params.id);
  const { note } = parse(z.object({ note: text(2000) }), req.body);
  const row = await loadVisible(req.user, rId);
  const ev = await prisma.workOrderEvent.create({ data: { requestId: row.id, kind: 'comment', note, actorId: req.user.id } });
  await prisma.serviceRequest.update({ where: { id: rId }, data: { updatedAt: new Date() } });
  res.status(201).json(ev);
});

// The person who raised it may close it themselves (fixed, or no longer needed).
router.post('/:id/close', requireAuth, async (req, res) => {
  const rId = parse(id, req.params.id);
  const { note } = parse(z.object({ note: optionalText(500) }), req.body ?? {});
  const row = await transaction(async (tx) => {
    const [locked] = await tx.$queryRaw`SELECT id FROM "ServiceRequest" WHERE id = ${rId} AND "userId" = ${req.user.id} FOR UPDATE`;
    if (!locked) throw notFound('Work order not found');
    const before = await tx.serviceRequest.findUnique({ where: { id: rId } });
    if (before.status === 'CLOSED') throw conflict('This work order is already closed');
    const r = await tx.serviceRequest.update({ where: { id: rId }, data: { status: 'CLOSED', resolvedAt: before.resolvedAt ?? new Date() } });
    await tx.workOrderEvent.create({ data: { requestId: rId, kind: 'status', fromStatus: before.status, toStatus: 'CLOSED', note: note ?? 'Closed by the requester', actorId: req.user.id } });
    return r;
  });
  res.json(row);
});

// ---- Photos -------------------------------------------------------------------------

const IMAGE_TYPES = [
  { mime: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/webp', test: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
];
/** The image type from its bytes (never the name or the browser's claim), or null. */
export const detectImage = (buf) => (buf?.length >= 12 ? IMAGE_TYPES.find((t) => t.test(buf))?.mime ?? null : null);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_PHOTO, files: 3 } });

router.post('/:id/photos', requireAuth, upload.array('photos', 3), async (req, res) => {
  const rId = parse(id, req.params.id);
  const row = await loadVisible(req.user, rId);
  if (!isStaff(req.user) && row.userId !== req.user.id) throw notFound('Work order not found');
  const files = req.files || [];
  if (!files.length) throw badRequest('Choose at least one photo');
  if (row._count.photos + files.length > MAX_PHOTOS) throw badRequest(`A work order can hold at most ${MAX_PHOTOS} photos`);
  const typed = files.map((f) => ({ f, mime: detectImage(f.buffer) }));
  const bad = typed.find((t) => !t.mime);
  if (bad) throw badRequest(`${bad.f.originalname} is not a JPEG, PNG or WebP photo`);
  await transaction(async (tx) => {
    for (const { f, mime } of typed) {
      await tx.workOrderPhoto.create({ data: { requestId: rId, originalName: f.originalname.slice(0, 200), mimeType: mime, sizeBytes: f.size, content: f.buffer, uploadedById: req.user.id } });
    }
    await tx.workOrderEvent.create({ data: { requestId: rId, kind: 'photo', note: `${files.length} photo${files.length > 1 ? 's' : ''} added`, actorId: req.user.id } });
  });
  res.status(201).json({ added: files.length });
});

router.get('/:id/photos/:photoId', requireAuth, async (req, res) => {
  const rId = parse(id, req.params.id);
  const pId = parse(id, req.params.photoId);
  await loadVisible(req.user, rId);
  const photo = await prisma.workOrderPhoto.findFirst({ where: { id: pId, requestId: rId } });
  if (!photo) throw notFound('Photo not found');
  res.set({ 'Content-Type': photo.mimeType, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline' }).send(Buffer.from(photo.content));
});
