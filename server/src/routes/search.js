import { Router } from 'express';
import { prisma } from '../db.js';
import { parse, z } from '../lib/validate.js';
import { isMember, memberRole } from '../lib/roles.js';
import { requireAuth } from '../middleware/auth.js';

// Global search for the top bar. Each role searches only what it may open.
export const router = Router();

const ci = (q) => ({ contains: q, mode: 'insensitive' });

router.get('/', requireAuth, async (req, res) => {
  const { q } = parse(z.object({ q: z.string().trim().min(2, 'Type at least 2 characters').max(60) }), req.query);
  const role = req.user.role;
  const results = [];
  const add = (type, items) => results.push(...items.map((i) => ({ type, ...i })));
  const num = /^\d+$/.test(q) ? Number(q) : null;

  if (role === 'ADMIN' || role === 'SECURITY') {
    const people = await prisma.user.findMany({
      where: { role: memberRole, OR: [{ firstName: ci(q) }, { lastName: ci(q) }, { membershipId: ci(q) }, { phone: ci(q) }, { plotNumber: { equals: q, mode: 'insensitive' } }] },
      select: { id: true, membershipId: true, firstName: true, lastName: true, plotNumber: true, street: true },
      take: 6,
    });
    add('member', people.map((p) => ({ id: p.id, title: `${p.firstName} ${p.lastName}`, subtitle: [p.membershipId, p.plotNumber && (/^plot\b/i.test(p.plotNumber.trim()) ? p.plotNumber.trim() : `Plot ${p.plotNumber.trim()}`), p.street].filter(Boolean).join(' · '), href: role === 'ADMIN' ? `/admin/residents/${p.id}` : `/gate?q=${encodeURIComponent(p.lastName)}` })));
  }
  if (['ADMIN', 'SECURITY', 'FACILITY_MANAGER'].includes(role)) {
    const units = await prisma.unit.findMany({ where: { OR: [{ label: ci(q) }, { block: { name: ci(q) } }] }, include: { block: true }, take: 6 });
    add('unit', units.map((u) => ({ id: u.id, title: `${u.block.name} ${u.label}`, subtitle: u.unitType || 'Unit', href: `/units?open=${u.id}` })));
  }
  if (role === 'ADMIN' || role === 'SECURITY') {
    const passes = await prisma.visitorPass.findMany({ where: { OR: [{ code: q }, { visitorName: ci(q) }, { vehiclePlate: ci(q) }] }, orderBy: { createdAt: 'desc' }, take: 5 });
    add('pass', passes.map((p) => ({ id: p.id, title: p.visitorName, subtitle: `Code ${p.code} · ${p.status.toLowerCase().replace('_', ' ')}`, href: `/gate?q=${encodeURIComponent(p.code)}` })));
  }
  const workScope = ['ADMIN', 'FACILITY_MANAGER'].includes(role) ? {} : isMember(req.user) ? { userId: req.user.id } : null;
  if (workScope) {
    const work = await prisma.serviceRequest.findMany({ where: { ...workScope, OR: [{ title: ci(q) }, { location: ci(q) }, ...(num ? [{ id: num }] : [])] }, orderBy: { createdAt: 'desc' }, take: 5 });
    add('work_order', work.map((w) => ({ id: w.id, title: `#${w.id} ${w.title}`, subtitle: `${w.category} · ${w.status.toLowerCase().replace('_', ' ')}`, href: `/work-orders?open=${w.id}` })));
  }
  const incidentScope = ['ADMIN', 'SECURITY', 'FACILITY_MANAGER'].includes(role) ? {} : { reportedById: req.user.id };
  const incidents = await prisma.incident.findMany({ where: { ...incidentScope, OR: [{ title: ci(q) }, { location: ci(q) }] }, orderBy: { occurredAt: 'desc' }, take: 4 });
  add('incident', incidents.map((i) => ({ id: i.id, title: i.title, subtitle: `${i.category} · ${i.severity.toLowerCase()}`, href: `/incidents?open=${i.id}` })));
  const docs = await prisma.document.findMany({ where: { title: ci(q) }, select: { id: true, title: true, category: true }, take: 4 });
  add('document', docs.map((d) => ({ id: d.id, title: d.title, subtitle: d.category, href: `/documents?q=${encodeURIComponent(d.title)}` })));
  res.json({ results });
});
