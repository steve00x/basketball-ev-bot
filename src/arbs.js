// Arbitrage between your Kenyan bookmakers (Betika, OdiBets, SportPesa): a game where backing every
// outcome, each at the bookmaker paying most for it, returns more than the total staked whichever way
// it ends - after each bookmaker's tax on winnings. Found from the prices the scan already reads
// (pre-match, same-settlement markets only), shown on the dashboard and sent to Telegram. Never placed
// automatically: both legs must be placed by you, quickly, at the shown prices.
import { groupLines } from './scanner.js';
import { afterTax } from './oddsMath.js';

export const ARB_BOOKS = { betika: 'Betika', odibets: 'OdiBets', sportpesa: 'SportPesa', betgr8: 'Betgr8' };

/** Latest arbs from the last full scan, for the dashboard. */
export const arbBoard = { at: null, list: [] };

/** Tax on winnings per bookmaker: SportPesa takes none (see books/sportpesa.js); the others as BETIKA_WINNINGS_TAX. */
export const taxOf = (book, s) => s.winningsTax?.[book] ?? (book === 'sportpesa' ? 0 : s.winningsTax?.betika ?? 0);

/**
 * Arbs in scanned events: [{ id, sport, home, away, start, market, description, legs: [{ book, title, name, point, price, stake, returns }],
 * margin, total, profit }], best first. `margin` = guaranteed profit / total staked.
 * Needs prices from at least two bookmakers; margins above ARB_MAX_MARGIN are treated as misread prices and skipped.
 */
export function findArbs(events, s, now = new Date()) {
  const total = s.arbStake ?? 1000, minM = s.arbMinMargin ?? 0.005, maxM = s.arbMaxMargin ?? 0.1;
  const out = [];
  for (const ev of events ?? []) {
    if (ev.commence_time && new Date(ev.commence_time) <= now) continue; // pre-match only
    const lines = new Map();
    for (const bm of ev.bookmakers ?? []) {
      if (!ARB_BOOKS[bm.key]) continue;
      for (const mkt of bm.markets ?? []) {
        if (mkt.key.endsWith('_lay')) continue;
        const ts = mkt.last_update || bm.last_update;
        if (ts && (now - new Date(ts)) / 1000 > (s.maxLineAgeSeconds ?? 300)) continue;
        for (const [key, line] of groupLines(mkt.key, mkt.outcomes)) {
          if (!lines.has(key)) lines.set(key, { market: line.market, description: line.description, outcomes: new Map() });
          const L = lines.get(key);
          for (const [ok, p] of line.prices) {
            if (!(p.price > 1)) continue;
            const eff = afterTax(p.price, taxOf(bm.key, s));
            const best = L.outcomes.get(ok);
            if (!best || eff > best.eff) L.outcomes.set(ok, { book: bm.key, title: ARB_BOOKS[bm.key], name: p.name, point: p.point, price: p.price, eff });
          }
        }
      }
    }
    for (const L of lines.values()) {
      const legs = [...L.outcomes.values()];
      if (legs.length < 2 || new Set(legs.map((x) => x.book)).size < 2) continue;
      // a 3-way market needs all three outcomes; groupLines keys a line by its outcome names, so a line has them all
      const sum = legs.reduce((t, x) => t + 1 / x.eff, 0);
      const margin = 1 / sum - 1;
      if (margin < minM || margin > maxM) continue;
      const staked = legs.map((x) => Math.max(10, Math.round((total * (1 / x.eff)) / sum)));
      const all = staked.reduce((t, x) => t + x, 0);
      const full = legs.map((x, i) => ({ book: x.book, title: x.title, name: x.name, point: x.point, price: x.price, stake: staked[i], returns: Math.round(staked[i] * x.eff) }));
      out.push({
        id: ev.id, sport: ev.sport_key, home: ev.home_team, away: ev.away_team, start: ev.commence_time,
        market: L.market, description: L.description, legs: full, margin, total: all,
        profit: Math.min(...full.map((x) => x.returns)) - all,
      });
    }
  }
  return out.sort((a, b) => b.margin - a.margin);
}

const sent = new Map(); // arb key -> margin last sent (each arb is sent once, again only if it grows)
const arbKey = (a) => `${a.id}|${a.market}|${a.description ?? ''}|${a.legs.map((x) => `${x.book}:${x.name}:${x.point ?? ''}`).join(',')}`;

/** Arbs not sent to Telegram yet (or grown by a percentage point since). Remembers them. */
export function newArbs(list) {
  const fresh = list.filter((a) => { const m = sent.get(arbKey(a)); return m == null || a.margin >= m + 0.01; });
  for (const a of fresh) sent.set(arbKey(a), a.margin);
  return fresh;
}

const MARKET = { h2h: 'Winner', totals: 'Total', spreads: 'Handicap', totals_h1: '1st half total', totals_q1: '1st quarter total' };
export const marketName = (m) => MARKET[m] ?? m.replace(/_/g, ' ');

/** One arb as Telegram text. */
export function arbText(a) {
  const when = a.start ? new Date(a.start).toLocaleString('en-GB', { timeZone: 'Africa/Nairobi', weekday: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  return [`ARBITRAGE +${(a.margin * 100).toFixed(1)}%: ${a.home} vs ${a.away}${when ? ` (${when})` : ''}`,
    `${marketName(a.market)}${a.description ? ` - ${a.description}` : ''}`,
    ...a.legs.map((x) => `${x.title}: ${x.name}${x.point != null ? ` ${x.point}` : ''} @ ${x.price} - stake KES ${x.stake} (returns ${x.returns})`),
    `Total KES ${a.total}, about +KES ${a.profit} whichever wins. Place both quickly and check the prices first - they move.`].join('\n');
}
