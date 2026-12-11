// When Betika won't load (its security service blocking this connection, or the site down), every Betika
// request - odds, the browser, My Bets - waits 30 minutes before trying again, instead of hammering a block
// that more requests only make longer. One try after the pause: if Betika answers, everything carries on.
export const PAUSE_MS = 30 * 60_000;
const until = new Map(); // 'api' | 'site' -> ms

export function pauseBetika(part, why, now = Date.now()) {
  const was = (until.get(part) ?? 0) > now;
  until.set(part, now + PAUSE_MS);
  return { first: !was, until: new Date(now + PAUSE_MS), why };
}

/** Null when Betika may be tried, otherwise why not (with the time it is tried again). */
export function betikaPaused(part, now = Date.now()) {
  const t = until.get(part) ?? 0;
  if (t <= now) return null;
  const hhmm = new Date(t).toTimeString().slice(0, 5);
  return `Betika ${part === 'api' ? 'odds' : 'site'} paused until ${hhmm} (it wasn't loading - tried again then)`;
}

export function resumeBetika(part) { until.delete(part); }
