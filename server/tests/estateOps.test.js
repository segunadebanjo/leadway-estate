import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { anon, createUser, login, prisma, setup } from './helpers.js';
import { entryState, maskFromDays } from '../src/services/passes.js';
import { slotProblem } from '../src/services/bookings.js';
import { utilityCharge } from '../src/routes/utilities.js';
import { runBilling } from '../src/services/billing.js';
import { addDays, todayIso } from '../src/lib/dates.js';

let ctx;
beforeEach(async () => {
  ctx = await setup({ residents: 2 });
});
after(() => prisma.$disconnect());

/** Block "Court A" with units 1 and 2; residents[0] lives in unit 1. */
async function estate() {
  const block = await prisma.block.create({ data: { name: 'Court A', kind: 'COURT' } });
  const u1 = await prisma.unit.create({ data: { blockId: block.id, label: '1' } });
  const u2 = await prisma.unit.create({ data: { blockId: block.id, label: '2' } });
  await prisma.occupancy.create({ data: { unitId: u1.id, userId: ctx.residents[0].id, kind: 'OWNER', startDate: new Date('2025-01-01') } });
  await prisma.occupancy.create({ data: { unitId: u2.id, userId: ctx.residents[1].id, kind: 'OWNER', startDate: new Date('2025-01-01') } });
  return { block, u1, u2 };
}

// ---- RBAC ----------------------------------------------------------------------------

test('RBAC: each role reaches only its own workspace', async () => {
  const { u1 } = await estate();
  const fm = await login(await createUser({ role: 'FACILITY_MANAGER' }));
  const guard = await login(await createUser({ role: 'SECURITY' }));
  const res = await login(ctx.residents[0]);
  const landlord = await login(await createUser({ role: 'LANDLORD' }));

  // Admin-only money and setup.
  for (const a of [fm, guard, res, landlord]) {
    assert.equal((await a.get('/api/utilities')).status, 403);
    assert.equal((await a.get('/api/ledger/invoices')).status, 403);
    assert.equal((await a.post('/api/units', { blockId: u1.blockId, label: '9' })).status, 403);
  }
  // Facility team: work orders, vendors, amenities; not the gate or money.
  assert.equal((await fm.get('/api/work-orders/vendors')).status, 200);
  assert.equal((await fm.post('/api/amenities', { name: 'Hall' })).status, 201);
  assert.equal((await fm.get('/api/units')).status, 200);
  assert.equal((await fm.get('/api/visitors')).status, 403);
  assert.equal((await fm.get('/api/security/handovers')).status, 403);
  // Security: the gate and handovers; not vendors or bookings approval.
  assert.equal((await guard.get('/api/visitors')).status, 200);
  assert.equal((await guard.get('/api/security/handovers')).status, 200);
  assert.equal((await guard.get('/api/work-orders/vendors')).status, 403);
  assert.equal((await guard.post('/api/amenities/bookings/1/approve', {})).status, 403);
  // Members: their own things only.
  assert.equal((await res.get('/api/units')).status, 403);
  assert.equal((await res.patch('/api/work-orders/1', { status: 'CLOSED' })).status, 403);
  assert.equal((await landlord.post('/api/visitors', { visitorName: 'Guest' })).status, 201, 'landlords issue passes like residents');
  assert.equal((await anon().get('/api/work-orders')).status, 401);
});

test('gate host search: security finds active members without money details; members and facility managers cannot', async () => {
  const guard = await login(await createUser({ role: 'SECURITY' }));
  const fm = await login(await createUser({ role: 'FACILITY_MANAGER' }));
  await prisma.user.update({ where: { id: ctx.residents[1].id }, data: { isActive: false } });
  const r = await guard.get('/api/visitors/hosts?q=Res');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.rows.map((x) => x.id), [ctx.residents[0].id], 'active members only');
  assert.deepEqual(Object.keys(r.body.rows[0]).sort(), ['firstName', 'id', 'isActive', 'lastName', 'membershipId', 'plotNumber', 'street']);
  assert.equal((await ctx.adminAgent.get('/api/visitors/hosts?q=Res')).status, 200);
  assert.equal((await (await login(ctx.residents[0])).get('/api/visitors/hosts?q=Res')).status, 403);
  assert.equal((await fm.get('/api/visitors/hosts?q=Res')).status, 403);
  assert.equal((await anon().get('/api/visitors/hosts?q=Res')).status, 401);
});

test('RBAC: role and ids in the body are ignored; a role change is audited and signs the user out', async () => {
  await estate();
  const res = await login(ctx.residents[0]);
  // A resident cannot make themself staff through any field they send.
  await res.patch('/api/me/profile', { phone: '0801', role: 'ADMIN' });
  assert.equal((await prisma.user.findUnique({ where: { id: ctx.residents[0].id } })).role, 'RESIDENT');
  // Work order created "for" someone else is still the caller's.
  const wo = await res.post('/api/work-orders', { category: 'Water', title: 'Leak', description: 'Pipe', userId: ctx.residents[1].id });
  assert.equal(wo.status, 201);
  assert.equal(wo.body.userId, ctx.residents[0].id);

  const r = await ctx.adminAgent.patch(`/api/residents/${ctx.residents[0].id}`, { role: 'LANDLORD' });
  assert.equal(r.status, 200);
  const entry = await prisma.auditLog.findFirst({ where: { action: 'member.role_change', entityId: String(ctx.residents[0].id) } });
  assert.deepEqual(entry.details, { from: 'RESIDENT', to: 'LANDLORD' });
  assert.equal((await res.get('/api/me/summary')).status, 401, 'old session no longer works');
});

test('landlords are billed like residents', async () => {
  const landlord = await createUser({ role: 'LANDLORD' });
  await runBilling(new Date('2026-03-05T10:00:00Z'));
  assert.equal(await prisma.invoice.count({ where: { userId: landlord.id } }), 1);
});

// ---- Units and scoping ----------------------------------------------------------------

test('unit scoping: members use only their own units; owners see their tenants', async () => {
  const { u1, u2 } = await estate();
  const a = await login(ctx.residents[0]);
  assert.equal((await a.post('/api/visitors', { visitorName: 'X', unitId: u2.id })).status, 403, "cannot issue a pass for someone else's unit");
  const ok = await a.post('/api/visitors', { visitorName: 'X', unitId: u1.id });
  assert.equal(ok.body.unitId, u1.id);
  assert.equal((await a.get(`/api/units/${u2.id}`)).status, 404);
  assert.equal((await a.get(`/api/units/${u1.id}`)).status, 200);

  // Owner lets unit 1 to a tenant; the owner sees the tenant and the tenant's repairs.
  const tenant = await createUser({ firstName: 'Tolu', lastName: 'Tenant' });
  const occ = await ctx.adminAgent.post(`/api/units/${u1.id}/occupancies`, { userId: tenant.id, kind: 'TENANT' });
  assert.equal(occ.status, 201);
  assert.equal((await prisma.user.findUnique({ where: { id: tenant.id } })).plotNumber, '1', 'printed address follows the unit');
  const mine = await a.get('/api/units/mine');
  assert.equal(mine.body.rows[0].occupants[0].user.firstName, 'Tolu');
  const t = await login(tenant);
  const wo = await t.post('/api/work-orders', { category: 'Plumbing', title: 'Tap', description: 'Drips' });
  assert.equal(wo.body.unitId, u1.id);
  assert.equal((await a.get(`/api/work-orders/${wo.body.id}`)).status, 200, 'owner follows repairs to their unit');
  assert.equal((await (await login(ctx.residents[1])).get(`/api/work-orders/${wo.body.id}`)).status, 404);

  // Ending the tenancy keeps history; a second open occupancy is refused.
  assert.equal((await ctx.adminAgent.post(`/api/units/${u1.id}/occupancies`, { userId: tenant.id, kind: 'TENANT' })).status, 409);
  assert.equal((await ctx.adminAgent.post(`/api/units/occupancies/${occ.body.id}/end`, { reason: 'Moved out' })).status, 200);
  const detail = await ctx.adminAgent.get(`/api/units/${u1.id}`);
  assert.equal(detail.body.occupancies.length, 2);
  assert.equal((await t.post('/api/work-orders', { category: 'Plumbing', title: 'Again', description: 'x', unitId: u1.id })).status, 403);
});

test('backfill: units and occupancy are built from plot and street, and re-running adds nothing', async () => {
  await prisma.user.update({ where: { id: ctx.residents[0].id }, data: { plotNumber: '7', street: 'Palm Close', occupancyType: 'TENANT' } });
  await prisma.user.update({ where: { id: ctx.residents[1].id }, data: { plotNumber: '7', street: 'Palm Close' } });
  const sql = fs.readFileSync(new URL('../prisma/migrations/0007_estate_operations/migration.sql', import.meta.url), 'utf8');
  const backfill = sql.slice(sql.indexOf('-- ---- Backfill')).split(/;\s*\n/).filter((s) => s.includes('INSERT'));
  for (let run = 0; run < 2; run++) for (const stmt of backfill) await prisma.$executeRawUnsafe(stmt);
  const units = await prisma.unit.findMany({ include: { block: true, occupancies: true } });
  assert.equal(units.length, 1);
  assert.equal(units[0].block.name, 'Palm Close');
  assert.deepEqual(units[0].occupancies.map((o) => o.kind).sort(), ['OWNER', 'TENANT']);
});

// ---- Visitor passes ------------------------------------------------------------------------

test('pass rules: expiry, recurring weekdays and hours (estate time)', () => {
  // 2026-12-07 is a Monday; 08:30 UTC is 09:30 in Lagos.
  const now = new Date('2026-12-07T08:30:00Z');
  const base = { status: 'ACTIVE', onSite: false, validFrom: new Date('2026-12-01'), validUntil: new Date('2026-12-31') };
  assert.equal(entryState(base, now), 'OK');
  assert.equal(entryState({ ...base, validUntil: new Date('2026-12-07T08:00:00Z') }, now), 'EXPIRED');
  assert.equal(entryState({ ...base, validFrom: new Date('2026-12-08') }, now), 'NOT_YET_VALID');
  assert.equal(entryState({ ...base, status: 'CHECKED_OUT' }, now), 'USED');
  const cleaner = { ...base, recurring: true, daysMask: maskFromDays([0, 2, 4]), windowStart: '09:00', windowEnd: '17:00' };
  assert.equal(entryState(cleaner, now), 'OK');
  assert.equal(entryState(cleaner, new Date('2026-12-07T07:30:00Z')), 'OUTSIDE_HOURS', '08:30 Lagos is before 09:00');
  assert.equal(entryState(cleaner, new Date('2026-12-08T10:00:00Z')), 'WRONG_DAY', 'Tuesday');
  assert.equal(entryState({ ...cleaner, onSite: true }, now), 'ON_SITE');
});

test('passes: recurring pass checks in on each visit; overrides need a reason and are audited; revoked passes are dead', async () => {
  await estate();
  const res = await login(ctx.residents[0]);
  const guard = await login(await createUser({ role: 'SECURITY' }));
  const all = [0, 1, 2, 3, 4, 5, 6];
  const pass = (await res.post('/api/visitors', { visitorName: 'Cleaner', kind: 'STAFF', recurring: true, days: all, windowStart: '00:00', windowEnd: '23:59', durationDays: 30 })).body;
  assert.equal(pass.recurring, true);
  assert.ok(pass.qrToken, 'host gets the QR token');
  assert.equal((await res.get(`/api/visitors/${pass.id}/qr.svg`)).headers['content-type'], 'image/svg+xml; charset=utf-8');
  // The QR token works at the gate like the code.
  assert.equal((await guard.post('/api/visitors/verify', { code: `LWE:${pass.qrToken}` })).body.id, pass.id);

  for (let visit = 0; visit < 2; visit++) {
    assert.equal((await guard.post(`/api/visitors/${pass.id}/check-in`)).status, 200);
    assert.equal((await guard.post(`/api/visitors/${pass.id}/check-in`)).status, 409, 'already on site');
    assert.equal((await guard.post(`/api/visitors/${pass.id}/check-out`)).status, 200);
  }
  assert.equal(await prisma.gateLog.count({ where: { passId: pass.id } }), 4);

  // An expired one-time pass: refused, then let in on an override with a reason.
  const late = (await res.post('/api/visitors', { visitorName: 'Late' })).body;
  await prisma.visitorPass.update({ where: { id: late.id }, data: { validUntil: new Date(Date.now() - 60_000) } });
  const refused = await guard.post(`/api/visitors/${late.id}/check-in`);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.details.canOverride, true);
  assert.equal((await guard.post(`/api/visitors/${late.id}/check-in`, { override: true })).status, 400, 'reason required');
  assert.equal((await guard.post(`/api/visitors/${late.id}/check-in`, { override: true, reason: 'Host confirmed by phone' })).status, 200);
  const log = await prisma.gateLog.findFirst({ where: { passId: late.id } });
  assert.equal(log.override, true);
  assert.ok(await prisma.auditLog.findFirst({ where: { action: 'pass.override', entityId: String(late.id) } }));

  // Revoked passes cannot be used or overridden.
  const p3 = (await res.post('/api/visitors', { visitorName: 'Bad' })).body;
  assert.equal((await guard.post(`/api/visitors/${p3.id}/revoke`, { reason: 'Host asked' })).status, 200);
  assert.equal((await guard.post(`/api/visitors/${p3.id}/check-in`, { override: true, reason: 'try' })).status, 409);
  assert.equal((await guard.post('/api/visitors/verify', { code: p3.code })).status, 404);
  assert.ok(await prisma.auditLog.findFirst({ where: { action: 'pass.revoke' } }));
});

// ---- Billing ----------------------------------------------------------------------------

test('utility charge: consumption × rate in exact kobo, rounded half up', () => {
  assert.equal(utilityCharge(10_000, 12_550, 7_500), 191_250); // 25.50 units × ₦75 = ₦1,912.50
  assert.equal(utilityCharge(0, 1, 50), 1); // 0.01 × 50 kobo = 0.5 kobo → 1
  assert.equal(utilityCharge(0, 1, 49), 0);
  assert.throws(() => utilityCharge(200, 100, 1));
});

test('utility reading bills the resident tenant once, and the bill shows in their balance and ageing', async () => {
  const { u1 } = await estate();
  const tenant = await createUser({ firstName: 'Ten', lastName: 'Ant' });
  await prisma.occupancy.create({ data: { unitId: u1.id, userId: tenant.id, kind: 'TENANT', startDate: new Date('2026-01-01') } });
  const water = await prisma.feeType.create({ data: { code: 'WATER', name: 'Water', amount: 7_500, frequency: 'ONE_OFF', category: 'WATER' } });
  const body = { unitId: u1.id, feeTypeId: water.id, period: '2026-10', previousReading: '100.00', currentReading: '125.50', dueDate: '2026-11-01' };
  const r = await ctx.adminAgent.post('/api/utilities', body);
  assert.equal(r.status, 201);
  assert.equal(r.body.amount, 191_250);
  assert.equal(r.body.userId, tenant.id);
  assert.equal((await ctx.adminAgent.post('/api/utilities', body)).status, 409, 'one reading per meter per month');
  // Next month's previous reading comes from the last one.
  const next = await ctx.adminAgent.post('/api/utilities', { ...body, period: '2026-11', previousReading: undefined, currentReading: '130' });
  assert.equal(next.body.amount, 4.5 * 7_500);
  // Part-pay, then the balance and the ageing report agree.
  const inv = await prisma.invoice.findUnique({ where: { id: r.body.invoiceId } });
  await ctx.adminAgent.post('/api/payments/receive', { userId: tenant.id, amount: 100_000, method: 'CASH', paidAt: todayIso(), invoiceIds: [inv.id] });
  const after = await prisma.invoice.findUnique({ where: { id: inv.id } });
  assert.equal(after.status, 'PARTIAL');
  assert.equal(after.amount - after.amountPaid, 91_250);
  const ageing = await ctx.adminAgent.get('/api/reports/outstanding');
  const row = ageing.body.rows.find((x) => x.userId === tenant.id);
  assert.equal(row.total, 91_250 + 33_750);
});

// ---- Amenity bookings ---------------------------------------------------------------------

async function hall(over = {}) {
  return prisma.amenity.create({ data: { name: `Hall ${Math.random()}`, openTime: '07:00', closeTime: '22:00', maxHours: 4, fee: 500_000, deposit: 1_000_000, ...over } });
}

test('booking slot rules', () => {
  const a = { name: 'Hall', openTime: '07:00', closeTime: '22:00', maxHours: 4, maxAdvanceDays: 30 };
  const day = addDays(todayIso(), 2);
  assert.equal(slotProblem(a, day, '10:00', '12:00'), null);
  assert.match(slotProblem(a, day, '06:00', '08:00'), /open/);
  assert.match(slotProblem(a, day, '10:00', '15:00'), /at most 4/);
  assert.match(slotProblem(a, day, '12:00', '11:00'), /after/);
  assert.match(slotProblem(a, addDays(todayIso(), 40), '10:00', '11:00'), /30 days/);
  assert.match(slotProblem(a, addDays(todayIso(), -1), '10:00', '11:00'), /future/);
});

test('bookings: concurrent overlapping requests — exactly one wins; adjacent slots are fine', async () => {
  await estate();
  const a = await hall();
  const day = addDays(todayIso(), 3);
  const r0 = await login(ctx.residents[0]);
  const r1 = await login(ctx.residents[1]);
  const results = await Promise.all([
    r0.post('/api/amenities/bookings', { amenityId: a.id, date: day, start: '10:00', end: '12:00' }),
    r1.post('/api/amenities/bookings', { amenityId: a.id, date: day, start: '11:00', end: '13:00' }),
    r1.post('/api/amenities/bookings', { amenityId: a.id, date: day, start: '10:30', end: '11:30' }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409]);
  const winner = results.find((r) => r.status === 201).body;
  const adjacentStart = winner.endsAt; // touching end-to-start is allowed
  const t = new Date(adjacentStart).toLocaleTimeString('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit', minute: '2-digit' });
  assert.equal((await r0.post('/api/amenities/bookings', { amenityId: a.id, date: day, start: t, end: '15:00' })).status, 201);
  // The database refuses an overlap even when the API is bypassed.
  await assert.rejects(
    prisma.amenityBooking.create({ data: { amenityId: a.id, userId: ctx.residents[1].id, startsAt: new Date(winner.startsAt), endsAt: new Date(winner.endsAt), status: 'PENDING' } }),
    /AmenityBooking_no_overlap|exclusion|23P01/,
  );
});

test('bookings: fee invoice on confirmation, approval flow, cancelling frees the slot and reverses the fee', async () => {
  await estate();
  const a = await hall({ requiresApproval: true });
  const fm = await login(await createUser({ role: 'FACILITY_MANAGER' }));
  const r0 = await login(ctx.residents[0]);
  const day = addDays(todayIso(), 5);
  const b = (await r0.post('/api/amenities/bookings', { amenityId: a.id, date: day, start: '14:00', end: '16:00', guests: 40 })).body;
  assert.equal(b.status, 'PENDING');
  assert.equal(b.invoiceId, null, 'nothing billed until approved');
  const ok = await fm.post(`/api/amenities/bookings/${b.id}/approve`, {});
  assert.equal(ok.body.status, 'APPROVED');
  assert.equal(ok.body.depositStatus, 'HELD');
  const inv = await prisma.invoice.findUnique({ where: { id: ok.body.invoiceId } });
  assert.equal(inv.amount, 500_000);
  assert.equal(inv.userId, ctx.residents[0].id);
  // Someone else cannot cancel it; the owner can, and the fee is reversed.
  assert.equal((await (await login(ctx.residents[1])).post(`/api/amenities/bookings/${b.id}/cancel`, { reason: 'x' })).status, 404);
  const c = await r0.post(`/api/amenities/bookings/${b.id}/cancel`, { reason: 'Plans changed' });
  assert.equal(c.body.status, 'CANCELLED');
  assert.equal((await prisma.invoice.findUnique({ where: { id: inv.id } })).status, 'VOID');
  // The slot is free again.
  assert.equal((await r0.post('/api/amenities/bookings', { amenityId: a.id, date: day, start: '14:00', end: '16:00' })).status, 201);
});

// ---- Incidents, handovers, audit ----------------------------------------------------------

test('incidents: residents report and see only their own; security works them; notes are append-only', async () => {
  const res = await login(ctx.residents[0]);
  const guardUser = await createUser({ role: 'SECURITY' });
  const guard = await login(guardUser);
  const inc = await res.post('/api/security/incidents', { title: 'Car broken into', description: 'Window smashed', category: 'Burglary', severity: 'HIGH', location: 'Court A' });
  assert.equal(inc.status, 201);
  assert.equal(await prisma.notification.count({ where: { userId: guardUser.id } }), 1, 'high severity alerts security');
  assert.equal((await (await login(ctx.residents[1])).get(`/api/security/incidents/${inc.body.id}`)).status, 404);
  assert.equal((await res.patch(`/api/security/incidents/${inc.body.id}`, { status: 'CLOSED' })).status, 403);
  assert.equal((await guard.patch(`/api/security/incidents/${inc.body.id}`, { status: 'RESOLVED' })).status, 400, 'resolution required');
  assert.equal((await guard.patch(`/api/security/incidents/${inc.body.id}`, { status: 'RESOLVED', resolution: 'Police report filed' })).status, 200);
  const note = await prisma.incidentNote.findFirst({ where: { incidentId: inc.body.id } });
  await assert.rejects(prisma.incidentNote.update({ where: { id: note.id }, data: { note: 'edited' } }), /cannot be changed/);
  await assert.rejects(prisma.incidentNote.delete({ where: { id: note.id } }), /cannot be deleted/);

  // Handover: written by one guard, acknowledged once by another.
  const g2 = await login(await createUser({ role: 'SECURITY' }));
  const h = await guard.post('/api/security/handovers', { shiftStart: new Date(Date.now() - 8 * 3600_000), shiftEnd: new Date(), summary: 'Quiet night' });
  assert.equal((await guard.post(`/api/security/handovers/${h.body.id}/acknowledge`)).status, 409, 'not your own');
  assert.equal((await g2.post(`/api/security/handovers/${h.body.id}/acknowledge`)).status, 200);
  await assert.rejects(prisma.shiftHandover.update({ where: { id: h.body.id }, data: { summary: 'changed' } }), /cannot be changed/);
});

test('audit log, gate log and work order timeline are append-only; deleting a user only blanks the actor', async () => {
  const res = await login(ctx.residents[0]);
  await ctx.adminAgent.patch(`/api/residents/${ctx.residents[0].id}`, { phone: '0809' });
  const entry = await prisma.auditLog.findFirst({ where: { action: 'member.update' } });
  await assert.rejects(prisma.auditLog.update({ where: { id: entry.id }, data: { action: 'nothing' } }), /cannot be changed/);
  await assert.rejects(prisma.auditLog.delete({ where: { id: entry.id } }), /cannot be deleted/);
  const wo = (await res.post('/api/work-orders', { category: 'Roads', title: 'Pothole', description: 'Deep' })).body;
  const ev = await prisma.workOrderEvent.findFirst({ where: { requestId: wo.id } });
  await assert.rejects(prisma.workOrderEvent.update({ where: { id: ev.id }, data: { note: 'x' } }), /cannot be changed/);
  await assert.rejects(prisma.workOrderEvent.delete({ where: { id: ev.id } }), /cannot be deleted/);
  // A deleted parent takes its timeline with it; an admin deletion blanks the actor.
  await prisma.serviceRequest.delete({ where: { id: wo.id } });
  const temp = await createUser({ role: 'ADMIN' });
  await prisma.auditLog.create({ data: { actorId: temp.id, action: 'x', entity: 'Test' } });
  await prisma.user.delete({ where: { id: temp.id } });
  assert.equal((await prisma.auditLog.findFirst({ where: { action: 'x' } })).actorId, null);
});

test('work orders: triage, vendor, cost and status timeline; residents never see costs', async () => {
  const fmUser = await createUser({ role: 'FACILITY_MANAGER' });
  const fm = await login(fmUser);
  const res = await login(ctx.residents[0]);
  const wo = (await res.post('/api/work-orders', { category: 'Electricity', title: 'Street light out', description: 'Pole 4', priority: 'HIGH', location: 'Court A' })).body;
  const vendor = (await fm.post('/api/work-orders/vendors', { name: 'Bright Sparks', trade: 'Electrician', phone: '0802' })).body;
  const r = await fm.patch(`/api/work-orders/${wo.id}`, { status: 'IN_PROGRESS', vendorId: vendor.id, assigneeId: fmUser.id, costEstimate: 2_500_000 });
  assert.equal(r.status, 200);
  assert.equal((await fm.patch(`/api/work-orders/${wo.id}`, { assigneeId: ctx.residents[1].id })).status, 400, 'only facility staff can be assignees');
  await fm.patch(`/api/work-orders/${wo.id}`, { status: 'RESOLVED', costActual: 2_300_000, note: 'Bulb replaced' });
  const detail = (await fm.get(`/api/work-orders/${wo.id}`)).body;
  assert.deepEqual(detail.events.filter((e) => e.kind === 'status').map((e) => e.toStatus), ['IN_PROGRESS', 'RESOLVED']);
  assert.equal(detail.costActual, 2_300_000);
  const mine = (await res.get(`/api/work-orders/${wo.id}`)).body;
  assert.equal(mine.costActual, undefined);
  assert.equal(mine.vendor.phone, undefined);
  assert.equal(await prisma.notification.count({ where: { userId: ctx.residents[0].id, title: { contains: `#${wo.id}` } } }), 2);
  // Photos: real images only.
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4ee0000000049454e44ae426082', 'hex');
  const up = await res.raw.post(`/api/work-orders/${wo.id}/photos`).set('X-Requested-With', 'fetch').attach('photos', png, 'light.png');
  assert.equal(up.status, 201);
  const fake = await res.raw.post(`/api/work-orders/${wo.id}/photos`).set('X-Requested-With', 'fetch').attach('photos', Buffer.from('not an image at all'), 'x.png');
  assert.equal(fake.status, 400);
});

test('notices: target courts, count read receipts', async () => {
  const { block } = await estate();
  const r = await ctx.adminAgent.post('/api/broadcasts', { title: 'Court A water off', body: 'Tomorrow 9-12', audience: 'BLOCKS', blockIds: [block.id] });
  assert.equal(r.status, 201);
  assert.equal(r.body.recipients, 2);
  const res = await login(ctx.residents[0]);
  const n = (await res.get('/api/me/notifications')).body.rows[0];
  await res.post(`/api/me/notifications/${n.id}/read`);
  const list = await ctx.adminAgent.get('/api/broadcasts');
  assert.equal(list.body.rows[0].readCount, 1);
  const receipts = await ctx.adminAgent.get(`/api/broadcasts/${r.body.id}/receipts`);
  assert.equal(receipts.body.read, 1);
  assert.equal(receipts.body.total, 2);
});

test('work orders: only the requester can close their own; the close is on the timeline', async () => {
  const res = await login(ctx.residents[0]);
  const other = await login(ctx.residents[1]);
  const wo = (await res.post('/api/work-orders', { category: 'Water', title: 'Low pressure', description: 'Since Monday' })).body;
  assert.equal((await other.post(`/api/work-orders/${wo.id}/close`, {})).status, 404, 'another member cannot close it');
  const closed = await res.post(`/api/work-orders/${wo.id}/close`, { note: 'Fixed itself' });
  assert.equal(closed.status, 200);
  assert.equal(closed.body.status, 'CLOSED');
  assert.equal((await res.post(`/api/work-orders/${wo.id}/close`, {})).status, 409);
  const ev = await prisma.workOrderEvent.findFirst({ where: { requestId: wo.id, toStatus: 'CLOSED' } });
  assert.equal(ev.fromStatus, 'OPEN');
  assert.equal(ev.actorId, ctx.residents[0].id);
});
