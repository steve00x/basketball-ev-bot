// Hedging your open bets: a bet on the other side, sized so you get the same back whichever wins.
// If the price has moved your way since you bet, that amount is a profit (a "lock"); if it moved
// against you, it is a smaller, certain loss instead of the full stake (a "cut"). Both are shown
// before anything is placed: nothing here bets on its own.
import { afterTax } from './oddsMath.js';
import { finalOutcome } from './settle.js';
import { SPORTS, sportGroup } from './sports.js';
import { teamSimilarity } from './teamMatch.js';

const U = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toUpperCase();

/** The sport group of a bet: "basketball", "tennis", "soccer", ... (null if unknown). */
export function sportOf(b) {
  if (b.betika?.sport) return b.betika.sport;
  const g = String(b.grade?.sport ?? '').replace(/_manual$/, '');
  return SPORTS[g] ? g : sportGroup(g);
}

/**
 * In-play bets Betika answered with "Your bet is being processed": the bot logs them as unknown,
 * but they are usually placed. Hedge commands include them, flagged so you can check My Bets first.
 */
export const processing = (b) => b.status === 'unknown' && /being processed/i.test(JSON.stringify(b.response ?? b.message ?? ''));

/** Real bets still running: placed (or being processed), not settled, not a hedge, not already hedged, game not long over. */
export function openBets(bets, now = new Date()) {
  return bets.filter((b) => b.live && (b.status === 'placed' || processing(b)) && !b.hedgeOf && !b.hedgedBy
    && !['won', 'lost', 'push'].includes(finalOutcome(b))
    && (b.grade?.commenceTime ? now - new Date(b.grade.commenceTime) < 8 * 3600_000 : now - new Date(b.at) < 24 * 3600_000));
}

/** The Betika game a bet is on, live first: by its stored match id, else by the two team names. */
export function gameOf(b, recs) {
  const id = b.betika?.parentMatchId;
  const byId = id && recs.filter((r) => r.parentMatchId === String(id));
  if (byId?.length) return byId.find((r) => r.live) ?? byId[0];
  const h = b.grade?.homeTeam, a = b.grade?.awayTeam;
  if (!h || !a) return null;
  const score = (r) => Math.max(Math.min(teamSimilarity(h, r.home), teamSimilarity(a, r.away)), Math.min(teamSimilarity(h, r.away), teamSimilarity(a, r.home)));
  const ok = recs.map((r) => ({ r, s: score(r) })).filter((x) => x.s >= 0.75).sort((x, y) => y.s - x.s || (y.r.live ? 1 : 0) - (x.r.live ? 1 : 0));
  return ok[0]?.r ?? null;
}

/** Betika market and button of a bet: stored with it since bet commands came in; worked out from the grade for older bets. */
export function pickOfBet(b, rec) {
  if (b.betika?.market && b.betika?.label) return { market: b.betika.market, label: b.betika.label };
  const g = b.grade ?? {};
  const spec = SPORTS[rec.sport];
  if (!spec) return null;
  const swapped = teamSimilarity(g.homeTeam, rec.away) > teamSimilarity(g.homeTeam, rec.home);
  if (g.market === 'h2h') {
    if (g.outcome === 'Draw') return { market: spec.h2h.title, label: 'X' };
    return { market: spec.h2h.title, label: (g.outcome === g.homeTeam) !== swapped ? '1' : '2' };
  }
  if (g.market === 'totals' && spec.totals && g.point != null) return { market: spec.totals.title, label: `${g.outcome} ${g.point}` };
  const per = /^totals_(h1|q1)$/.exec(g.market ?? '');
  const p = per && spec.periods?.find((x) => x.key === per[1]);
  if (p && g.point != null) return { market: `${p.title} - Total`, label: `${g.outcome} ${g.point}` };
  return null;
}

/** The button(s) that win exactly when this one loses, best first. Null if the bot can't tell. */
export function oppositeOf(market, label) {
  const M = U(market), L = U(label);
  const ou = /^(OVER|UNDER) (\d+(?:\.\d+)?)$/.exec(L);
  if (ou) return [{ market: M, label: `${ou[1] === 'OVER' ? 'UNDER' : 'OVER'} ${ou[2]}` }];
  if (L === 'YES' || L === 'NO') return [{ market: M, label: L === 'YES' ? 'NO' : 'YES' }];
  const x12 = /^(.*?)1X2$/.exec(M); // 3-way: the other two results are a double chance
  if (x12) return [{ market: `${x12[1]}DOUBLE CHANCE`, label: { 1: 'X/2', X: '1/2', 2: '1/X' }[L] }].filter((o) => o.label);
  const dc = /^(.*?)DOUBLE CHANCE$/.exec(M);
  if (dc) return [{ market: `${dc[1]}1X2`, label: { '1/X': '2', 'X/2': '1', '1/2': 'X' }[L] }].filter((o) => o.label);
  if (L === '1' || L === '2') return [{ market: M, label: L === '1' ? '2' : '1' }]; // 2-way: winner, draw no bet
  return null;
}

/**
 * Hedge stake that pays the same whichever side wins, rounded to whole shillings.
 * Returns { stake, ifBet, ifHedge, locked } (profit in each case; locked = the smaller).
 */
export function hedgeSize({ stake, odds, hedgeOdds, tax = 0, minStake = 1 }) {
  const oe = afterTax(odds, tax), he = afterTax(hedgeOdds, tax);
  const h = Math.max(Math.round((stake * oe) / he), minStake);
  const ifBet = stake * oe - stake - h, ifHedge = h * he - h - stake;
  return { stake: h, ifBet, ifHedge, locked: Math.min(ifBet, ifHedge) };
}

/** "13:20" -> 13.33 minutes played (Betika's live clock counts the whole game). */
const minutes = (clock) => { const m = /^(\d+):(\d+)$/.exec(String(clock ?? '')); return m ? Number(m[1]) + Number(m[2]) / 60 : null; };

/**
 * For a basketball over/under on the game, a half or a quarter: points so far and where they are heading,
 * e.g. "52 pts after 9.5 of 12 min - on pace for 66, line 55.5". Null when it can't be worked out.
 */
export function paceNote(rec, market, label) {
  const p = paceOf(rec, market, label);
  return p && `${p.team ? `${p.team} has ` : ''}${p.pts} pts after ${p.played.toFixed(1)} of ${p.end} min - on pace for ${p.pace}, line ${p.line}`;
}

/**
 * Is a basketball total running against your bet? An Under on pace to go over its line, or an Over
 * on pace to stay under, with at least 60% of that quarter / half / game played. Too early, the pace is noise.
 */
export function paceAgainst(rec, market, label) {
  const p = paceOf(rec, market, label);
  if (!p || p.played < 0.6 * p.end) return false;
  return p.side === 'UNDER' ? p.pace > p.line : p.pace < p.line;
}

/** The numbers behind paceNote: { side, line, pts, played, end, pace, team }, or null. */
export function paceOf(rec, market, label) {
  if (rec.sport !== 'basketball' || !rec.live) return null;
  const ou = /^(OVER|UNDER) (\d+(?:\.\d+)?)$/.exec(U(label));
  const sc = /^(\d+):(\d+)$/.exec(String(rec.score ?? ''));
  const played = minutes(rec.clock);
  if (!ou || !sc || played == null || played <= 0) return null;
  const q = /nba|wnba/i.test(rec.competition ?? '') ? 12 : 10;
  const M = U(market);
  const end = /^1ST QUARTER/.test(M) ? q : /^1ST HALF/.test(M) ? 2 * q : /QUARTER|HALF/.test(M) ? null : 4 * q;
  if (!end || played >= end) return null;
  const team = M.includes(U(rec.home)) ? [rec.home, Number(sc[1])] : M.includes(U(rec.away)) ? [rec.away, Number(sc[2])] : null;
  const pts = team ? team[1] : Number(sc[1]) + Number(sc[2]);
  return { side: ou[1], line: Number(ou[2]), pts, played, end, pace: Math.round((pts / played) * end), team: team?.[0] ?? null };
}

/**
 * Several bets on the same market of one game (e.g. the scan backed both teams): one position.
 * What each side pays now, and one bet on the side that pays less so both pay the same.
 * Null when the bets aren't the two sides of one 2-way market (then each is hedged on its own).
 */
export function planGroup(group, rec, book, { tax = 0, minStake = 1 } = {}) {
  const picks = group.map((b) => pickOfBet(b, rec));
  if (picks.some((p) => !p)) return null;
  const M = U(picks[0].market), A = U(picks[0].label);
  const opp = oppositeOf(M, A);
  if (!opp || opp.length !== 1 || opp[0].market !== M) return null;
  const B = opp[0].label;
  if (!picks.every((p) => U(p.market) === M && [A, B].includes(U(p.label)))) return null;
  let pa = 0, pb = 0, staked = 0;
  group.forEach((b, i) => {
    const pay = b.stake * afterTax(b.odds ?? b.expectedOdds, b.grade?.winningsTax ?? tax);
    staked += b.stake;
    if (U(picks[i].label) === A) pa += pay; else pb += pay;
  });
  const before = { [A]: pa - staked, [B]: pb - staked };
  const side = pa >= pb ? B : A; // back the side that pays less
  const e = book.find((x) => U(x.name) === M && U(x.label) === side);
  const base = { bets: group, bet: group[0], rec, pick: picks[0], before, group: true };
  if (!e) return { ...base, reason: `Betika has no "${side}" on ${M.toLowerCase()} right now` };
  const he = afterTax(e.price, tax);
  const gap = Math.abs(pa - pb);
  const name = (l) => (l === '1' ? rec.home : l === '2' ? rec.away : l);
  if (gap / he < minStake / 2) {
    return { ...base, reason: `as even as Betika's minimum stake allows: ${Math.round(before[A])} if ${name(A)}, ${Math.round(before[B])} if ${name(B)}` };
  }
  const h = Math.max(Math.round(gap / he), minStake);
  const after = { [A]: pa + (side === A ? h * he : 0) - staked - h, [B]: pb + (side === B ? h * he : 0) - staked - h };
  const locked = Math.min(after[A], after[B]);
  return { ...base, hedge: { market: e.name, label: e.label, odds: e.price }, size: { stake: h, locked, after }, kind: locked > 0 ? 'lock' : 'cut', pace: paceNote(rec, picks[0].market, picks[0].label), against: paceAgainst(rec, picks[0].market, picks[0].label) };
}

/**
 * Work out a hedge for one open bet: { bet, rec, pick, hedge: { market, label, odds }, size, kind: 'lock'|'cut', pace }
 * or { bet, reason } when there is none. `book` is the game's current Betika markets.
 */
export function planHedge(b, rec, book, { tax = 0, minStake = 1 } = {}) {
  const pick = pickOfBet(b, rec);
  if (!pick) return { bet: b, rec, reason: 'the bot can\'t tell which Betika button this bet was' };
  const opp = oppositeOf(pick.market, pick.label);
  if (!opp) return { bet: b, rec, reason: `no single bet covers the other side of "${pick.label}"` };
  for (const o of opp) {
    const e = book.find((x) => U(x.name) === o.market && U(x.label) === o.label);
    if (!e) continue;
    const odds = b.odds ?? b.expectedOdds;
    const size = hedgeSize({ stake: b.stake, odds, hedgeOdds: e.price, tax: b.grade?.winningsTax ?? tax, minStake });
    return { bet: b, rec, pick, hedge: { market: e.name, label: e.label, odds: e.price }, size, kind: size.locked > 0 ? 'lock' : 'cut', pace: paceNote(rec, pick.market, pick.label), against: paceAgainst(rec, pick.market, pick.label) };
  }
  const lines = book.filter((x) => U(x.name) === opp[0].market).map((x) => x.label);
  return { bet: b, rec, reason: lines.length ? `Betika has no "${opp[0].label}" right now (it has ${[...new Set(lines)].slice(0, 6).join(', ')})`
    : `Betika isn't offering ${opp[0].market.toLowerCase()} on this game right now` };
}
