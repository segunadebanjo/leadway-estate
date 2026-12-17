import crypto from 'node:crypto';
import { config } from '../config.js';

// Keys for data the app protects itself: the authenticator secrets (encrypted) and
// the audit log chain (HMAC). They are derived from DATA_ENCRYPTION_KEY, or from
// JWT_SECRET when that is not set. Changing the source key means admins set up
// two-step sign-in again and the audit chain is verified from a new start, so set
// DATA_ENCRYPTION_KEY once and keep it.

const master = () => process.env.DATA_ENCRYPTION_KEY || config.jwtSecret;
const cache = new Map();

/** A 32-byte key for one purpose ("mfa", "audit"). */
export function subkey(purpose) {
  const m = master();
  const k = `${purpose}:${m}`;
  if (!cache.has(k)) cache.set(k, Buffer.from(crypto.hkdfSync('sha256', m, 'leadway-estate', `leadway:${purpose}:v1`, 32)));
  return cache.get(k);
}

/** AES-256-GCM, as "v1:<iv>:<tag>:<ciphertext>" (base64url). */
export function seal(plain, purpose = 'mfa') {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', subkey(purpose), iv);
  const body = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), body.toString('base64url')].join(':');
}

/** The plain text, or null when it can't be opened (wrong key or altered). */
export function open(boxed, purpose = 'mfa') {
  try {
    const [v, iv, tag, body] = String(boxed).split(':');
    if (v !== 'v1') return null;
    const d = crypto.createDecipheriv('aes-256-gcm', subkey(purpose), Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(body, 'base64url')), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export const hmac = (purpose, data) => crypto.createHmac('sha256', subkey(purpose)).update(data).digest('hex');
