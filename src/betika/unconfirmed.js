// Bets Betika answered "Your bet is being processed" (or never answered) have no ticket number, so the normal
// history check can't find them. Here they are looked up in My Bets by stake, time, odds and team names. Found:
// they get Betika's ticket and, from then on, its real status and payout. Not there, although My Bets covers that
// time: Betika never took them - 'not_placed'. Read-only towards Betika; it only corrects our own bet log.

import { applyHistory, matchHistory } from './history.js';

const ODDS_KEYS = /^(total_odd|total_odds|odds|odd|odd_value|total_odd_value|bet_odds)$/i;
const TIME_KEYS = /^(created|created_at|create_date|date_created|bet_date|placed_at|placed_on|date|time|created_time|bet_time)$/i;
const STAKE_KEYS = /^(bet_amount|stake|amount|stake_amount)$/i;

const num = (v) => { const n = Number(String(v ?? '').replace(/[^0-9.\-]/g, '')); return Number.isFinite(n) && String(v ?? '').trim() !== '' ? n : null; };
const field = (o, re) => { const k = Object.keys(o).find((x) => re.test(x)); return k == null ? undefined : o[k]; };

/** The bets in Betika's history replies: objects with a ticket id and a stake. */
export function historyBets(bodies) {
  const out = [], seen = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (!v || typeof v !== 'object') return;
    if ((v.short_bet_id != null || v.bet_id != null) && field(v, STAKE_KEYS) != null) {
      const id = String(v.short_bet_id ?? v.bet_id);
      if (!seen.has(id)) { seen.add(id); out.push(v); }
      return;
    }
    Object.values(v).forEach(walk);
  };
  walk(bodies);
  return out;
}

/**
 * When Betika says a bet was made. Its times may carry no time zone: those are read both as Kenyan time (UTC+3) and
 * as UTC, and either may match.
 */
export function timesOf(o) {
  const v = field(o, TIME_KEYS);
  if (v == null || v === '') return [];
  if (typeof v === 'number' || /^\d{10,13}$/.test(String(v))) { const n = Number(v); return [new Date(n < 1e12 ? n * 1000 : n)]; }
  const s = String(v).trim().replace(' ', 'T');
  if (/[zZ]|[+-]\d\d:?\d\d$/.test(s)) { const d = new Date(s); return Number.isNaN(+d) ? [] : [d]; }
  return [new Date(`${s}+03:00`), new Date(`${s}Z`)].filter((d) => !Number.isNaN(+d));
}

/** Every piece of text in a history bet (team names live in nested match lists), lower case. */
function textOf(o) {
  const parts = [];
  const walk = (v, depth) => {
    if (depth > 4) return;
    if (typeof v === 'string') parts.push(v);
    else if (Array.isArray(v)) v.forEach((x) => walk(x, depth + 1));
    else if (v && typeof v === 'object') Object.values(v).forEach((x) => walk(x, depth + 1));
  };
  walk(o, 0);
  return parts.join(' ').toLowerCase();
}

const COMMON = new Set(['state', 'university', 'college', 'saint', 'north', 'south', 'east', 'west', 'central', 'city', 'united',
  'the', 'and', 'vs', 'v', 'fc', 'st', 'at', 'of']);
/** How many of the two teams in "A @ B" / "A vs B" are named in the text (by a distinctive word of 4+ letters). */
export function teamsNamed(matchup, text) {
  const sides = String(matchup ?? '').split(/\s+(?:@|vs\.?|v)\s+/i);
  let hit = 0;
  for (const side of sides) {
    const words = side.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length >= 4 && !COMMON.has(w));
    if (words.some((w) => new RegExp(`\\b${w}\\b`).test(text))) hit++;
  }
  return hit;
}

/**
 * Find each unconfirmed bet in the history. bets: our bets (status 'unknown', no ticket). claimed: tickets already
 * in our log. Returns Map(bet -> history object). A bet matches on the same stake, a time within `windowMin` of
 * ours, and the odds (within 5%) or a team name; when two history bets fit equally well, neither is taken.
 */
export function findUnconfirmed(items, bets, { claimed = new Set(), windowMin = 20 } = {}) {
  const found = new Map(), used = new Set(claimed);
  for (const b of [...bets].sort((x, y) => new Date(x.at) - new Date(y.at))) {
    const at = +new Date(b.at), odds = Number(b.odds ?? b.expectedOdds);
    let best = null, bestScore = 0, tie = false;
    for (const o of items) {
      const id = String(o.short_bet_id ?? o.bet_id);
      if (used.has(id) || used.has(String(o.bet_id))) continue;
      if (num(field(o, STAKE_KEYS)) !== Number(b.stake)) continue;
      if (!timesOf(o).some((d) => Math.abs(+d - at) <= windowMin * 60_000)) continue;
      const theirs = num(field(o, ODDS_KEYS));
      const oddsOk = theirs != null && odds > 0 && Math.abs(theirs / odds - 1) <= 0.05;
      const score = (oddsOk ? 2 : 0) + teamsNamed(b.matchup, textOf(o));
      if (score === 0) continue;
      if (score > bestScore) { best = o; bestScore = score; tie = false; } else if (score === bestScore) tie = true;
    }
    if (best && !tie) { found.set(b, best); used.add(String(best.short_bet_id ?? best.bet_id)); }
  }
  return found;
}

/**
 * Does the history cover this moment? Only then can "not in My Bets" mean "never placed". True when the history
 * bets carry readable stakes and times and the oldest of them is at least an hour older than `at`.
 */
export function covers(items, at) {
  const times = items.flatMap((o) => (num(field(o, STAKE_KEYS)) != null ? timesOf(o) : [])).map(Number);
  return times.length >= 3 && Math.min(...times) <= +new Date(at) - 3_600_000;
}

/**
 * Apply the search to our bet log. Found: status 'placed' with Betika's ticket (its result follows from the normal
 * history check). Missing from a history that covers its time and over 3 hours old: 'not_placed' (statusWas keeps
 * 'unknown'; a later find still restores it). Returns { confirmed, notPlaced }.
 */
export function settleUnconfirmed(bets, items, { now = new Date(), markMissing = true } = {}) {
  const pending = bets.filter((b) => b.live && !b.betId && (b.status === 'unknown' || (b.status === 'not_placed' && b.statusWas === 'unknown'))
    && +now - new Date(b.at) < 35 * 86_400_000);
  const claimed = new Set(bets.flatMap((b) => [b.betId, b.betIdLong].filter(Boolean).map(String)));
  const found = findUnconfirmed(items, pending, { claimed });
  // "never placed" only once the stake field is proven to mean our stake: on 2+ known tickets it must equal ours
  const byId = new Map(items.map((o) => [String(o.short_bet_id ?? o.bet_id).toUpperCase(), o]));
  const known = bets.filter((b) => b.betId && byId.has(String(b.betId).toUpperCase()));
  const stakeTrusted = known.length >= 2 && known.every((b) => num(field(byId.get(String(b.betId).toUpperCase()), STAKE_KEYS)) === Number(b.stake));
  let confirmed = 0, notPlaced = 0;
  for (const b of pending) {
    const o = found.get(b);
    if (o) {
      Object.assign(b, { status: 'placed', statusWas: 'unknown', betId: String(o.short_bet_id ?? o.bet_id), betIdLong: o.bet_id != null ? String(o.bet_id) : undefined,
        confirmedFrom: 'history', confirmedAt: new Date(now).toISOString() });
      confirmed++;
    } else if (markMissing && stakeTrusted && b.status === 'unknown' && +now - new Date(b.at) > 3 * 3_600_000 && covers(items, b.at)) {
      Object.assign(b, { status: 'not_placed', statusWas: 'unknown', notPlacedAt: new Date(now).toISOString() });
      notPlaced++;
    }
  }
  return { confirmed, notPlaced, stakeTrusted };
}

const DONE = ['won', 'lost', 'void'];

/** Placed bets Betika hasn't settled yet, from minAge after placing up to 3 days. */
export function openBets(bets, { now = new Date(), minAge = 20 * 60_000 } = {}) {
  return bets.filter((b) => b.live && b.status === 'placed' && b.betId && !DONE.includes(b.betikaStatus)
    && +now - new Date(b.at) > minAge && +now - new Date(b.at) < 3 * 86_400_000);
}

/**
 * The per-minute look at My Bets (recent bets only): confirms "being processed" bets and records Betika's
 * result for open bets as soon as they're settled. Returns { confirmed, updated, settled: [bets just settled] }.
 */
export function quickCheck(bets, bodies, { now = new Date() } = {}) {
  const { confirmed } = settleUnconfirmed(bets, historyBets(bodies), { now, markMissing: false });
  const open = bets.filter((b) => b.live && b.status === 'placed' && b.betId && !DONE.includes(b.betikaStatus));
  const found = matchHistory(bodies, open.map((b) => ({ short: b.betId, long: b.betIdLong })));
  const updated = applyHistory(bets, found, now);
  return { confirmed, updated, settled: open.filter((b) => DONE.includes(b.betikaStatus)) };
}

/** "Result: Lakers (Lakers vs Celtics) won - +KES 85" */
export function resultLine(b) {
  const p = b.betikaProfit ?? 0;
  const money = b.betikaStatus === 'void' ? 'stake back' : `${p >= 0 ? '+' : '-'}KES ${Math.abs(Math.round(p))}`;
  return `Result: ${b.selection ?? 'bet'}${b.matchup ? ` (${b.matchup})` : ''} ${b.betikaStatus} - ${money}`;
}
