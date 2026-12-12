// Betgr8 (betgr8.com/ke): football and basketball odds read from its own site's public odds requests (looked at 2026-12-13).
// Its automated-browser test passed (2026-12-13): odds requests answer normally, nothing to disguise.
//   games + odds  GET ke.api.betgr8.com/api/sb/pal/highlights/v2/en/{sport}/3/0?pageSize=500
//                 -> { E: [games], O: { gameId: { "<market>_<selection>[@line]": { v: price } } }, MKT: [...] }
//                 (about the next 17 hours of games; refreshed every scan)
//   one game      GET ke.api.betgr8.com/api/sb/pal/event/en/{gameId}
//                 -> { E: game, O: { "<sport>_<market>": { "<market>_<selection>[@line]": { v } } } }
// Prices of -1 are suspended. Football markets used: 1 1X2 (1 home, 2 draw, 3 away), 10 double chance (9 1X, 11 X2,
// 10 12), 11 draw no bet (4 home, 5 away), 17 total goals (12 over, 13 under), 27 both teams to score (74 yes, 76 no).
// Basketball markets used (all including overtime):
//   2300 money line (4 home, 5 away), 2002 total (12 over, 13 under), 2000 handicap (1714 home, 1715 away;
//   the line is always the HOME team's handicap), 2004 / 2005 home / away team total.
//   bet           POST ke.api.betgr8.com/api/sb/pb/placebet with the login cookie (recorded from a real bet, 2026-12-13)
//                 { betType: 1, selections: [{ selectionId: "<gameId>$<key>", oddsValue, ... }], subBets: [{ stake, groupingId: 1 }], ... }
//                 -> { bid, sel: [{ oddsValue }], stkgrs, wt: { amount: { amount: balance after } } }
//   logged in?    GET ke.api.betgr8.com/user/checkSession (401 = no);  balance  GET .../accountapi/v1/wallet/balance -> userBalance.amount
// Real bets only with BETGR8_LIVE=true; otherwise a dry run (prices checked, bets never sent).
import puppeteer from 'puppeteer';
import { findRow } from '../teamMatch.js';
import { PROP_BY_BETGR8, plainName } from '../props.js';

export const BETGR8_HOME = 'https://betgr8.com/ke/';
const API = 'https://ke.api.betgr8.com/api/sb/pal';
const SPORT = { soccer: 1, basketball: 2 };
const Q = 'v_=4&src=mobile';
const BET_URL = `https://ke.api.betgr8.com/api/sb/pb/placebet?${Q}`;
const BALANCE_URL = `https://ke.api.betgr8.com/accountapi/v1/wallet/balance?${Q}`;
const SESSION_URL = `https://ke.api.betgr8.com/user/checkSession?${Q}`;

/** "2000_1714@-6.5" -> { market: 2000, sel: 1714, line: -6.5 }; "2300_4" -> line null. */
export function parseKey(k) {
  const m = /^(\d+)_(\d+)(?:@([-+]?[\d.]+))?$/.exec(String(k));
  if (m) return { market: Number(m[1]), sel: Number(m[2]), line: m[3] != null ? Number(m[3]) : null };
  // player props: "2039_12@sr:player:3074271_17.5" (market, over/under, the player's Sportradar number, line)
  const p = /^(\d+)_(\d+)@sr:player:(\d+)_([-+]?[\d.]+)$/.exec(String(k));
  return p ? { market: Number(p[1]), sel: Number(p[2]), playerId: p[3], line: Number(p[4]) } : null;
}

/**
 * Betgr8's basketball player over/unders from one game's prices, as { player_points: [...] } outcomes named
 * by the player (`names`: Sportradar number -> the name the sharp book uses, so both books' lines match).
 */
export function propMarkets(gameId, prices, names = new Map()) {
  const out = new Map();
  for (const [key, val] of Object.entries(prices ?? {})) {
    const price = Number(val?.v);
    if (!(price > 1)) continue;
    const p = parseKey(key);
    const ours = p?.playerId ? PROP_BY_BETGR8[p.market] : null;
    if (!ours || (p.sel !== 12 && p.sel !== 13)) continue;
    const own = val.p?.[`sr:player:${p.playerId}`];
    const name = names.get(p.playerId) ?? own;
    if (!name) continue;
    if (!out.has(ours)) out.set(ours, []);
    out.get(ours).push({ name: p.sel === 12 ? 'Over' : 'Under', point: p.line, description: name, playerId: p.playerId,
      ...(own && plainName(own) !== plainName(name) ? { bookName: own } : {}), price, ref: { game: String(gameId), key, odds: price } });
  }
  return [...out].map(([k, outcomes]) => ({ key: k, outcomes }));
}

/** A game's price map (`{ key: { v } }`) -> the bot's market format, each outcome with `ref` for the bet slip. */
export function toMarkets(gameId, prices, home, away, sport = 'basketball') {
  const out = new Map();
  const add = (k, o) => { if (!out.has(k)) out.set(k, []); out.get(k).push(o); };
  for (const [key, val] of Object.entries(prices ?? {})) {
    const price = Number(val?.v);
    if (!(price > 1)) continue; // -1 = suspended
    const p = parseKey(key);
    if (!p) continue;
    const ref = { game: String(gameId), key, odds: price };
    if (sport === 'soccer') {
      if (p.market === 1 && [1, 2, 3].includes(p.sel)) add('h2h', { name: p.sel === 1 ? home : p.sel === 3 ? away : 'Draw', price, ref });
      else if (p.market === 10 && [9, 10, 11].includes(p.sel)) {
        const code = { 9: 'HD', 11: 'DA', 10: 'HA' }[p.sel];
        add('double_chance', { name: { HD: `${home} or Draw`, DA: `Draw or ${away}`, HA: `${home} or ${away}` }[code], code, price, ref });
      } else if (p.market === 11 && (p.sel === 4 || p.sel === 5)) add('draw_no_bet', { name: p.sel === 4 ? home : away, code: p.sel === 4 ? 'H' : 'A', price, ref });
      else if (p.market === 17 && (p.sel === 12 || p.sel === 13) && p.line != null && Math.abs(p.line % 1) === 0.5) {
        add('totals', { name: p.sel === 12 ? 'Over' : 'Under', point: p.line, price, ref });
      } else if (p.market === 27 && (p.sel === 74 || p.sel === 76)) {
        const label = p.sel === 74 ? 'YES' : 'NO';
        add('soccer_props', { name: label, description: 'Both Teams To Score', betikaMarket: 'Both Teams To Score', betikaLabel: label,
          kind: 'btts', rule: { btts: label === 'YES' }, price, ref });
      }
      continue;
    }
    if (p.market === 2300 && (p.sel === 4 || p.sel === 5)) add('h2h', { name: p.sel === 4 ? home : away, price, ref });
    else if (p.market === 2002 && (p.sel === 12 || p.sel === 13) && p.line != null) add('totals', { name: p.sel === 12 ? 'Over' : 'Under', point: p.line, price, ref });
    // handicap: the line is the home team's; half-point lines only (no push)
    else if (p.market === 2000 && (p.sel === 1714 || p.sel === 1715) && p.line != null && Math.abs(p.line % 1) === 0.5) {
      add('spreads', { name: p.sel === 1714 ? home : away, point: p.sel === 1714 ? p.line : -p.line, price, ref });
    } else if ((p.market === 2004 || p.market === 2005) && (p.sel === 12 || p.sel === 13) && p.line != null) {
      add('team_totals', { name: p.sel === 12 ? 'Over' : 'Under', point: p.line, description: p.market === 2004 ? home : away, price, ref });
    }
  }
  return [...out].map(([k, outcomes]) => ({ key: k, outcomes }));
}

/** One price map from the single-game reply (its prices are grouped by "<sport>_<market>"). */
export function flatPrices(eventReply) {
  return Object.assign({}, ...Object.values(eventReply?.O ?? {}));
}

const teams = (n) => { const [home, away] = String(n ?? '').split('|v|'); return { home: home?.trim(), away: away?.trim() }; };

/** Betgr8 through a Chrome page on its own site (no login needed to read odds). */
export class Betgr8Site {
  constructor({ sessionDir = '.betgr8-session', chromePath = '', headless = true, log = console, timeoutMs = 60000 } = {}) {
    Object.assign(this, { sessionDir, chromePath, headless, log, timeoutMs });
    this.browser = null; this.page = null;
  }

  async start() {
    if (this.page && this.browser?.connected) return this.page;
    this.browser = await puppeteer.launch({ headless: this.headless, userDataDir: this.sessionDir, executablePath: this.chromePath || undefined,
      defaultViewport: { width: 1366, height: 1000 }, args: ['--no-sandbox'] });
    const [page] = await this.browser.pages();
    this.page = page ?? (await this.browser.newPage());
    this.page.on('dialog', (d) => d.accept().catch(() => {}));
    await this.page.goto(BETGR8_HOME, { waitUntil: 'domcontentloaded', timeout: this.timeoutMs }).catch((e) => this.log.warn?.(`betgr8: ${e.message}`));
    return this.page;
  }

  async get(url) {
    const page = await this.start();
    return page.evaluate(async (url) => {
      try {
        const res = await fetch(url, { credentials: 'include', headers: { accept: 'application/json' } });
        const text = await res.text();
        try { return { status: res.status, json: JSON.parse(text) }; } catch { return { status: res.status, json: null, text: text.slice(0, 200) }; }
      } catch (e) { return { status: 0, json: null, text: String(e.message ?? e) }; }
    }, url);
  }

  /** POST from Betgr8's page with its login cookie, the way its own bet slip sends it. */
  async post(url, body) {
    const page = await this.start();
    return page.evaluate(async (url, body) => {
      try {
        const res = await fetch(url, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
        const text = await res.text();
        try { return { status: res.status, json: JSON.parse(text) }; } catch { return { status: res.status, json: null, text: text.slice(0, 200) }; }
      } catch (e) { return { status: 0, json: null, text: String(e.message ?? e) }; }
    }, url, body);
  }

  /**
   * Your Betgr8 balance (wallet userBalance.amount). Only that number is read; nothing else is kept or logged.
   * Returns { amount } or { amount: null, reason }. Also keeps the login in use.
   */
  async balance() {
    const s = await this.get(SESSION_URL);
    if (s.status === 401 || s.status === 403) return { amount: null, reason: 'not logged in' };
    const r = await this.get(BALANCE_URL);
    if (r.status === 401 || r.status === 403) return { amount: null, reason: 'not logged in' };
    const a = Number(r.json?.userBalance?.amount);
    return r.status === 200 && Number.isFinite(a) ? { amount: a } : { amount: null, reason: `wallet HTTP ${r.status}` };
  }

  /** Upcoming games of a sport with their prices: [{ sport, gameId, home, away, start, competition, prices }]. */
  async games(sport) {
    const sid = SPORT[sport];
    if (!sid) return [];
    const r = await this.get(`${API}/highlights/v2/en/${sid}/3/0?pageSize=500&${Q}`);
    if (r.status !== 200 || !Array.isArray(r.json?.E)) throw new Error(`games list HTTP ${r.status}${r.text ? `: ${r.text}` : ''}`);
    return r.json.E.filter((e) => !e.l).map((e) => ({ sport, gameId: String(e.id), ...teams(e.n), start: new Date(e.std),
      competition: String(e.t ?? ''), prices: r.json.O?.[String(e.id)] ?? {} }))
      .filter((g) => g.home && g.away && !Number.isNaN(+g.start));
  }

  /** One game's current prices (all of its markets), for the price check before a bet. */
  async game(gameId) {
    const r = await this.get(`${API}/event/en/${encodeURIComponent(gameId)}?${Q}`);
    if (r.status !== 200 || !r.json) throw new Error(`game ${gameId} HTTP ${r.status}`);
    return { live: !!r.json.E?.l, start: r.json.E?.std ? new Date(r.json.E.std) : null, prices: flatPrices(r.json) };
  }

  async close() {
    if (this.browser?.connected) await this.browser.close().catch(() => {});
    this.browser = this.page = null;
  }
}

/** Add a "betgr8" bookmaker to the pre-match football and basketball events Betgr8 also has. */
export async function attachBetgr8(events, site, now = new Date(), log = console) {
  const sportOf = (e) => (String(e.sport_key).startsWith('soccer_') ? 'soccer' : String(e.sport_key).startsWith('basketball_') ? 'basketball' : null);
  const groups = [...new Set(events.map(sportOf).filter(Boolean))];
  if (!groups.length) return { games: 0, matched: 0 };
  const rows = [];
  for (const g of groups) {
    try { rows.push(...await site.games(g)); } catch (e) { log.warn?.(`betgr8 ${g}: ${e.message}`); }
  }
  let matched = 0;
  for (const ev of events) {
    const sport = sportOf(ev);
    if (!sport || new Date(ev.commence_time) <= now) continue;
    const hit = findRow(ev, rows.filter((r) => r.sport === sport && Math.abs(r.start - new Date(ev.commence_time)) <= 90 * 60_000));
    if (!hit) continue;
    const [home, away] = hit.swapped ? [ev.away_team, ev.home_team] : [ev.home_team, ev.away_team];
    const markets = toMarkets(hit.row.gameId, hit.row.prices, home, away, sport).map((m) => ({ ...m, last_update: now.toISOString() }));
    // player props: only when the sharp book has some for this game (one extra request for the game's page)
    const sharpProps = (ev.bookmakers ?? []).filter((b) => !OWN.includes(b.key)).flatMap((b) => b.markets ?? []).filter((m) => m.key.startsWith('player_'));
    if (sport === 'basketball' && sharpProps.length && typeof site.game === 'function') {
      const names = new Map(sharpProps.flatMap((m) => m.outcomes).filter((o) => o.playerId).map((o) => [String(o.playerId), o.description]));
      try {
        const g = await gameCached(site, hit.row.gameId, now);
        if (!g.live) markets.push(...propMarkets(hit.row.gameId, g.prices, names).map((m) => ({ ...m, last_update: now.toISOString() })));
      } catch (e) { log.warn?.(`betgr8 props: ${e.message}`); }
    }
    if (!markets.length) continue;
    if (hit.loose && !looksSame(ev, markets)) continue;
    ev.bookmakers = (ev.bookmakers ?? []).filter((b) => b.key !== 'betgr8');
    ev.bookmakers.push({ key: 'betgr8', title: 'Betgr8', last_update: now.toISOString(), markets });
    matched++;
  }
  log.info?.(`betgr8: ${rows.length} games, ${matched} matched to ${events.length} sharp events`);
  return { games: rows.length, matched };
}

const OWN = ['betika', 'sportpesa', 'odibets', 'betgr8'];

/** One game's page, kept 3 minutes (several scans a few minutes apart reuse it). */
async function gameCached(site, id, now, ms = 180_000) {
  site.gameCache ??= new Map();
  const hit = site.gameCache.get(id);
  if (hit && +now - hit.at < ms) return hit.g;
  const g = await site.game(id);
  site.gameCache.set(id, { at: +now, g });
  return g;
}
function looksSame(ev, markets) {
  const ob = markets.find((m) => m.key === 'h2h');
  const sharp = (ev.bookmakers ?? []).find((b) => !OWN.includes(b.key) && b.markets?.some((x) => x.key === 'h2h'))?.markets.find((x) => x.key === 'h2h');
  if (!ob || !sharp) return false;
  return sharp.outcomes.every((o) => { const s = ob.outcomes.find((x) => x.name === o.name); return s && Math.abs(1 / s.price - 1 / o.price) < 0.15; });
}

/**
 * The bet slip body, as Betgr8's own slip sends it - except that a changed price is never accepted
 * (allowOddChanges 0) and the stake is never cut down (stakeReduction 0).
 */
export function betBody(ref, odds, stake) {
  return { betType: 1, selections: [{ selectionId: [ref.game, ref.key].join('$'), oddsValue: odds, isFixed: false, isLive: false }],
    subBets: [{ stake, groupingId: 1 }], allowOddChanges: 0, stakeReduction: 0, bonusId: null, source: 'desktop', shareBet: null, productType: 1 };
}

/** What Betgr8's reply means. Anything unclear is 'unknown' (the bot then stops betting there). */
export function classifyBetgr8(r, stake, odds) {
  const j = r?.json;
  if (!r || r.status === 0) return { status: 'error', message: r?.text ?? 'no reply' };
  if (r.status === 401 || r.status === 403) return { status: 'not_logged_in', message: `HTTP ${r.status}` };
  if (r.status === 200 && j?.bid) {
    const got = Number(j.sel?.[0]?.oddsValue ?? odds);
    const confirmed = Number(j.stkgrs ?? j.stk ?? stake);
    const balance = Number(j.wt?.amount?.amount);
    return { status: 'placed', odds: got, betId: String(j.bid), confirmedStake: confirmed,
      ...(Math.abs(confirmed - stake) > 0.01 ? { stakeMismatch: true } : {}), ...(Math.abs(got - odds) > 0.001 ? { oddsChanged: true } : {}),
      ...(Number.isFinite(balance) ? { balanceAfter: balance } : {}), message: `BetID ${j.bid}` };
  }
  const msg = String(j?.message ?? j?.error?.message ?? j?.errorMessage ?? j?.description ?? j?.code ?? r.text ?? '');
  if (j && msg) return { status: 'rejected', odds, message: msg.slice(0, 200) };
  return { status: 'unknown', odds, message: `HTTP ${r.status} ${String(r.text ?? '').slice(0, 120)}` };
}

/**
 * Bet placer (same interface as Betika's). Re-reads the game's current price for that selection; a dry
 * run stops there; a real bet is sent like Betgr8's own bet slip, never accepting a changed price.
 */
export class Betgr8Client {
  constructor(site, { log = console } = {}) { Object.assign(this, { site, log }); }

  async placeBet({ ref, minOdds, stake, live = false }) {
    let game;
    try { game = await this.site.game(ref.game); } catch (e) { return { status: 'error', message: e.message }; }
    if (game.live) return { status: 'outcome_not_found', message: 'game already started' };
    const odds = Number(game.prices?.[ref.key]?.v);
    if (!(odds > 1)) return { status: 'outcome_not_found' };
    if (!(odds >= minOdds)) return { status: 'price_moved', odds, minOdds };
    if (!live) return { status: 'dry_run', odds };
    const r = await this.site.post(BET_URL, betBody(ref, odds, stake));
    return classifyBetgr8(r, stake, odds);
  }

  async close() { await this.site.close(); }
}

export const betgr8PickFor = (opp) => (opp.ref?.key && opp.ref?.game ? { ref: opp.ref, sport: String(opp.sport).startsWith('soccer_') ? 'soccer' : 'basketball', market: opp.market, label: opp.outcome } : null);
