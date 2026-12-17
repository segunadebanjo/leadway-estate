import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { anon, outbox, prisma, setup } from './helpers.js';

let ctx;
beforeEach(async () => {
  ctx = await setup({ residents: 0 });
});
after(() => prisma.$disconnect());

const body = (over = {}) => ({ firstName: 'Chidi', lastName: 'Okafor', email: `c${Math.random().toString(36).slice(2, 8)}@example.com`, phone: '08031234567', plotNumber: 'B12', street: 'Palm Close', occupancyType: 'OWNER', ...over });

const tokenFrom = (link) => new URL(link).searchParams.get('token');
const linkIn = (text) => text.match(/https?:\/\/\S+reset-password\?token=\S+/)[0];

test('creating a resident: membership ID, invitation link (no password), immediate billing', async () => {
  const r = await ctx.adminAgent.post('/api/residents', { ...body(), sendEmail: true });
  assert.equal(r.status, 201);
  assert.match(r.body.user.membershipId, /^LWE-\d{4}$/);
  assert.equal(r.body.emailed, true);
  assert.equal(r.body.setupLink, null, 'an emailed link is not shown to staff');
  assert.equal(r.body.temporaryPassword, undefined);
  assert.ok(r.body.invoicesCreated >= 1, 'billed for the current month at once');
  const mail = outbox.email.at(-1).text;
  assert.doesNotMatch(mail, /password:/i);
  // The link lets them choose their own password once, then they sign in with it.
  const token = tokenFrom(linkIn(mail));
  assert.equal((await anon().post('/api/auth/reset-password', { token, newPassword: 'short' })).status, 400);
  assert.equal((await anon().post('/api/auth/reset-password', { token, newPassword: 'green palm close 42' })).status, 200);
  assert.equal((await anon().post('/api/auth/reset-password', { token, newPassword: 'another long phrase 7' })).status, 400, 'once only');
  const login = await anon().post('/api/auth/login', { email: r.body.user.email, password: 'green palm close 42' });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.mustChangePassword, false);
  assert.ok(await prisma.auditLog.findFirst({ where: { action: 'auth.invite_accepted' } }));
});

test('an invitation link expires after 72 hours', async () => {
  const r = await ctx.adminAgent.post('/api/residents', { ...body(), sendEmail: false });
  const token = tokenFrom(r.body.setupLink);
  await prisma.passwordResetToken.updateMany({ where: { kind: 'invite', usedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await anon().post('/api/auth/reset-password', { token, newPassword: 'green palm close 42' })).status, 400);
});

test('membership IDs are sequential, unique under concurrency, and not editable', async () => {
  const results = await Promise.all(Array.from({ length: 12 }, () => ctx.adminAgent.post('/api/residents', body())));
  assert.ok(results.every((r) => r.status === 201));
  const ids = results.map((r) => r.body.user.membershipId);
  assert.equal(new Set(ids).size, 12);
  const one = results[0].body.user;
  const p = await ctx.adminAgent.patch(`/api/residents/${one.id}`, { membershipId: 'LWE-9999', firstName: 'Renamed' });
  assert.equal(p.status, 200);
  assert.equal(p.body.user.membershipId, one.membershipId);
  assert.equal(p.body.user.firstName, 'Renamed');
});

test('duplicate email is refused', async () => {
  const b = body();
  assert.equal((await ctx.adminAgent.post('/api/residents', b)).status, 201);
  const r = await ctx.adminAgent.post('/api/residents', { ...b, email: b.email.toUpperCase() });
  assert.equal(r.status, 409);
});

test('search by name, plot or membership ID (with or without the prefix)', async () => {
  const a = (await ctx.adminAgent.post('/api/residents', body({ firstName: 'Ngozi', plotNumber: 'C7' }))).body.user;
  await ctx.adminAgent.post('/api/residents', body({ firstName: 'Tunde' }));
  const num = String(Number(a.membershipId.slice(4)));
  for (const q of ['ngozi', 'C7', a.membershipId, num, `ngozi ${a.lastName}`]) {
    const r = await ctx.adminAgent.get(`/api/residents?q=${encodeURIComponent(q)}`);
    assert.ok(r.body.rows.some((x) => x.id === a.id), `found by ${q}`);
  }
});

test('reset password sends a new link, retires the old one and signs the member out', async () => {
  const created = (await ctx.adminAgent.post('/api/residents', body())).body;
  const r = await ctx.adminAgent.post(`/api/residents/${created.user.id}/reset-password`, { sendEmail: false });
  assert.equal(r.status, 200);
  assert.ok(r.body.setupLink);
  assert.notEqual(r.body.setupLink, created.setupLink);
  assert.equal((await anon().post('/api/auth/reset-password', { token: tokenFrom(created.setupLink), newPassword: 'green palm close 42' })).status, 400);
  assert.equal((await anon().post('/api/auth/reset-password', { token: tokenFrom(r.body.setupLink), newPassword: 'green palm close 42' })).status, 200);
  assert.equal((await anon().post('/api/auth/login', { email: created.user.email, password: 'green palm close 42' })).status, 200);
});

test('an admin cannot deactivate or demote themselves', async () => {
  assert.equal((await ctx.adminAgent.post(`/api/residents/${ctx.admin.id}/deactivate`)).status, 400);
  assert.equal((await ctx.adminAgent.patch(`/api/residents/${ctx.admin.id}`, { role: 'RESIDENT' })).status, 400);
});

test('member detail shows balance, invoices, payments and credit', async () => {
  const u = (await ctx.adminAgent.post('/api/residents', body())).body.user;
  const r = await ctx.adminAgent.get(`/api/residents/${u.id}`);
  assert.equal(r.status, 200);
  assert.ok(r.body.balance.outstanding > 0);
  assert.equal(r.body.invoices.length, r.body.balance.openInvoices);
});

test('changes to members are audited', async () => {
  const u = (await ctx.adminAgent.post('/api/residents', body())).body.user;
  await ctx.adminAgent.patch(`/api/residents/${u.id}`, { plotNumber: 'Z1' });
  const log = await ctx.adminAgent.get('/api/admin/audit?entity=User');
  const upd = log.body.rows.find((r) => r.action === 'member.update');
  assert.deepEqual(upd.details.plotNumber, { from: 'B12', to: 'Z1' });
  assert.equal(upd.actorId, ctx.admin.id);
});
