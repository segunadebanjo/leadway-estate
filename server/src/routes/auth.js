import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import QRCode from 'qrcode';
import { prisma } from '../db.js';
import { config } from '../config.js';
import {
  COOKIE_NAME,
  assertGoodPassword,
  cookieOptions,
  hashPassword,
  randomToken,
  sha256,
  signSession,
  verifyPassword,
} from '../lib/auth.js';
import { HttpError, badRequest, conflict, unauthorized } from '../lib/errors.js';
import { sendEmail } from '../lib/messaging.js';
import { audit } from '../lib/audit.js';
import { hmac, hmacAll, open, seal, subkey } from '../lib/secretBox.js';
import { matchStep, newSecret, normaliseRecovery, otpauthUrl, recoveryCodes } from '../lib/totp.js';
import { parse, z, email } from '../lib/validate.js';

export const router = Router();

const limiter = (max) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: config.isTest ? 1000 : max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many attempts. Please wait 15 minutes and try again.' },
  });

// Wrong passwords or codes in a row before an account is locked, and for how long.
export const LOCK_AFTER = 5;
export const LOCK_MINUTES = 15;
// A temporary password issued before invite links existed stops working after this.
export const TEMP_PASSWORD_HOURS = 72;

const MFA_COOKIE = 'lwe_mfa';
const DEVICE_COOKIE = 'lwe_device';

/** Admins must use two-step sign-in; anyone else may switch it on. */
export const mfaRequired = (u) => u.role === 'ADMIN';

/** The user as the browser may see it: no hashes, secrets or counters. */
export function publicUser(u) {
  if (!u) return null;
  const {
    passwordHash, tokenVersion, mfaSecret, mfaLastStep, mfaRecoveryHashes, mfaEnabledAt, failedLogins, lockedUntil, passwordSetAt, ...rest
  } = u;
  return { ...rest, mfaEnabled: Boolean(mfaEnabledAt) };
}

// A real hash, so an unknown email takes as long as a wrong password.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);

// An audit entry about a person who is not (yet) signed in.
const as = (req, user) => ({ user, ip: req.ip });

// ---- Wrong attempts and lockout -------------------------------------------

const isLocked = (u) => u.lockedUntil && u.lockedUntil > new Date();
const lockedError = () =>
  new HttpError(429, `Too many wrong attempts, so this account is locked for ${LOCK_MINUTES} minutes. Try again later, or use "Forgot password".`);

async function registerFailure(req, user, what) {
  const { failedLogins } = await prisma.user.update({ where: { id: user.id }, data: { failedLogins: { increment: 1 } }, select: { failedLogins: true } });
  await audit(as(req, user), 'auth.login_failed', 'User', user.id, { reason: what, attempt: failedLogins });
  if (failedLogins < LOCK_AFTER) return;
  await prisma.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) } });
  await audit(as(req, user), 'auth.locked', 'User', user.id, { minutes: LOCK_MINUTES });
  await sendEmail({
    to: user.email,
    subject: `${config.estateName}: your account was locked`,
    text: `Dear ${user.firstName},\n\nThere were ${LOCK_AFTER} wrong sign-in attempts on your account in a row, so it is locked for ${LOCK_MINUTES} minutes.\n\nIf this was you, wait and try again, or reset your password at ${config.appUrl}/forgot-password.\nIf it was not you, someone may be trying to guess your password: please reset it and tell the estate office.\n\n${config.estateName}`,
  });
  throw lockedError();
}

// ---- Finishing a sign-in ---------------------------------------------------

const deviceCookieOptions = () => ({ httpOnly: true, sameSite: 'lax', secure: config.isProd, path: '/', maxAge: 400 * 24 * 3600 * 1000 });

async function finishSignIn(req, res, user, extra = {}) {
  if (user.failedLogins || user.lockedUntil) await prisma.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null } });
  res.clearCookie(MFA_COOKIE, { ...cookieOptions(), maxAge: undefined });
  res.cookie(COOKIE_NAME, signSession(user), cookieOptions());

  // Known devices: a random id in a long-lived cookie, stored only as a keyed hash.
  let deviceId = req.cookies?.[DEVICE_COOKIE];
  if (!deviceId || !/^[A-Za-z0-9_-]{20,64}$/.test(deviceId)) deviceId = randomToken();
  res.cookie(DEVICE_COOKIE, deviceId, deviceCookieOptions());
  const deviceHash = hmac('device', `${user.id}:${deviceId}`);
  const userAgent = String(req.get('user-agent') || '').slice(0, 300) || null;
  // Also look under the earlier key, so a key change doesn't make every device "new".
  const known = await prisma.knownDevice.findFirst({ where: { userId: user.id, deviceHash: { in: hmacAll('device', `${user.id}:${deviceId}`) } } });
  let newDevice = false;
  if (known) {
    await prisma.knownDevice.update({ where: { id: known.id }, data: { lastSeen: new Date(), lastIp: req.ip, userAgent } });
  } else {
    // Only an alert when they have signed in before, so the first sign-in after this
    // change (or ever) doesn't email everyone.
    newDevice = (await prisma.knownDevice.count({ where: { userId: user.id } })) > 0;
    await prisma.knownDevice.create({ data: { userId: user.id, deviceHash, userAgent, lastIp: req.ip } });
    if (newDevice) {
      const when = new Date().toLocaleString('en-GB', { timeZone: config.timezone, dateStyle: 'medium', timeStyle: 'short' });
      await sendEmail({
        to: user.email,
        subject: `${config.estateName}: new sign-in to your account`,
        text: `Dear ${user.firstName},\n\nYour account was just signed in to from a device or browser we haven't seen before.\n\nWhen: ${when}\nDevice: ${userAgent || 'unknown'}\n\nIf this was you, there is nothing to do.\nIf it was not you, reset your password now at ${config.appUrl}/forgot-password and tell the estate office.\n\n${config.estateName}`,
      });
    }
  }
  await audit(as(req, user), 'auth.login', 'User', user.id, { newDevice, mfa: Boolean(user.mfaEnabledAt) });
  res.json({ user: publicUser(user), ...extra });
}

// ---- Password step ---------------------------------------------------------

const pendingKey = () => subkey('mfa-pending').toString('hex');

router.post('/login', limiter(10), async (req, res) => {
  const body = parse(z.object({ email, password: z.string().min(1).max(200) }), req.body);
  const user = await prisma.user.findUnique({ where: { email: body.email } });
  if (user && isLocked(user)) throw lockedError();
  const ok = await verifyPassword(body.password, user?.passwordHash || DUMMY_HASH);
  if (!user || !ok) {
    if (user) await registerFailure(req, user, 'password');
    throw unauthorized('Email or password is incorrect');
  }
  if (!user.isActive) throw unauthorized('This account has been deactivated. Please contact the estate office.');
  if (user.mustChangePassword && user.passwordSetAt < new Date(Date.now() - TEMP_PASSWORD_HOURS * 3600_000)) {
    throw unauthorized('This temporary password has expired. Use "Forgot password" to get a link to choose your own, or ask the estate office for a new invitation.');
  }
  if (mfaRequired(user) || user.mfaEnabledAt) {
    // Password is right; the second step finishes the sign-in. Nothing here is a session.
    const pending = jwt.sign({ sub: user.id, v: user.tokenVersion, purpose: 'mfa' }, pendingKey(), { expiresIn: '10m', algorithm: 'HS256' });
    res.cookie(MFA_COOKIE, pending, { ...cookieOptions(), maxAge: 10 * 60_000 });
    return res.json({ mfa: user.mfaEnabledAt ? 'verify' : 'setup' });
  }
  await finishSignIn(req, res, user);
});

async function pendingUser(req) {
  let claims = null;
  try {
    claims = jwt.verify(req.cookies?.[MFA_COOKIE] || '', pendingKey(), { algorithms: ['HS256'] });
  } catch {
    /* expired or missing */
  }
  const user = claims?.purpose === 'mfa' ? await prisma.user.findUnique({ where: { id: Number(claims.sub) } }) : null;
  if (!user || !user.isActive || user.tokenVersion !== claims.v) throw unauthorized('Your sign-in timed out. Please enter your email and password again.');
  if (isLocked(user)) throw lockedError();
  return user;
}

// ---- Codes -----------------------------------------------------------------

const codeSchema = z.object({ code: z.string().trim().min(6).max(20) });

/** A current authenticator code (each accepted once) or an unused recovery code. */
async function acceptCode(req, user, code) {
  if (/^\d{6}$/.test(code.replace(/\s/g, ''))) {
    const secret = open(user.mfaSecret);
    const step = secret && matchStep(secret, code.replace(/\s/g, ''), { lastStep: user.mfaLastStep });
    if (!step) return false;
    const used = await prisma.user.updateMany({
      where: { id: user.id, OR: [{ mfaLastStep: null }, { mfaLastStep: { lt: step } }] },
      data: { mfaLastStep: step },
    });
    return used.count === 1;
  }
  const hash = sha256(normaliseRecovery(code));
  const remaining = user.mfaRecoveryHashes.filter((h) => h !== hash);
  if (remaining.length === user.mfaRecoveryHashes.length) return false;
  const used = await prisma.user.updateMany({ where: { id: user.id, mfaRecoveryHashes: { has: hash } }, data: { mfaRecoveryHashes: { set: remaining } } });
  if (used.count !== 1) return false;
  await audit(as(req, user), 'auth.mfa_recovery_code_used', 'User', user.id, { left: remaining.length });
  return true;
}

async function startSetup(user) {
  if (user.mfaEnabledAt) throw conflict('Two-step sign-in is already set up.');
  const secret = newSecret();
  await prisma.user.update({ where: { id: user.id }, data: { mfaSecret: seal(secret), mfaLastStep: null } });
  const url = otpauthUrl({ secret, account: user.email, issuer: config.estateName });
  return { secret, otpauthUrl: url, qr: await QRCode.toDataURL(url, { margin: 1, width: 220 }) };
}

/** Confirms the first code and switches it on; returns fresh recovery codes. */
async function confirmSetup(req, user, code) {
  if (user.mfaEnabledAt) throw conflict('Two-step sign-in is already set up.');
  const secret = user.mfaSecret && open(user.mfaSecret);
  if (!secret) throw badRequest('Start the set-up again: scan the new QR code first.');
  const step = matchStep(secret, code.replace(/\s/g, ''));
  if (!step) return null;
  const codes = recoveryCodes();
  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { mfaEnabledAt: new Date(), mfaLastStep: step, mfaRecoveryHashes: codes.map((c) => sha256(normaliseRecovery(c))) },
  });
  await audit(as(req, updated), 'auth.mfa_enabled', 'User', user.id);
  return { user: updated, recoveryCodes: codes };
}

// Second step of signing in.
router.post('/login/mfa', limiter(20), async (req, res) => {
  const { code } = parse(codeSchema, req.body);
  const user = await pendingUser(req);
  if (!user.mfaEnabledAt) throw badRequest('Two-step sign-in is not set up yet.');
  if (!(await acceptCode(req, user, code))) {
    await registerFailure(req, user, 'code');
    throw unauthorized('That code is not right, or was already used. Enter the current code from your authenticator app.');
  }
  await finishSignIn(req, res, user);
});

// First sign-in of someone who must use it: set up, then confirm (which signs in).
router.post('/login/mfa/setup', limiter(20), async (req, res) => {
  res.json(await startSetup(await pendingUser(req)));
});

router.post('/login/mfa/confirm', limiter(20), async (req, res) => {
  const { code } = parse(codeSchema, req.body);
  const user = await pendingUser(req);
  const done = await confirmSetup(req, user, code);
  if (!done) {
    await registerFailure(req, user, 'setup code');
    throw badRequest('That code is not right. Check the time on your phone is correct and enter the current code.');
  }
  await finishSignIn(req, res, done.user, { recoveryCodes: done.recoveryCodes });
});

// ---- Two-step sign-in for someone signed in (Account page) -----------------

async function me(req) {
  if (!req.user) throw unauthorized();
  return prisma.user.findUniqueOrThrow({ where: { id: req.user.id } });
}

router.get('/mfa', async (req, res) => {
  const user = await me(req);
  res.json({ enabled: Boolean(user.mfaEnabledAt), enabledAt: user.mfaEnabledAt, required: mfaRequired(user), recoveryCodesLeft: user.mfaRecoveryHashes.length });
});

router.post('/mfa/setup', limiter(20), async (req, res) => {
  res.json(await startSetup(await me(req)));
});

router.post('/mfa/confirm', limiter(20), async (req, res) => {
  const { code } = parse(codeSchema, req.body);
  const done = await confirmSetup(req, await me(req), code);
  if (!done) throw badRequest('That code is not right. Check the time on your phone is correct and enter the current code.');
  res.json({ ok: true, recoveryCodes: done.recoveryCodes });
});

router.post('/mfa/recovery-codes', limiter(20), async (req, res) => {
  const { code } = parse(codeSchema, req.body);
  const user = await me(req);
  if (!user.mfaEnabledAt) throw badRequest('Two-step sign-in is not set up.');
  if (!(await acceptCode(req, user, code))) throw badRequest('That code is not right. Enter the current code from your authenticator app.');
  const codes = recoveryCodes();
  await prisma.user.update({ where: { id: user.id }, data: { mfaRecoveryHashes: codes.map((c) => sha256(normaliseRecovery(c))) } });
  await audit(req, 'auth.mfa_recovery_codes_renewed', 'User', user.id);
  res.json({ recoveryCodes: codes });
});

router.post('/mfa/disable', limiter(10), async (req, res) => {
  const body = parse(z.object({ password: z.string().min(1).max(200) }), req.body);
  const user = await me(req);
  if (mfaRequired(user)) throw badRequest('Administrators must keep two-step sign-in switched on.');
  if (!(await verifyPassword(body.password, user.passwordHash))) throw badRequest('Password is incorrect');
  await prisma.user.update({ where: { id: user.id }, data: { mfaEnabledAt: null, mfaSecret: null, mfaLastStep: null, mfaRecoveryHashes: [] } });
  await audit(req, 'auth.mfa_disabled', 'User', user.id);
  res.json({ ok: true });
});

// ---- Session ---------------------------------------------------------------

router.post('/logout', async (req, res) => {
  if (req.user) await audit(req, 'auth.logout', 'User', req.user.id);
  res.clearCookie(COOKIE_NAME, { ...cookieOptions(), maxAge: undefined });
  res.clearCookie(MFA_COOKIE, { ...cookieOptions(), maxAge: undefined });
  res.json({ ok: true });
});

router.get('/me', (req, res) => {
  if (!req.user) throw unauthorized();
  res.json({ user: publicUser(req.user) });
});

// ---- Passwords -------------------------------------------------------------

const passwordChangedEmail = (user) =>
  sendEmail({
    to: user.email,
    subject: `${config.estateName}: your password was changed`,
    text: `Dear ${user.firstName},\n\nThe password for your account was just changed, and every other device was signed out.\n\nIf you did not do this, reset it now at ${config.appUrl}/forgot-password and tell the estate office.\n\n${config.estateName}`,
  });

router.post('/change-password', limiter(20), async (req, res) => {
  if (!req.user) throw unauthorized();
  const body = parse(z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().max(200) }), req.body);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user.id } });
  if (!(await verifyPassword(body.currentPassword, user.passwordHash))) throw badRequest('Current password is incorrect');
  if (body.currentPassword === body.newPassword) throw badRequest('Choose a password different from the current one');
  await assertGoodPassword(body.newPassword, user);
  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await hashPassword(body.newPassword), mustChangePassword: false, passwordSetAt: new Date(), tokenVersion: { increment: 1 } },
  });
  await audit(req, 'auth.password_changed', 'User', user.id);
  await passwordChangedEmail(user);
  res.cookie(COOKIE_NAME, signSession(updated), cookieOptions());
  res.json({ user: publicUser(updated) });
});

// Self-service reset: same answer for every input; one-hour single-use link;
// only a hash of the token is stored; a reset signs the user out everywhere.
router.post('/forgot-password', limiter(5), async (req, res) => {
  const body = parse(z.object({ email }), req.body);
  const user = await prisma.user.findUnique({ where: { email: body.email } });
  if (user && user.isActive) {
    const token = randomToken();
    await prisma.$transaction([
      prisma.passwordResetToken.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: new Date() } }),
      prisma.passwordResetToken.create({ data: { userId: user.id, kind: 'reset', tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3600_000) } }),
    ]);
    const link = `${config.appUrl}/reset-password?token=${token}`;
    await sendEmail({
      to: user.email,
      subject: `${config.estateName}: reset your password`,
      text: `Dear ${user.firstName},\n\nUse this link within one hour to choose a new password:\n${link}\n\nIf you did not ask for this, ignore this email; your password is unchanged.\n\n${config.estateName}`,
    });
    await audit(as(req, user), 'auth.password_reset_requested', 'User', user.id);
  }
  res.json({ ok: true, message: 'If that email belongs to an account, a reset link is on its way.' });
});

// Used both by reset links and by invitation ("set your password") links.
router.post('/reset-password', limiter(10), async (req, res) => {
  const body = parse(z.object({ token: z.string().min(20).max(200), newPassword: z.string().max(200) }), req.body);
  const record = await prisma.passwordResetToken.findUnique({ where: { tokenHash: sha256(body.token) }, include: { user: true } });
  if (!record || record.usedAt || record.expiresAt < new Date() || !record.user.isActive) {
    throw badRequest('This link is invalid or has expired. Use "Forgot password" to get a new one, or ask the estate office.');
  }
  await assertGoodPassword(body.newPassword, record.user);
  const claimed = await prisma.passwordResetToken.updateMany({ where: { id: record.id, usedAt: null }, data: { usedAt: new Date() } });
  if (claimed.count !== 1) throw badRequest('This link has already been used.');
  await prisma.user.update({
    where: { id: record.userId },
    data: {
      passwordHash: await hashPassword(body.newPassword),
      mustChangePassword: false,
      passwordSetAt: new Date(),
      failedLogins: 0,
      lockedUntil: null,
      tokenVersion: { increment: 1 },
    },
  });
  await audit(as(req, record.user), record.kind === 'invite' ? 'auth.invite_accepted' : 'auth.password_reset', 'User', record.userId);
  if (record.kind !== 'invite') await passwordChangedEmail(record.user);
  res.json({ ok: true });
});
