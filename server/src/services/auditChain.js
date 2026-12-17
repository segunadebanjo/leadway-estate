import { prisma } from '../db.js';
import { hmac, hmacAll } from '../lib/secretBox.js';

// Tamper evidence for the audit log. Entries are written without a seal; this seals
// them in order, giving each a place in the chain (seq) and an HMAC over its content
// and the previous entry's HMAC. The database refuses any change to an entry after
// that (and any delete), and verifyChain() finds an entry edited, removed or
// reordered behind the database's back (by someone with direct database access).
// The key is the app's, not the database's (lib/secretBox.js; entries sealed before
// DATA_ENCRYPTION_KEY was set are checked with the earlier JWT_SECRET-based key), so a copy of the
// database alone cannot be re-sealed after editing it.

const fields = (r) => JSON.stringify([r.id, r.action, r.entity, r.entityId, r.details ?? null, r.ip, new Date(r.createdAt).toISOString(), r.actorLabel]);
const sealText = (prev, r) => `${prev}|${r.seq}|${fields(r)}`;
const hashOf = (prev, r) => hmac('audit', sealText(prev, r));
// Entries sealed before DATA_ENCRYPTION_KEY was set used the earlier key; both are accepted.
const sealMatches = (prev, r) => hmacAll('audit', sealText(prev, r)).includes(r.rowHash);
const START = 'start';

let running = null;

/** Seal every entry not yet sealed. One run at a time; a second caller waits for it. */
export function sealPending() {
  if (running) return running.then(() => (running ? running : sealPending()));
  running = run().finally(() => {
    running = null;
  });
  return running;
}

async function run() {
  let sealed = 0;
  for (;;) {
    const last = await prisma.auditLog.findFirst({ where: { seq: { not: null } }, orderBy: { seq: 'desc' }, select: { seq: true, rowHash: true } });
    const pending = await prisma.auditLog.findMany({ where: { seq: null }, orderBy: { id: 'asc' }, take: 500 });
    if (!pending.length) return sealed;
    let seq = last?.seq ?? 0;
    let prev = last?.rowHash ?? START;
    for (const r of pending) {
      seq += 1;
      const rowHash = hashOf(prev, { ...r, seq });
      const done = await prisma.auditLog.updateMany({ where: { id: r.id, seq: null }, data: { seq, rowHash } });
      if (!done.count) return sealed; // sealed elsewhere meanwhile; the next run carries on
      prev = rowHash;
      sealed++;
    }
  }
}

/**
 * Re-derive the chain. Returns { ok, checked, unsealed, problem } where problem names
 * the first entry that was changed, removed or reordered.
 */
export async function verifyChain() {
  let prev = START;
  let expected = 1;
  let checked = 0;
  for (;;) {
    const rows = await prisma.auditLog.findMany({ where: { seq: { gte: expected } }, orderBy: { seq: 'asc' }, take: 1000 });
    if (!rows.length) break;
    for (const r of rows) {
      if (r.seq !== expected) return { ok: false, checked, unsealed: await unsealed(), problem: { seq: expected, reason: `Entry ${expected} in the chain is missing (removed).` } };
      if (!sealMatches(prev, r)) return { ok: false, checked, unsealed: await unsealed(), problem: { seq: r.seq, id: r.id, at: r.createdAt, action: r.action, reason: `Entry ${r.seq} (${r.action}) does not match its seal: it was changed, or an earlier entry was.` } };
      prev = r.rowHash;
      expected++;
      checked++;
    }
  }
  return { ok: true, checked, unsealed: await unsealed(), problem: null };
}

const unsealed = () => prisma.auditLog.count({ where: { seq: null } });
