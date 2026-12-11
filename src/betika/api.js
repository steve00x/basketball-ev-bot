// Betika's public odds API (what www.betika.com itself calls). No login needed.
// Verified against the live site on 2026-11-23.
import { SPORTS } from '../sports.js';
import { competitionFilter } from '../sports.js';
import { betikaPaused, pauseBetika, resumeBetika } from './pause.js';

export const BETIKA_API = 'https://api.betika.com/v1/uo';
export const BETIKA_LIVE_API = 'https://live.betika.com/v1/uo';
export const BASKETBALL_SPORT_ID = SPORTS.basketball.betikaSportId;
// period_id 9 = every upcoming match. Without it Betika returns only today's games
// (Kenya time), so late-night tip-offs were missing.
export const ALL_UPCOMING_PERIOD = 9;

/** Basketball market ids, kept for older callers. See sports.js for every sport. */
export const MARKETS = { winner: SPORTS.basketball.h2h.subType, total: SPORTS.basketball.totals.subType };

/** Kept for older callers: Betika competition filters for basketball keys. */
export const COMPETITIONS = Object.fromEntries(
  ['basketball_nba', 'basketball_wnba', 'basketball_ncaab', 'basketball_euroleague'].map((k) => [k, competitionFilter(k)]));

/** Betika's start_time is Kenya time (EAT, UTC+3) with no zone marker. */
export const parseEat = (s) => new Date(`${s.replace(' ', 'T')}+03:00`);

const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 1 ? n : null; };

/**
 * A Betika goals-market button as a rule on the final score, from Betika's side ('1' = first team):
 * e.g. "X & OVER 1.5" -> { res: ['X'], total: { line: 1.5, over: true } }. Null if not understood.
 */
export function propRule(kind, display, side) {
  const d = String(display ?? '').replace(/\s+/g, ' ').trim().toUpperCase();
  const other = side === '1' ? '2' : '1';
  const tot = (t) => { const m = /^(OVER|UNDER) (\d+\.5)$/.exec(t); return m ? { line: Number(m[2]), over: m[1] === 'OVER' } : null; };
  const res = (t) => ({ 1: ['1'], X: ['X'], 2: ['2'], '1/X': ['1', 'X'], 'X/2': ['X', '2'], '1/2': ['1', '2'] })[t] ?? null;
  const yn = (t) => (t === 'YES' ? true : t === 'NO' ? false : null);
  const parts = d.split(' & ');
  switch (kind) {
    case 'btts': return yn(d) == null ? null : { btts: yn(d) };
    case 'team_total': { const t = tot(d); return t ? { team: { side, ...t } } : null; }
    case 'res_total': case 'dc_total': {
      const r = res(parts[0]), t = tot(parts[1] ?? '');
      return r && t && (kind === 'dc_total') === (r.length === 2) ? { res: r, total: t } : null;
    }
    case 'total_btts': { const t = tot(parts[0]), b = yn(parts[1]); return t && b != null ? { total: t, btts: b } : null; }
    case 'res_btts': case 'dc_btts': {
      const r = res(parts[0]), b = yn(parts[1]);
      return r && b != null && (kind === 'dc_btts') === (r.length === 2) ? { res: r, btts: b } : null;
    }
    case 'multigoals': {
      if (d === 'NO GOAL') return { range: [0, 0] };
      const m = /^(\d+)-(\d+)$/.exec(d) ?? /^(\d+)\+$/.exec(d);
      return m ? { range: [Number(m[1]), m[2] != null ? Number(m[2]) : 99] } : null;
    }
    case 'clean_sheet': return yn(d) == null ? null : { zero: other, ...(yn(d) ? {} : { neg: true }) };
    case 'win_to_nil': return yn(d) == null ? null : { res: [side], zero: other, ...(yn(d) ? {} : { neg: true }) };
    default: return null;
  }
}

/** One Over/Under ladder (market `st`) of a listing row: [{ point, over, under }], sorted. */
function ladderOf(m, st) {
  const mk = (m.odds ?? []).find((o) => Number(o.sub_type_id) === st);
  if (!mk) return [];
  const lines = new Map();
  for (const o of mk.odds ?? []) {
    const side = /over|under/i.exec(`${o.odd_key ?? ''} ${o.display ?? ''}`)?.[0]?.toLowerCase();
    const pt = /total=([\d.]+)/.exec(o.special_bet_value ?? '')?.[1];
    const price = num(o.odd_value);
    if (!side || pt === undefined || !price) continue;
    if (!lines.has(Number(pt))) lines.set(Number(pt), { point: Number(pt) });
    lines.get(Number(pt))[side] = price;
  }
  return [...lines.values()].filter((l) => l.over && l.under).sort((a, b) => a.point - b.point);
}

/**
 * Merge a sport's winner (h2h) and totals listings into one record per match:
 * { sport, parentMatchId, matchId, home, away, start, competition, category,
 *   winner: [home, away] | null, draw: price | null, totals: [{ point, over, under }] }
 * For 1X2 markets `draw` holds the X price; for 2-way markets it is null.
 */
export function parseListings(winnerJson, totalJson, spec = SPORTS.basketball, sport = 'basketball') {
  const byId = new Map();
  const base = (m) => {
    if (!byId.has(m.parent_match_id)) {
      byId.set(m.parent_match_id, {
        sport, parentMatchId: String(m.parent_match_id), matchId: String(m.match_id),
        home: m.home_team, away: m.away_team, start: parseEat(m.start_time),
        competition: m.competition_name, category: m.category, winner: null, draw: null, totals: [],
        doubleChance: null, drawNoBet: null, teamTotals: null,
      });
    }
    return byId.get(m.parent_match_id);
  };
  for (const m of winnerJson?.data ?? []) {
    const mk = (m.odds ?? []).find((o) => Number(o.sub_type_id) === spec.h2h.subType);
    if (!mk) continue;
    const by = (d) => num(mk.odds.find((o) => String(o.display).trim().toUpperCase() === d)?.odd_value);
    const home = by('1'), away = by('2'), draw = by('X');
    if (!home || !away) continue;
    if (spec.h2h.draw && !draw) continue; // a 1X2 without its draw price is incomplete
    const rec = base(m);
    rec.winner = [home, away];
    rec.draw = spec.h2h.draw ? draw : null;
    // Double Chance / Draw No Bet arrive in the same listing call (sub_type_id=1,10,11)
    const extra = (st) => (m.odds ?? []).find((o) => Number(o.sub_type_id) === st);
    const dc = spec.doubleChance && extra(spec.doubleChance.subType);
    if (dc) {
      const p = (d) => num(dc.odds.find((o) => String(o.display).trim().toUpperCase() === d)?.odd_value);
      const v = { '1X': p('1/X'), 'X2': p('X/2'), '12': p('1/2') };
      if (v['1X'] && v.X2 && v['12']) rec.doubleChance = v;
    }
    // goals markets for the soccer model: every button with its rule
    for (const pr of spec.props ?? []) {
      for (const mk of (m.odds ?? []).filter((o) => Number(o.sub_type_id) === pr.subType)) {
        for (const o of mk.odds ?? []) {
          const price = num(o.odd_value);
          const rule = price && propRule(pr.kind, o.display, pr.side);
          if (rule) (rec.props ??= []).push({ kind: pr.kind, title: mk.name, label: String(o.display).trim(), price, rule });
        }
      }
    }
    const dnb = spec.drawNoBet && extra(spec.drawNoBet.subType);
    if (dnb) {
      const p = (d) => num(dnb.odds.find((o) => String(o.display).trim() === d)?.odd_value);
      if (p('1') && p('2')) rec.drawNoBet = [p('1'), p('2')];
    }
  }
  if (spec.totals) {
    for (const m of totalJson?.data ?? []) {
      const mk = (m.odds ?? []).find((o) => Number(o.sub_type_id) === spec.totals.subType);
      if (!mk) continue;
      const lines = new Map();
      for (const o of mk.odds) {
        const side = /over|under/i.exec(`${o.odd_key ?? ''} ${o.display ?? ''}`)?.[0]?.toLowerCase();
        const pt = /total=([\d.]+)/.exec(o.special_bet_value ?? '')?.[1] ?? /([\d.]+)\s*$/.exec(o.odd_key ?? '')?.[1];
        const price = num(o.odd_value);
        if (!side || pt === undefined || !price) continue;
        const point = Number(pt);
        if (!lines.has(point)) lines.set(point, { point });
        lines.get(point)[side] = price;
      }
      base(m).totals = [...lines.values()].filter((l) => l.over && l.under).sort((a, b) => a.point - b.point);
    }
    // Team totals arrive in the same listing call (sub_type_id=225,227,228)
    if (spec.teamTotals) {
      for (const m of totalJson?.data ?? []) {
        const ladder = (st) => {
          const mk = (m.odds ?? []).find((o) => Number(o.sub_type_id) === st);
          if (!mk) return [];
          const lines = new Map();
          for (const o of mk.odds) {
            const side = /over|under/i.exec(`${o.odd_key ?? ''} ${o.display ?? ''}`)?.[0]?.toLowerCase();
            const pt = /total=([\d.]+)/.exec(o.special_bet_value ?? '')?.[1];
            const price = num(o.odd_value);
            if (!side || pt === undefined || !price) continue;
            if (!lines.has(Number(pt))) lines.set(Number(pt), { point: Number(pt) });
            lines.get(Number(pt))[side] = price;
          }
          return [...lines.values()].filter((l) => l.over && l.under).sort((a, b) => a.point - b.point);
        };
        const h = ladder(spec.teamTotals.homeSubType), a = ladder(spec.teamTotals.awaySubType);
        if (h.length || a.length) base(m).teamTotals = { home: h, away: a };
      }
    }
    // 1st half / 1st quarter totals and team totals (same listing call)
    if (spec.periods) {
      for (const m of totalJson?.data ?? []) {
        for (const p of spec.periods) {
          const totals = ladderOf(m, p.totals), home = ladderOf(m, p.teamHome), away = ladderOf(m, p.teamAway);
          if (!totals.length && !home.length && !away.length) continue;
          const rec = base(m);
          (rec.periods ??= {})[p.key] = { totals, teamTotals: { home, away } };
        }
      }
    }
  }
  return [...byId.values()];
}

export class BetikaAPI {
  constructor({ fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
    Object.assign(this, { fetchImpl, timeoutMs });
  }

  /**
   * GET a Betika JSON reply, retrying twice (after 1.5 s, then 3 s) when it fails: an empty or cut-off
   * reply ("Unexpected end of JSON input"), a timeout, a dropped connection or a 5xx/429 from Betika.
   */
  async getJson(url, { tries = 3, waitMs = 1500 } = {}) {
    // api.betika.com only: its security service blocks with a 403 (live.betika.com is separate)
    const part = new URL(url).host === new URL(BETIKA_API).host ? 'api' : null;
    const paused = part && betikaPaused(part);
    if (paused) throw new Error(paused);
    let last;
    for (let i = 0; i < tries; i++) {
      if (i) await new Promise((r) => setTimeout(r, waitMs * i));
      try {
        const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(this.timeoutMs), headers: { accept: 'application/json' } });
        if (!res.ok) {
          last = new Error(`Betika API ${new URL(url).pathname}: HTTP ${res.status}`);
          if (res.status === 403 && part) {
            pauseBetika(part, 'HTTP 403');
            last = new Error(`Betika API ${new URL(url).pathname}: HTTP 403 (blocked) - ${betikaPaused(part)}`);
          }
          if (res.status < 500 && res.status !== 429) throw last; // a 4xx won't fix itself
          continue;
        }
        if (part) resumeBetika(part);
        return typeof res.text === 'function' ? JSON.parse(await res.text()) : await res.json();
      } catch (e) {
        if (e === last) throw e;
        last = e;
      }
    }
    throw last;
  }

  async listing(subTypeId, { sportId = BASKETBALL_SPORT_ID, maxPages = 15, limit = 100 } = {}) {
    const all = [];
    for (let page = 1; page <= maxPages; page++) {
      const url = new URL(`${BETIKA_API}/matches`);
      Object.entries({ sport_id: sportId, sub_type_id: subTypeId, page, limit, sort_id: 1, period_id: ALL_UPCOMING_PERIOD, esports: false })
        .forEach(([k, v]) => url.searchParams.set(k, v));
      const json = await this.getJson(url);
      const rows = json.data ?? [];
      all.push(...rows);
      if (!rows.length || all.length >= Number(json.meta?.total ?? 0)) break;
    }
    return { data: all };
  }

  /** All upcoming matches of one sport group ("soccer", "tennis", ...) with its comparable markets. */
  async matches(sport) {
    const spec = SPORTS[sport];
    if (!spec) throw new Error(`unknown sport "${sport}"`);
    const opts = { sportId: spec.betikaSportId };
    const [winner, total] = await Promise.all([
      this.listing([spec.h2h.subType, spec.doubleChance?.subType, spec.drawNoBet?.subType, ...(spec.props ?? []).map((p) => p.subType)].filter(Boolean).join(','), opts),
      spec.totals ? this.listing([spec.totals.subType, spec.teamTotals?.homeSubType, spec.teamTotals?.awaySubType,
        ...(spec.periods ?? []).flatMap((p) => [p.totals, p.teamHome, p.teamAway])].filter(Boolean).join(','), opts) : Promise.resolve(null),
    ]);
    return parseListings(winner, total, spec, sport);
  }

  /** Several sport groups at once; one failing sport doesn't stop the others. */
  async allMatches(sports, log = console) {
    const out = [];
    for (const sport of sports) {
      try {
        out.push(...(await this.matches(sport)));
      } catch (e) {
        log.warn?.(`betika: ${sport} odds unavailable: ${e.message}`);
      }
    }
    return out;
  }

  async basketball() { return this.matches('basketball'); }

  /**
   * In-play matches of one sport (Betika's live feed: same market ids as pre-game, filter `sport=`).
   * Only prices Betika takes right now are kept: bet_status STARTED, market_active 1, odd_active 1.
   */
  async liveMatches(sport) {
    const spec = SPORTS[sport];
    if (!spec) throw new Error(`unknown sport "${sport}"`);
    const subTypes = [spec.h2h.subType, spec.totals?.subType, spec.doubleChance?.subType, spec.drawNoBet?.subType].filter(Boolean);
    const url = new URL(`${BETIKA_LIVE_API}/matches`);
    Object.entries({ page: 1, limit: 1000, sub_type_id: subTypes.join(','), sport: spec.betikaSportId, sort: 1 })
      .forEach(([k, v]) => url.searchParams.set(k, v));
    const rows = (await this.getJson(url, { waitMs: 1000 })).data ?? []; // live: shorter waits between tries
    const open = rows.filter((m) => m.bet_status === 'STARTED' && Number(m.active) === 1 && Number(m.sport_id) === spec.betikaSportId)
      .map((m) => ({ ...m, odds: (m.odds ?? []).filter((o) => Number(o.market_active) === 1)
        .map((o) => ({ ...o, odds: (o.odds ?? []).filter((x) => Number(x.odd_active) === 1 && Number(x.odd_value) > 1) })) }));
    const byParent = new Map(open.map((m) => [String(m.parent_match_id), m]));
    return parseListings({ data: open }, { data: open }, spec, sport).map((rec) => {
      const m = byParent.get(rec.parentMatchId);
      return { ...rec, live: true, liveMatchId: String(m.match_id), clock: m.match_time, period: m.event_status, score: m.current_score,
        redCards: (Number(m.home_red_card) || 0) + (Number(m.away_red_card) || 0), ...liveStats(m, sport) };
    });
  }

  async allLiveMatches(sports, log = console) {
    const out = [];
    for (const sport of sports) {
      try { out.push(...(await this.liveMatches(sport))); } catch (e) { log.warn?.(`betika: ${sport} live odds unavailable: ${e.message}`); }
    }
    return out;
  }

  /**
   * Every market Betika shows for one game (what its match page loads): [{ sub, name, label, price, sbv }].
   * In-play games come from the live feed (by live match id); only open markets and prices are kept.
   */
  async matchMarkets({ parentMatchId, liveMatchId = null }) {
    const url = new URL(`${liveMatchId ? BETIKA_LIVE_API : BETIKA_API}/match`);
    if (liveMatchId) url.searchParams.set('id', liveMatchId);
    else url.searchParams.set('parent_match_id', parentMatchId);
    return parseMarkets((await this.getJson(url, { tries: 2 })).data);
  }
}

/**
 * What Betika's live feed tells about a game beyond the score (for the dashboard's Live bets):
 * half-time score, each quarter's / set's / half's score, and in soccer corners and cards per team.
 */
export function liveStats(m, sport) {
  const pair = (h, a) => [Number(h) || 0, Number(m[a]) || 0];
  const ht = /^\d+:\d+$/.test(String(m.ht_score ?? '')) ? m.ht_score : null;
  const periods = (Array.isArray(m.set_score) ? m.set_score : []).filter((x) => /^\d+:\d+$/.test(String(x?.score ?? ''))).map((x) => ({ n: String(x.set), score: x.score }));
  const stats = sport === 'soccer'
    ? { corners: pair(m.home_corners, 'away_corners'), yellow: pair(m.home_yellow_card, 'away_yellow_card'), red: pair(m.home_red_card, 'away_red_card') }
    : null;
  return { htScore: ht, periodScores: periods, stats }; // not "periods": that holds the 1st half / quarter markets
}

/** A match page's markets as flat buttons; closed markets/prices (live feed flags) and prices of 1 or less are dropped. */
export function parseMarkets(data) {
  const out = [];
  const seen = new Set(); // Betika sometimes lists a market twice
  const open = (x, k) => x[k] == null || Number(x[k]) === 1;
  for (const m of data ?? []) {
    if (!open(m, 'market_active')) continue;
    const name = String(m.name ?? '').replace(/\s+/g, ' ').trim();
    for (const o of m.odds ?? []) {
      const price = num(o.odd_value);
      if (!price || !open(o, 'odd_active') || !open(o, 'market_active')) continue;
      const label = String(o.display ?? '').replace(/\s+/g, ' ').trim();
      if (seen.has(`${name}|${label}`)) continue;
      seen.add(`${name}|${label}`);
      out.push({ sub: Number(m.sub_type_id), name, label, price, sbv: o.special_bet_value ?? '' });
    }
  }
  return out;
}
