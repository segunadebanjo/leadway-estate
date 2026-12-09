import { Router } from 'express';
import { prisma, isUniqueViolation, lockMember, transaction } from '../db.js';
import { audit } from '../lib/audit.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { dateOnly, addDays, todayIso } from '../lib/dates.js';
import { MAX_AMOUNT } from '../lib/money.js';
import { id, isoDate, pageQuery, paging, parse, z } from '../lib/validate.js';
import { applyCredit } from '../services/ledger.js';
import { unitSelect } from '../services/units.js';

// Metered utilities (water, power): the office records a unit's meter reading
// for a month and the consumption is billed once, as an ordinary invoice, to
// the member who lives there (the tenant if any, else the owner).
export const router = Router();

const reading = z.union([z.number(), z.string().trim()]).transform((v, ctx) => {
  const m = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(String(v));
  if (!m) {
    ctx.addIssue({ code: 'custom', message: 'must be a meter reading with at most 2 decimals' });
    return z.NEVER;
  }
  return Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0')); // hundredths, exact
});

/** Consumption (hundredths of a unit) × rate (kobo per unit), rounded half up to whole kobo. */
export function utilityCharge(previousHundredths, currentHundredths, unitRate) {
  const used = currentHundredths - previousHundredths;
  if (used < 0) throw badRequest('currentReading: cannot be lower than the previous reading');
  return Math.floor((used * unitRate + 50) / 100);
}

const fromHundredths = (h) => (h / 100).toFixed(2);
const toHundredths = (d) => Math.round(Number(d) * 100); // Decimal(12,2) → exact integer

/** The member billed for a unit: a resident tenant, else a resident owner, else any owner. */
async function responsibleMember(tx, unitId) {
  const occ = await tx.occupancy.findMany({ where: { unitId, endDate: null, user: { isActive: true } }, orderBy: { startDate: 'asc' } });
  return (occ.find((o) => o.kind === 'TENANT' && o.residesHere) || occ.find((o) => o.kind === 'OWNER' && o.residesHere) || occ.find((o) => o.kind === 'OWNER'))?.userId ?? null;
}

router.get('/', async (req, res) => {
  const q = parse(pageQuery.extend({ period: z.string().regex(/^\d{4}-\d{2}$/).optional(), feeTypeId: id.optional(), unitId: id.optional() }), req.query);
  const where = { ...(q.period ? { period: q.period } : {}), ...(q.feeTypeId ? { feeTypeId: q.feeTypeId } : {}), ...(q.unitId ? { unitId: q.unitId } : {}) };
  const [total, rows, feeTypes] = await Promise.all([
    prisma.utilityReading.count({ where }),
    prisma.utilityReading.findMany({
      where,
      orderBy: [{ period: 'desc' }, { id: 'desc' }],
      include: { unit: { select: unitSelect }, feeType: { select: { id: true, name: true, category: true } }, user: { select: { id: true, membershipId: true, firstName: true, lastName: true } }, invoice: { select: { id: true, status: true, amountPaid: true } } },
      ...paging(q),
    }),
    prisma.feeType.findMany({ where: { category: { in: ['WATER', 'POWER'] }, isActive: true }, orderBy: { name: 'asc' } }),
  ]);
  res.json({ total, rows, feeTypes });
});

// The last reading of a meter, to pre-fill the next one.
router.get('/last', async (req, res) => {
  const q = parse(z.object({ unitId: id, feeTypeId: id }), req.query);
  const last = await prisma.utilityReading.findFirst({ where: q, orderBy: { period: 'desc' } });
  res.json({ last, responsibleUserId: await responsibleMember(prisma, q.unitId) });
});

router.post('/', async (req, res) => {
  const body = parse(
    z.object({
      unitId: id,
      feeTypeId: id,
      period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'must be a month like 2026-11'),
      previousReading: reading.optional(),
      currentReading: reading,
      // Defaults to the fee type's amount, which for water/power is the price per unit.
      unitRate: z.number().int('must be whole kobo').min(0).max(MAX_AMOUNT).optional(),
      dueDate: isoDate.optional(),
    }),
    req.body,
  );
  const ft = await prisma.feeType.findUnique({ where: { id: body.feeTypeId } });
  if (!ft || !['WATER', 'POWER'].includes(ft.category)) throw badRequest('feeTypeId: choose a water or power charge');
  body.unitRate ??= ft.amount;
  const unit = await prisma.unit.findUnique({ where: { id: body.unitId }, select: unitSelect });
  if (!unit) throw notFound('Unit not found');
  const userId = await responsibleMember(prisma, body.unitId);
  if (!userId) throw badRequest('Nobody occupies this unit, so there is no one to bill');
  try {
    const row = await transaction(async (tx) => {
      await lockMember(tx, userId);
      const last = await tx.utilityReading.findFirst({ where: { unitId: body.unitId, feeTypeId: body.feeTypeId, period: { lt: body.period } }, orderBy: { period: 'desc' } });
      const previous = body.previousReading ?? (last ? toHundredths(last.currentReading) : 0);
      const amount = utilityCharge(previous, body.currentReading, body.unitRate);
      const description = `${ft.name} ${body.period} (${unit.block.name} ${unit.label}): ${fromHundredths(body.currentReading - previous)} units × ₦${(body.unitRate / 100).toFixed(2)}`;
      let invoice = null;
      if (amount > 0) {
        invoice = await tx.invoice.create({
          data: { userId, feeTypeId: ft.id, unitId: body.unitId, period: `${body.period}#u${body.unitId}`, description, amount, dueDate: dateOnly(body.dueDate ?? addDays(todayIso(), 14)) },
        });
      }
      const r = await tx.utilityReading.create({
        data: { unitId: body.unitId, feeTypeId: ft.id, userId, period: body.period, previousReading: fromHundredths(previous), currentReading: fromHundredths(body.currentReading), unitRate: body.unitRate, amount, invoiceId: invoice?.id ?? null, createdById: req.user.id },
      });
      if (invoice) await applyCredit(tx, userId, req.user.id);
      await audit(req, 'utility.bill', 'UtilityReading', r.id, { unit: `${unit.block.name} ${unit.label}`, fee: ft.name, period: body.period, amount }, tx);
      return r;
    });
    res.status(201).json(row);
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('This meter already has a reading for that month');
    throw err;
  }
});
