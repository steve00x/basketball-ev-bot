// Sportradar NBA API (your own key, SPORTRADAR_KEY): an independent live score used only as a
// second opinion before the bot hedges an NBA bet - so a frozen or stale Betika feed can't trigger a hedge.
// Credits are scarce (a trial key has about 1,000 calls a month), so calls are only made for NBA games
// the bot is about to hedge or alert on, results are cached, and a monthly cap is kept in the bet log.
import { teamSimilarity } from './teamMatch.js';

const SCHEDULE_TTL = 3 * 3600_000; // a day's game list barely changes
const BOX_TTL = 60_000; // a live score is good for a minute
const GAP_MS = 1100; // trial keys allow 1 call per second

/** Betika's NBA games only (not WNBA, G League, Summer League...): the NBA API knows nothing else. */
export const isNba = (rec) => rec?.sport === 'basketball' && /(^|[^A-Z])NBA([^A-Z]|$)/i.test(rec.competition ?? '') && !/WNBA|G.?LEAGUE|SUMMER|NBL/i.test(rec.competition ?? '');

/** "04:12" left in quarter 3 (12-min quarters) -> minutes played in the game, overtime counted at 5 min. */
export function playedOf(quarter, clock) {
  const m = /^(\d+):(\d+)/.exec(String(clock ?? ''));
  if (!quarter || !m) return null;
  const left = Number(m[1]) + Number(m[2]) / 60;
  return quarter <= 4 ? (quarter - 1) * 12 + (12 - left) : 48 + (quarter - 5) * 5 + (5 - left);
}

export class Sportradar {
  constructor({ key, access = 'trial', monthly = 900, store, fetchImpl = globalThis.fetch, clock = () => new Date(), log = console }) {
    Object.assign(this, { key, access, monthly, store, fetchImpl, clock, log });
    this.cache = new Map();
    this.last = 0;
    this.queue = Promise.resolve();
  }

  get enabled() { return !!this.key; }

  /** Calls used this calendar month (UTC) and the cap. */
  usage() {
    const month = this.clock().toISOString().slice(0, 7);
    const u = this.store.data.sportradar;
    return { month, used: u?.month === month ? u.used : 0, limit: this.monthly };
  }

  count() {
    const u = this.usage();
    this.store.data.sportradar = { month: u.month, used: u.used + 1 };
    this.store.save?.();
  }

  /** GET a path of the NBA API, cached for `ttl`. Null when the cap is reached or the call fails. */
  async get(path, ttl) {
    const hit = this.cache.get(path);
    if (hit && +this.clock() - hit.at < ttl) return hit.body;
    const u = this.usage();
    if (u.used >= u.limit) {
      if (!this.warned) this.log.info?.(`sportradar: monthly cap reached (${u.used}/${u.limit}) - hedges go ahead on Betika's score alone`);
      this.warned = true;
      return null;
    }
    this.warned = false;
    const run = this.queue.then(async () => {
      const wait = this.last + GAP_MS - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.last = Date.now();
      this.count();
      // the key goes in a header, never in the URL (URLs end up in logs)
      const res = await this.fetchImpl(`https://api.sportradar.com/nba/${this.access}/v8/en/${path}`, { headers: { accept: 'application/json', 'x-api-key': this.key }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    });
    this.queue = run.catch(() => {});
    try {
      const body = await run;
      this.cache.set(path, { at: +this.clock(), body });
      return body;
    } catch (e) {
      this.log.info?.(`sportradar: ${path.split('/')[0]} failed (${e.message})`);
      return null;
    }
  }

  /** Sportradar's game id for a Betika NBA game (by date and team names), or null. */
  async findGame(rec) {
    if (!this.enabled || !isNba(rec)) return null;
    this.ids ??= new Map();
    if (this.ids.has(rec.parentMatchId)) return this.ids.get(rec.parentMatchId);
    // the schedule is by US Eastern date: a 03:00 Nairobi tip-off is the evening before in New York
    const start = rec.start ? new Date(rec.start) : this.clock();
    const days = [...new Set([-5, 0].map((h) => new Date(+start + h * 3600_000).toISOString().slice(0, 10)))];
    const name = (t) => [t?.market, t?.name].filter(Boolean).join(' ');
    for (const d of days) {
      const body = await this.get(`games/${d.replace(/-/g, '/')}/schedule.json`, SCHEDULE_TTL);
      const g = body?.games?.find((x) => teamSimilarity(rec.home, name(x.home)) >= 0.75 && teamSimilarity(rec.away, name(x.away)) >= 0.75)
        ?? body?.games?.find((x) => teamSimilarity(rec.home, x.home?.name) >= 0.75 && teamSimilarity(rec.away, x.away?.name) >= 0.75);
      if (g) { this.ids.set(rec.parentMatchId, g.id); return g.id; }
    }
    return null;
  }

  /**
   * The game now: { status, quarter, clock, home, away, played, over } (Betika's home/away order),
   * or null when it can't be told (not NBA, not found, cap reached, Sportradar down).
   */
  async liveState(rec) {
    const id = await this.findGame(rec);
    if (!id) return null;
    const b = await this.get(`games/${id}/boxscore.json`, BOX_TTL);
    if (!b?.home || !b?.away) return null;
    const quarter = Number(b.quarter) || 0;
    return {
      status: b.status, quarter, clock: b.clock ?? null,
      home: Number(b.home.points ?? 0), away: Number(b.away.points ?? 0),
      played: playedOf(quarter, b.clock),
      over: ['closed', 'complete'].includes(b.status),
    };
  }

  /**
   * Second opinion before an NBA hedge: { ok, note } - not ok when Sportradar says the game is over,
   * or Betika's score is 6+ points behind (its prices are likely stale too; tried again next round).
   * ok with no note when Sportradar can't tell: the hedge then goes ahead as before.
   */
  async confirm(rec) {
    const st = await this.liveState(rec).catch(() => null);
    if (!st) return { ok: true, note: null };
    const note = `Sportradar: ${st.home}-${st.away}${st.over ? ', final' : st.quarter ? `, ${st.quarter > 4 ? `OT${st.quarter - 4}` : `Q${st.quarter}`} ${st.clock ?? ''} left` : ''}`.trim();
    if (st.over) return { ok: false, note, why: 'Sportradar says the game is over' };
    const sc = /^(\d+):(\d+)$/.exec(String(rec.score ?? ''));
    if (sc) {
      const behind = (st.home + st.away) - (Number(sc[1]) + Number(sc[2]));
      if (behind >= 6) return { ok: false, note, why: `Betika's score (${sc[1]}-${sc[2]}) is behind Sportradar's - its prices may be stale` };
    }
    return { ok: true, note, state: st };
  }
}
