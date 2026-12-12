// Basketball player props (PLAYER_PROPS=true): Pinnacle's player over/unders (from OddsPapi) against the same
// player and line at a sportsbook (Betgr8). Players are matched by their Sportradar id (sr:player:N), which
// OddsPapi, Betgr8 and Sportradar's NBA box scores all use. All markets include overtime.
//
// Honest limits: Pinnacle takes a bigger margin on props (about 5-8%) and takes smaller bets on them, so its
// fair price is less certain than on game lines - props need PROPS_MIN_EV (default 6%), and only one prop per
// player per game is bet (a player's points, points+rebounds and so on win and lose together).
// Settled from Sportradar's NBA box score; a player who doesn't play is a push (sportsbooks void those bets).
import { firstDryRuns, payout } from './settle.js';

/** Our market key -> OddsPapi market type, Betgr8 market number, the box-score number it settles on, a label. */
export const PROP_TYPES = {
  player_points: { papi: 'playertotals-points', betgr8: 2039, label: 'Player points', stat: (s) => s.points },
  player_rebounds: { papi: 'playertotals-rebounds', betgr8: 2041, label: 'Player rebounds', stat: (s) => s.rebounds },
  player_assists: { papi: 'playertotals-assists', betgr8: 2040, label: 'Player assists', stat: (s) => s.assists },
  player_threes: { papi: 'playertotals-3pointers', betgr8: 2042, label: 'Player 3-pointers', stat: (s) => s.three_points_made },
  player_pra: { papi: 'playertotals-ptsassreb', betgr8: 2134, label: 'Player pts+reb+ast', stat: (s) => s.points + s.rebounds + s.assists },
  player_pr: { papi: 'playertotals-ptsreb', betgr8: 2131, label: 'Player pts+reb', stat: (s) => s.points + s.rebounds },
  player_pa: { papi: 'playertotals-ptsass', betgr8: 2130, label: 'Player pts+ast', stat: (s) => s.points + s.assists },
  player_ra: { papi: 'playertotals-assreb', betgr8: 2132, label: 'Player reb+ast', stat: (s) => s.rebounds + s.assists },
  player_steals: { papi: 'playertotals-steals', betgr8: 2036, label: 'Player steals', stat: (s) => s.steals },
  player_blocks: { papi: 'playertotals-blocks', betgr8: 2034, label: 'Player blocks', stat: (s) => s.blocks },
};

export const isProp = (market) => String(market ?? '').startsWith('player_');
export const PROP_BY_PAPI = Object.fromEntries(Object.entries(PROP_TYPES).map(([k, v]) => [v.papi, k]));
export const PROP_BY_BETGR8 = Object.fromEntries(Object.entries(PROP_TYPES).map(([k, v]) => [v.betgr8, k]));

/** "Young, Trae" (sportsbooks) -> "trae young"; "Trae Young" -> "trae young" - for a name check when ids are missing. */
export const plainName = (n) => {
  const s = String(n ?? '').trim();
  const [last, first] = s.includes(',') ? s.split(',').map((x) => x.trim()) : [null, null];
  return (first ? `${first} ${last}` : s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
};

/** Time for a props request: an NBA game starts within PROPS_WINDOW_MINUTES and today's requests are under the cap. */
export function propsDue(events, s, store, now = Date.now()) {
  const used = store.data.propsRequests?.day === new Date(now).toDateString() ? store.data.propsRequests.n : 0;
  if (used >= s.propsMaxRequestsPerDay) return false;
  return (events ?? []).some((e) => String(e.sport_key).startsWith('basketball_nba')
    && +new Date(e.commence_time) > now && +new Date(e.commence_time) - now <= s.propsWindowMinutes * 60_000);
}

/** One prop per player per game: the best-EV one of each player's props (other markets untouched). */
export function onePerPlayer(opps) {
  const best = new Map();
  for (const o of opps) {
    if (!isProp(o.market)) continue;
    const k = `${o.eventId}|${o.playerId ?? plainName(o.description)}`;
    if (!best.has(k) || o.ev > best.get(k).ev) best.set(k, o);
  }
  return opps.filter((o) => !isProp(o.market) || best.get(`${o.eventId}|${o.playerId ?? plainName(o.description)}`) === o);
}

/** A placed prop on this player in this game already (bet or unclear), so another one would be the same bet. */
export function playerAlreadyBet(bets, opp) {
  if (!isProp(opp.market)) return false;
  const who = (g) => g.playerId ?? plainName(g.description);
  return bets.some((b) => b.live && ['placed', 'unknown'].includes(b.status) && isProp(b.grade?.market)
    && b.grade.eventId === opp.eventId && who(b.grade) === (opp.playerId ?? plainName(opp.description)));
}

/** won | lost | push for a prop from the player's box-score line; push when the player didn't play. Null = can't tell. */
export function gradeProp(grade, player) {
  const t = PROP_TYPES[grade.market];
  if (!t || grade.point == null) return null;
  if (!player || player.played === false) return 'push';
  const n = t.stat(player.statistics ?? {});
  if (!Number.isFinite(n)) return null;
  if (n === grade.point) return 'push';
  const over = n > grade.point;
  return (grade.outcome === 'Over') === over ? 'won' : 'lost';
}

/** The player's box-score entry in a Sportradar game summary: by sr:player id, else by name. */
export function findPlayer(summary, grade) {
  const all = [...(summary?.home?.players ?? []), ...(summary?.away?.players ?? [])];
  if (grade.playerId) {
    const hit = all.find((p) => p.sr_id === `sr:player:${grade.playerId}`);
    if (hit) return hit;
  }
  const n = plainName(grade.description);
  return all.find((p) => plainName(p.full_name) === n) ?? null;
}

/**
 * Settle pending player props from Sportradar's NBA box scores (2 calls a game: the day's schedule, then the
 * summary, both cached). Props that can't be found after 3 days are marked 'void?' for a manual look.
 */
export async function settleProps(radar, store, log = console, now = Date.now()) {
  if (!radar?.enabled) return { settled: 0 };
  const dry = new Set(firstDryRuns(store.data.bets));
  const pending = store.data.bets.filter((b) => ((b.live && b.status === 'placed') || dry.has(b)) && isProp(b.grade?.market) && !b.result
    && b.grade.commenceTime && now - new Date(b.grade.commenceTime) > 3 * 3600_000);
  let settled = 0;
  for (const b of pending) {
    const g = b.grade;
    const old = now - new Date(g.commenceTime) > 3 * 86400_000;
    const id = await radar.findGame({ sport: 'basketball', competition: 'NBA', parentMatchId: g.eventId, home: g.homeTeam, away: g.awayTeam, start: g.commenceTime }).catch(() => null);
    const summary = id ? await radar.get(`games/${id}/summary.json`, 6 * 3600_000) : null;
    if (!summary || !['closed', 'complete'].includes(summary.status)) {
      if (old) { Object.assign(b, { result: 'void?', settledAt: new Date(now).toISOString() }); settled++; }
      continue;
    }
    const player = findPlayer(summary, g);
    const result = gradeProp(g, player);
    if (!result) continue;
    const t = PROP_TYPES[g.market];
    Object.assign(b, { result, ...payout(b, result), finalScore: player ? `${g.description}: ${t.stat(player.statistics ?? {})}` : `${g.description}: did not play`,
      settledAt: new Date(now).toISOString() });
    settled++;
  }
  if (settled) { store.save(); log.info?.(`settled ${settled} player props from Sportradar box scores`); }
  return { settled };
}
