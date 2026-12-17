import crypto from 'node:crypto';
import { config } from '../config.js';

// Keys for data the app protects itself: the authenticator secrets (encrypted), the
// audit log chain and known devices (HMAC). They are derived from DATA_ENCRYPTION_KEY.
// Anything sealed before that variable was set used JWT_SECRET instead, so that key is
// still accepted for reading and checking; everything new uses DATA_ENCRYPTION_KEY.
// Set DATA_ENCRYPTION_KEY once and keep it.

/** Source keys, current first: DATA_ENCRYPTION_KEY (when set), then JWT_SECRET. */
const masters = () => [...new Set([process.env.DATA_ENCRYPTION_KEY, config.jwtSecret].filter(Boolean))];
const cache = new Map();

function derive(master, purpose) {
  const k = `${purpose}:${master}`;
  if (!cache.has(k)) cache.set(k, Buffer.from(crypto.hkdfSync('sha256', master, 'leadway-estate', `leadway:${purpose}:v1`, 32)));
  return cache.get(k);
}

/** The current 32-byte key for one purpose ("mfa", "audit", "device"). */
export const subkey = (purpose) => derive(masters()[0], purpose);

/** Every key still accepted for a purpose, current first. */
const subkeys = (purpose) => masters().map((m) => derive(m, purpose));

/** AES-256-GCM with the current key, as "v1:<iv>:<tag>:<ciphertext>" (base64url). */
export function seal(plain, purpose = 'mfa') {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', subkey(purpose), iv);
  const body = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), body.toString('base64url')].join(':');
}

/** The plain text (trying the current key, then the earlier one), or null. */
export function open(boxed, purpose = 'mfa') {
  const [v, iv, tag, body] = String(boxed).split(':');
  if (v !== 'v1' || !iv || !tag || !body) return null;
  for (const key of subkeys(purpose)) {
    try {
      const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
      d.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([d.update(Buffer.from(body, 'base64url')), d.final()]).toString('utf8');
    } catch {
      /* not this key */
    }
  }
  return null;
}

const mac = (key, data) => crypto.createHmac('sha256', key).update(data).digest('hex');

/** HMAC with the current key. */
export const hmac = (purpose, data) => mac(subkey(purpose), data);

/** HMACs with every accepted key (current first), for checking older values. */
export const hmacAll = (purpose, data) => subkeys(purpose).map((k) => mac(k, data));
