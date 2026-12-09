// A small in-memory "once per window" guard, e.g. so a button can't send the
// same email over and over. Per process; it resets on restart, which is fine
// for this purpose.
const last = new Map();

/** True (and the slot is taken) if `key` was not used in the last `ms`. */
export function takeSlot(key, ms = 60_000, now = Date.now()) {
  const t = last.get(key);
  if (t !== undefined && now - t < ms) return false;
  last.set(key, now);
  if (last.size > 5000) for (const [k, v] of last) if (now - v >= ms) last.delete(k);
  return true;
}

/** Gives the slot back, e.g. when the action it guarded failed. */
export const releaseSlot = (key) => last.delete(key);
