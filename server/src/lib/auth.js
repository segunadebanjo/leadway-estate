import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { badRequest } from './errors.js';

export const COOKIE_NAME = 'lwe_session';

export const hashPassword = (pw) => bcrypt.hash(pw, 12);
export const verifyPassword = (pw, hash) => bcrypt.compare(pw, hash);

// Passwords: long rather than complicated (a few words make a good one), not a common
// or leaked password, and not built from the person's own name or email.
export const MIN_PASSWORD = 12;
const COMMON = new Set([
  'password', 'password1', 'password12', 'password123', 'password1234', 'passw0rd', 'qwerty', 'qwertyuiop', 'qwerty123', '123456789012',
  '1234567890', '12345678910', 'abcdefghijkl', 'iloveyou', 'welcome', 'welcome123', 'letmein', 'admin', 'admin123', 'administrator',
  'changeme', 'leadway', 'leadwayestate', 'estate', 'lagos', 'nigeria', 'naija', 'jesus', 'godisgood', 'blessed',
]);
const words = (s) => String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4);

/** What is wrong with a new password, or null. `who` is the user (email and names). */
export function passwordProblem(pw, who = {}) {
  if (typeof pw !== 'string' || pw.length < MIN_PASSWORD) return `Password must be at least ${MIN_PASSWORD} characters. A few words together make a strong one.`;
  if (pw.length > 128) return 'Password is too long';
  const lower = pw.toLowerCase();
  const bare = lower.replace(/[^a-z0-9]/g, '');
  if (new Set(pw).size < 5) return 'Password uses too few different characters';
  if (COMMON.has(bare) || COMMON.has(bare.replace(/\d+$/, '')) || /^(.)\1+$/.test(bare) || '01234567890123456789'.includes(bare) || 'abcdefghijklmnopqrstuvwxyz'.includes(bare)) {
    return 'That password is too common. Choose something harder to guess.';
  }
  const own = [...words(who.email?.split('@')[0]), ...words(who.firstName), ...words(who.lastName), 'leadway'];
  const ownChars = [...new Set(own)].filter((w) => lower.includes(w)).reduce((n, w) => n + w.length, 0);
  if (ownChars * 2 > bare.length) return 'Password must not be mostly your name, your email or the estate name';
  return null;
}

/**
 * True when the password appears in known data breaches (Have I Been Pwned). Only the
 * first five characters of its SHA-1 hash leave the server. Fails open: if the service
 * can't be reached the password is allowed. `breachCheck.lookup` is replaceable in tests.
 */
export const breachCheck = {
  enabled: process.env.PASSWORD_BREACH_CHECK !== 'false' && !config.isTest,
  async lookup(prefix) {
    const res = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, { headers: { 'Add-Padding': 'true', 'User-Agent': 'leadway-estate' }, signal: AbortSignal.timeout(3000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  },
};

export async function isBreached(pw) {
  if (!breachCheck.enabled) return false;
  const hash = crypto.createHash('sha1').update(pw).digest('hex').toUpperCase();
  try {
    const body = await breachCheck.lookup(hash.slice(0, 5));
    return body.split('\n').some((line) => {
      const [suffix, count] = line.trim().split(':');
      return suffix === hash.slice(5) && Number(count) > 0;
    });
  } catch {
    return false;
  }
}

/** Both checks; throws 400 with the reason. */
export async function assertGoodPassword(pw, who) {
  const problem = passwordProblem(pw, who);
  if (problem) throw badRequest(problem);
  if (await isBreached(pw)) throw badRequest('That password has appeared in a data breach elsewhere, so attackers try it. Please choose a different one.');
}

export function signSession(user) {
  return jwt.sign({ sub: user.id, v: user.tokenVersion }, config.jwtSecret, {
    expiresIn: `${config.sessionHours}h`,
    algorithm: 'HS256',
  });
}

export function verifySession(token) {
  try {
    return jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
  } catch {
    return null;
  }
}

export function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProd,
    path: '/',
    maxAge: config.sessionHours * 3600 * 1000,
  };
}

export const randomToken = () => crypto.randomBytes(32).toString('base64url');
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
