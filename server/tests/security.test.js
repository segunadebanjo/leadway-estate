import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { MFA_SECRET, anon, createUser, login, mfaCode, outbox, prisma, resetDb, PASSWORD } from './helpers.js';
import { breachCheck, passwordProblem } from '../src/lib/auth.js';
import { codeFor, stepAt } from '../src/lib/totp.js';
import { sealPending, verifyChain } from '../src/services/auditChain.js';
import { LOCK_AFTER } from '../src/routes/auth.js';

beforeEach(resetDb);
after(() => prisma.$disconnect());

// ---- Passwords ---------------------------------------------------------------

test('password rules: long, not common, not the person\'s own name', () => {
  assert.match(passwordProblem('Short1!'), /at least 12/);
  assert.match(passwordProblem('password1234'), /too common/);
  assert.match(passwordProblem('aaaaaaaaaaaaaa'), /too few different/);
  assert.match(passwordProblem('chidiokafor12', { firstName: 'Chidi', lastName: 'Okafor', email: 'chidi@x.ng' }), /your name/);
  assert.equal(passwordProblem('green palm close 42', { firstName: 'Chidi' }), null);
});

test('a password found in data breaches is refused; the check fails open', async () => {
  const u = await createUser();
  const a = await login(u);
  const saved = { ...breachCheck };
  try {
    breachCheck.enabled = true;
    // SHA-1 of "green palm close 42": the lookup sees only the first five characters.
    let asked = null;
    breachCheck.lookup = async (prefix) => {
      asked = prefix;
      const crypto = await import('node:crypto');
      const h = crypto.createHash('sha1').update('green palm close 42').digest('hex').toUpperCase();
      return `${h.slice(5)}:12\r\nABCDEF0123456789ABCDEF0123456789ABC:0`;
    };
    const r = await a.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'green palm close 42' });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /breach/);
    assert.equal(asked.length, 5);
    breachCheck.lookup = async () => { throw new Error('offline'); };
    assert.equal((await a.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'green palm close 42' })).status, 200);
  } finally {
    Object.assign(breachCheck, saved);
  }
});

test('changing a password emails the owner and is audited', async () => {
  const u = await createUser();
  const a = await login(u);
  assert.equal((await a.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'short' })).status, 400);
  assert.equal((await a.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'green palm close 42' })).status, 200);
  assert.match(outbox.email.at(-1).subject, /password was changed/);
  assert.ok(await prisma.auditLog.findFirst({ where: { action: 'auth.password_changed', entityId: String(u.id) } }));
});

test('a temporary password from before invitations expires 72 hours after it was set', async () => {
  const u = await createUser({ mustChangePassword: true, passwordSetAt: new Date(Date.now() - 73 * 3600_000) });
  const r = await anon().post('/api/auth/login', { email: u.email, password: PASSWORD });
  assert.equal(r.status, 401);
  assert.match(r.body.error, /expired/);
  await prisma.user.update({ where: { id: u.id }, data: { passwordSetAt: new Date() } });
  assert.equal((await anon().post('/api/auth/login', { email: u.email, password: PASSWORD })).status, 200);
});

// ---- Lockout -----------------------------------------------------------------

test(`${LOCK_AFTER} wrong passwords lock the account for 15 minutes, even for the right password`, async () => {
  const u = await createUser();
  const a = anon();
  for (let i = 1; i < LOCK_AFTER; i++) assert.equal((await a.post('/api/auth/login', { email: u.email, password: 'wrong wrong wrong' })).status, 401);
  const locking = await a.post('/api/auth/login', { email: u.email, password: 'wrong wrong wrong' });
  assert.equal(locking.status, 429);
  assert.match(outbox.email.at(-1).subject, /locked/);
  const right = await a.post('/api/auth/login', { email: u.email, password: PASSWORD });
  assert.equal(right.status, 429, 'locked even with the right password');
  assert.equal(await prisma.auditLog.count({ where: { action: 'auth.login_failed', entityId: String(u.id) } }), LOCK_AFTER);
  assert.ok(await prisma.auditLog.findFirst({ where: { action: 'auth.locked' } }));
  // After the lock passes, the right password works and the count starts again.
  await prisma.user.update({ where: { id: u.id }, data: { lockedUntil: new Date(Date.now() - 1000) } });
  assert.equal((await a.post('/api/auth/login', { email: u.email, password: PASSWORD })).status, 200);
  assert.equal((await prisma.user.findUnique({ where: { id: u.id } })).failedLogins, 0);
});

test('a reset link clears a lock', async () => {
  const u = await createUser({ lockedUntil: new Date(Date.now() + 600_000), failedLogins: 0 });
  await anon().post('/api/auth/forgot-password', { email: u.email });
  const token = outbox.email.at(-1).text.match(/token=([\w-]+)/)[1];
  assert.equal((await anon().post('/api/auth/reset-password', { token, newPassword: 'green palm close 42' })).status, 200);
  assert.equal((await anon().post('/api/auth/login', { email: u.email, password: 'green palm close 42' })).status, 200);
});

// ---- Two-step sign-in ----------------------------------------------------------

test('an admin without two-step sign-in must set it up before getting a session', async () => {
  const admin = await createUser({ role: 'ADMIN', mfaEnabledAt: null });
  const a = anon();
  const r = await a.post('/api/auth/login', { email: admin.email, password: PASSWORD });
  assert.equal(r.status, 200);
  assert.equal(r.body.mfa, 'setup');
  assert.equal(r.body.user, undefined);
  assert.equal((await a.get('/api/auth/me')).status, 401, 'the password alone is not a session');
  assert.equal((await a.get('/api/residents')).status, 401);

  const setup = await a.post('/api/auth/login/mfa/setup');
  assert.equal(setup.status, 200);
  assert.match(setup.body.otpauthUrl, /^otpauth:\/\/totp\//);
  assert.match(setup.body.qr, /^data:image\/png;base64,/);
  const stored = await prisma.user.findUnique({ where: { id: admin.id } });
  assert.ok(!stored.mfaSecret.includes(setup.body.secret), 'the secret is stored encrypted');

  assert.equal((await a.post('/api/auth/login/mfa/confirm', { code: '000000' })).status, 400);
  const done = await a.post('/api/auth/login/mfa/confirm', { code: codeFor(setup.body.secret, stepAt()) });
  assert.equal(done.status, 200);
  assert.equal(done.body.recoveryCodes.length, 10);
  assert.equal(done.body.user.mfaEnabled, true);
  assert.equal(done.body.user.mfaSecret, undefined);
  assert.equal((await a.get('/api/residents')).status, 200);
  assert.ok(await prisma.auditLog.findFirst({ where: { action: 'auth.mfa_enabled' } }));
  // Admins can't switch it off.
  assert.equal((await a.post('/api/auth/mfa/disable', { password: PASSWORD })).status, 400);
});

test('a code is needed after the password, works once, and wrong codes count toward the lock', async () => {
  const admin = await createUser({ role: 'ADMIN' });
  const a = anon();
  assert.equal((await a.post('/api/auth/login', { email: admin.email, password: PASSWORD })).body.mfa, 'verify');
  assert.equal((await a.post('/api/auth/login/mfa', { code: '123456' })).status, 401);
  const code = mfaCode();
  assert.equal((await a.post('/api/auth/login/mfa', { code })).status, 200);
  assert.equal((await a.get('/api/auth/me')).status, 200);

  // The same code can't be replayed for another sign-in.
  const b = anon();
  await b.post('/api/auth/login', { email: admin.email, password: PASSWORD });
  assert.equal((await b.post('/api/auth/login/mfa', { code })).status, 401);

  // A pending sign-in can't skip the code by calling setup.
  assert.equal((await b.post('/api/auth/login/mfa/setup')).status, 409);
  for (let i = 0; i < LOCK_AFTER - 2; i++) await b.post('/api/auth/login/mfa', { code: '000000' });
  assert.equal((await b.post('/api/auth/login/mfa', { code: '000000' })).status, 429);
});

test('recovery codes each work once', async () => {
  const admin = await createUser({ role: 'ADMIN', mfaEnabledAt: null });
  const a = anon();
  await a.post('/api/auth/login', { email: admin.email, password: PASSWORD });
  const { secret } = (await a.post('/api/auth/login/mfa/setup')).body;
  const { recoveryCodes } = (await a.post('/api/auth/login/mfa/confirm', { code: codeFor(secret, stepAt()) })).body;
  const b = anon();
  await b.post('/api/auth/login', { email: admin.email, password: PASSWORD });
  assert.equal((await b.post('/api/auth/login/mfa', { code: recoveryCodes[0].toLowerCase() })).status, 200);
  const c = anon();
  await c.post('/api/auth/login', { email: admin.email, password: PASSWORD });
  assert.equal((await c.post('/api/auth/login/mfa', { code: recoveryCodes[0] })).status, 401);
  assert.equal((await b.get('/api/auth/mfa')).body.recoveryCodesLeft, 9);
});

test('a resident may switch two-step sign-in on and off; an admin can reset someone else\'s', async () => {
  const u = await createUser();
  const a = await login(u);
  const { secret } = (await a.post('/api/auth/mfa/setup')).body;
  assert.equal((await a.post('/api/auth/mfa/confirm', { code: codeFor(secret, stepAt()) })).status, 200);
  await a.post('/api/auth/logout');
  assert.equal((await anon().post('/api/auth/login', { email: u.email, password: PASSWORD })).body.mfa, 'verify');

  const admin = await createUser({ role: 'ADMIN' });
  const adminAgent = await login(admin);
  assert.equal((await adminAgent.post(`/api/residents/${admin.id}/mfa-reset`)).status, 400, 'not your own');
  assert.equal((await adminAgent.post(`/api/residents/${u.id}/mfa-reset`)).status, 200);
  const after = await anon().post('/api/auth/login', { email: u.email, password: PASSWORD });
  assert.ok(after.body.user, 'signs in with the password alone again');
  assert.ok(await prisma.auditLog.findFirst({ where: { action: 'member.mfa_reset' } }));
});

test('the pending two-step cookie is not a session on its own', async () => {
  const admin = await createUser({ role: 'ADMIN' });
  const a = anon();
  const r = await a.post('/api/auth/login', { email: admin.email, password: PASSWORD });
  const cookie = r.headers['set-cookie'].find((c) => c.startsWith('lwe_mfa='));
  const value = cookie.split(';')[0].split('=')[1];
  const forged = anon();
  const me = await forged.raw.get('/api/auth/me').set('Cookie', `lwe_session=${value}`);
  assert.equal(me.status, 401);
});

// ---- New devices -----------------------------------------------------------------

test('signing in from a new device emails the owner; the first device ever does not', async () => {
  const u = await createUser();
  const before = outbox.email.length;
  const a = await login(u);
  assert.equal(outbox.email.length, before, 'no alert for the first device');
  await a.post('/api/auth/logout');
  await login(u); // a fresh agent has no device cookie: a new device
  assert.match(outbox.email.at(-1).subject, /new sign-in/);
  const n = outbox.email.length;
  await a.raw.post('/api/auth/login').set('X-Requested-With', 'fetch').send({ email: u.email, password: PASSWORD });
  assert.equal(outbox.email.length, n, 'the same browser again is known');
});

// ---- Audit log -----------------------------------------------------------------

test('audit entries cannot be changed or deleted, and the chain detects tampering', async () => {
  const admin = await createUser({ role: 'ADMIN' });
  const a = await login(admin);
  await a.post('/api/auth/logout');
  await sealPending();
  const entry = await prisma.auditLog.findFirst({ where: { action: 'auth.login' } });
  assert.ok(entry.seq && entry.rowHash);
  await assert.rejects(prisma.auditLog.update({ where: { id: entry.id }, data: { action: 'nothing.to.see' } }), /cannot be changed/);
  await assert.rejects(prisma.auditLog.delete({ where: { id: entry.id } }), /cannot be deleted/);
  await assert.rejects(prisma.auditLog.update({ where: { id: entry.id }, data: { rowHash: 'x' } }), /sealed once/);

  const agent = await login(admin);
  const ok = await agent.get('/api/admin/audit/verify');
  assert.equal(ok.status, 200);
  assert.equal(ok.body.ok, true);
  assert.ok(ok.body.checked >= 2);

  // Someone with database access gets round the trigger and edits an entry.
  await prisma.$transaction([
    prisma.$executeRawUnsafe('ALTER TABLE "AuditLog" DISABLE TRIGGER audit_log_guard'),
    prisma.$executeRawUnsafe(`UPDATE "AuditLog" SET "ip" = '1.2.3.4' WHERE "id" = ${entry.id}`),
    prisma.$executeRawUnsafe('ALTER TABLE "AuditLog" ENABLE TRIGGER audit_log_guard'),
  ]);
  const bad = await verifyChain();
  assert.equal(bad.ok, false);
  assert.equal(bad.problem.seq, entry.seq);

  // ... or deletes one.
  await prisma.$transaction([
    prisma.$executeRawUnsafe('ALTER TABLE "AuditLog" DISABLE TRIGGER audit_log_guard'),
    prisma.$executeRawUnsafe(`UPDATE "AuditLog" SET "ip" = ${entry.ip === null ? 'NULL' : `'${entry.ip}'`} WHERE "id" = ${entry.id}`),
    prisma.$executeRawUnsafe(`DELETE FROM "AuditLog" WHERE "seq" = 2`),
    prisma.$executeRawUnsafe('ALTER TABLE "AuditLog" ENABLE TRIGGER audit_log_guard'),
  ]);
  const gap = await verifyChain();
  assert.equal(gap.ok, false);
  assert.match(gap.problem.reason, /missing/);
});

test('residents cannot check the audit chain', async () => {
  const u = await createUser();
  assert.equal((await (await login(u)).get('/api/admin/audit/verify')).status, 403);
  assert.ok(MFA_SECRET);
});

test('setting DATA_ENCRYPTION_KEY later keeps older seals, codes and devices working', async () => {
  const saved = process.env.DATA_ENCRYPTION_KEY;
  delete process.env.DATA_ENCRYPTION_KEY;
  try {
    // Before the key is set: an admin signs in (sealed under the JWT_SECRET-based key).
    const admin = await createUser({ role: 'ADMIN' });
    const first = await login(admin);
    await sealPending();
    const before = outbox.email.length;

    process.env.DATA_ENCRYPTION_KEY = 'a-long-random-test-key-0123456789abcdefghijklmnop';
    // Their authenticator secret (stored under the old key) still opens; their browser is still known.
    await prisma.user.update({ where: { id: admin.id }, data: { mfaLastStep: null } });
    const again = await first.raw.post('/api/auth/login').set('X-Requested-With', 'fetch').send({ email: admin.email, password: PASSWORD });
    assert.equal(again.body.mfa, 'verify');
    assert.equal((await first.raw.post('/api/auth/login/mfa').set('X-Requested-With', 'fetch').send({ code: mfaCode() })).status, 200);
    assert.equal(outbox.email.length, before, 'no "new device" email after the key change');

    // Old and new entries both check out, and new ones use the new key.
    await sealPending();
    const check = await verifyChain();
    assert.equal(check.ok, true, JSON.stringify(check.problem));
    assert.ok(check.checked >= 2);
  } finally {
    if (saved === undefined) delete process.env.DATA_ENCRYPTION_KEY;
    else process.env.DATA_ENCRYPTION_KEY = saved;
  }
});
