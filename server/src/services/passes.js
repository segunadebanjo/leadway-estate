import { config } from '../config.js';

// Pure rules for visitor passes: when a pass lets someone in. No database.

export const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WEEKDAY = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

/** Weekday (0 = Monday) and minutes past midnight in the estate's timezone. */
export function localClock(now = new Date(), timeZone = config.timezone) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t).value;
  return { weekday: WEEKDAY[get('weekday')], minutes: Number(get('hour')) * 60 + Number(get('minute')) };
}

export const toMinutes = (hhmm) => {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm || '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

export const maskFromDays = (days) => days.reduce((mask, d) => mask | (1 << d), 0);
export const daysFromMask = (mask) => DAY_NAMES.filter((_, i) => mask & (1 << i));

/**
 * Can this pass be used to enter now? Returns 'OK' or the reason it cannot:
 * CANCELLED, REVOKED, USED, ON_SITE, EXPIRED, NOT_YET_VALID, WRONG_DAY, OUTSIDE_HOURS.
 */
export function entryState(pass, now = new Date()) {
  if (pass.status === 'CANCELLED') return 'CANCELLED';
  if (pass.status === 'REVOKED') return 'REVOKED';
  if (pass.status === 'CHECKED_OUT') return 'USED';
  if (pass.status === 'CHECKED_IN' || pass.onSite) return 'ON_SITE';
  if (now > new Date(pass.validUntil)) return 'EXPIRED';
  if (now < new Date(pass.validFrom)) return 'NOT_YET_VALID';
  if (pass.recurring) {
    const { weekday, minutes } = localClock(now);
    if (pass.daysMask != null && !(pass.daysMask & (1 << weekday))) return 'WRONG_DAY';
    const from = toMinutes(pass.windowStart);
    const to = toMinutes(pass.windowEnd);
    if (from != null && to != null && (minutes < from || minutes > to)) return 'OUTSIDE_HOURS';
  }
  return 'OK';
}

/** Reasons a guard may override (the pass is live, only the timing is off). */
export const OVERRIDABLE = new Set(['EXPIRED', 'NOT_YET_VALID', 'WRONG_DAY', 'OUTSIDE_HOURS']);

/** One word for lists: ACTIVE, ON_SITE, EXPIRED, NOT_YET_VALID, CHECKED_OUT, CANCELLED, REVOKED. */
export function displayState(pass, now = new Date()) {
  if (pass.status === 'ACTIVE' && pass.onSite) return 'ON_SITE';
  if (pass.status === 'CHECKED_IN') return 'CHECKED_IN';
  if (pass.status !== 'ACTIVE') return pass.status;
  if (now > new Date(pass.validUntil)) return 'EXPIRED';
  if (now < new Date(pass.validFrom)) return 'NOT_YET_VALID';
  return 'ACTIVE';
}
