// What Jarvis knows about games: Betika's upcoming listings and live scores - the same feed the bot already reads
// for its "bet on ..." commands - so the AI (which has no internet) can answer "who's playing tonight?", "what's the
// Arsenal score?" or "when do the Lakers play?". Cached (upcoming 5 min, live 30 s), so asking adds little load.

const UPCOMING_MS = 5 * 60_000, LIVE_MS = 30_000;
// competitions people ask about most come first in general lists
const TOP = /\b(nba|euroleague|premier league|laliga|la liga|serie a|bundesliga|champions league|europa league|ligue 1|fkf|kenya|ncaa|wnba|afcon|world cup|fa cup|carabao|copa)\b/i;
const FILLER = new Set(['jarvis', 'tonight', 'today', 'tomorrow', 'playing', 'plays', 'play', 'score', 'scores', 'match', 'matches',
  'game', 'games', 'against', 'what', 'whats', "what's", 'when', 'where', 'which', 'there', 'about', 'tell', 'with', 'will', 'does',
  'doing', 'live', 'right', 'now', 'currently', 'fixtures', 'fixture', 'odds', 'win', 'wins', 'winning', 'leading', 'lead', 'next',
  'this', 'that', 'they', 'them', 'their', 'have', 'from', 'later', 'kick', 'kickoff', 'start', 'starts', 'time', 'team', 'teams',
  'league', 'football', 'soccer', 'basketball', 'tennis', 'should', 'would', 'could', 'think', 'know', 'many', 'much', 'show']);

const words = (t) => String(t ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);

/** Is this question about games (fixtures, scores)? Then the AI gets the games list, not just the bot's figures. */
export function aboutGames(q) {
  const t = String(q ?? '');
  if (/\bwho('ll| will| is going to|'s going to) win\b/i.test(t)) return true;
  if (/\b(today|tonight|tomorrow|this weekend)\b/i.test(t) && /\b(games?|matches|football|soccer|basketball|nba|euroleague|league|fixtures?|playing)\b/i.test(t)) return true;
  return /\b(playing|plays|play tonight|score|scores|fixtures?|kick ?off|tip ?off|who (is|'s) on|vs|versus|against|leading|live games?|games? (tonight|today|tomorrow|now|on)|matches (tonight|today|tomorrow|now|on)|when do|when does|when is)\b/i.test(String(q ?? ''));
}

const nairobi = (d) => new Date(d).toLocaleString('en-GB', { timeZone: 'Africa/Nairobi', weekday: 'short', hour: '2-digit', minute: '2-digit' });
const price = (x) => (x ? Number(x).toFixed(2) : '-');

/** One game as a line for the AI. */
export function gameLine(r) {
  // the country too: Betika calls many leagues just "Premier League" (England, Egypt, Kenya...)
  const cat = r.category && !String(r.competition ?? '').toLowerCase().includes(String(r.category).toLowerCase()) ? `${r.category} ` : '';
  const comp = r.competition ? `${cat}${r.competition}: ` : '';
  if (r.live) {
    const sc = /^(\d+):(\d+)$/.exec(String(r.score ?? ''));
    const clock = [r.period, r.clock].filter(Boolean).join(' ');
    return `LIVE ${comp}${r.home} ${sc ? `${sc[1]}-${sc[2]}` : 'v'} ${r.away}${clock ? ` (${clock})` : ''}`;
  }
  const odds = r.winner ? ` - Betika ${price(r.winner[0])}${r.draw ? `/${price(r.draw)}` : ''}/${price(r.winner[1])}` : '';
  return `${nairobi(r.start)} ${comp}${r.home} v ${r.away}${odds}`;
}

export class SportsDesk {
  constructor({ feed, sports = ['soccer', 'basketball'], clock = () => new Date(), log = console }) {
    Object.assign(this, { feed, sports, clock, log });
    this.cache = new Map(); // `${kind}|${sport}` -> { at, recs, loading }
  }

  async list(kind, sport) {
    const k = `${kind}|${sport}`, hit = this.cache.get(k), now = +this.clock();
    if (hit?.recs && now - hit.at < (kind === 'live' ? LIVE_MS : UPCOMING_MS)) return hit.recs;
    if (hit?.loading) return hit.loading;
    const get = kind === 'live' ? this.feed.liveMatches?.(sport) : this.feed.matches?.(sport);
    // computer-simulated "games" (Simulated Reality League, e-sports) aren't real fixtures
    const real = (r) => !/simulated reality|\bsrl\b|virtual|\be-?(soccer|football|basketball)\b|cyber/i.test(`${r.competition} ${r.category} ${r.home} ${r.away}`);
    const loading = Promise.resolve(get ?? []).then((recs) => recs.filter(real).map((r) => ({ ...r, sport, live: kind === 'live' || r.live })))
      .catch((e) => { this.log.warn?.(`sports desk: ${sport} ${kind}: ${e.message}`); return hit?.recs ?? []; })
      .then((recs) => { this.cache.set(k, { at: +this.clock(), recs }); return recs; });
    this.cache.set(k, { ...(hit ?? {}), loading });
    return loading;
  }

  /** Keep the listings fresh in the background (every 4 minutes), so a question doesn't wait for Betika. */
  warm(everyMs = 4 * 60_000) {
    const go = () => this.all().catch(() => {});
    go();
    const t = setInterval(go, everyMs); t.unref?.();
    return t;
  }

  /** Every game on Betika for the sports the bot covers: live first, then upcoming within 48 hours. */
  async all() {
    const now = +this.clock();
    const [live, upcoming] = await Promise.all(['live', 'upcoming'].map(async (kind) =>
      (await Promise.all(this.sports.map((sp) => this.list(kind, sp)))).flat()));
    const liveIds = new Set(live.map((r) => r.parentMatchId));
    const soon = upcoming.filter((r) => !liveIds.has(r.parentMatchId) && +new Date(r.start) > now - 3 * 3_600_000 && +new Date(r.start) - now < 48 * 3_600_000)
      .sort((a, b) => new Date(a.start) - new Date(b.start));
    return { live, upcoming: soon };
  }

  /**
   * Lines for the AI about the question: the games of any team it names (live score or start time and Betika's
   * prices), else - for a general question about games - the top live games and the next few starting.
   */
  async brief(question) {
    let g;
    try { g = await this.all(); } catch { return []; }
    const asked = words(question).filter((w) => w.length >= 4 && !FILLER.has(w));
    const named = (r) => {
      const team = words(`${r.home} ${r.away}`);
      return asked.some((w) => team.some((t) => t === w || (w.length >= 5 && t.startsWith(w))));
    };
    const games = [...g.live, ...g.upcoming];
    // a team named, else a competition ("premier league", "nba", "euroleague")
    let hits = asked.length ? games.filter(named).slice(0, 8) : [];
    if (!hits.length) {
      // the question's words that could name a competition: a game matches when 2 of them (or the only one) are in it
      const comp = words(question).filter((w) => w.length >= 3 && !['the', 'any', 'and', 'are', 'who', 'for', 'there', 'today', 'tonight',
        'tomorrow', 'games', 'game', 'matches', 'what', 'playing', 'football', 'soccer', 'basketball', 'jarvis', 'this', 'weekend'].includes(w));
      const inComp = (r) => { const c = words(`${r.competition} ${r.category ?? ''}`); return comp.length > 0 && comp.filter((w) => c.includes(w)).length >= Math.min(2, comp.length); };
      hits = games.filter((r) => inComp(r) && TOP.test(`${r.competition} ${r.category ?? ''}`)).slice(0, 10);
      if (!hits.length) hits = games.filter(inComp).slice(0, 10);
    }
    const head = `Betika right now: ${g.live.length} live games and ${g.upcoming.length} starting in the next 48 hours (${this.sports.join(', ')}). Times are Nairobi time.`;
    if (hits.length) return [head, ...hits.map(gameLine)];
    if (!aboutGames(question)) return [];
    const rank = (r) => (TOP.test(`${r.competition} ${r.category}`) ? 0 : 1);
    const top = (list, n) => [...list].sort((a, b) => rank(a) - rank(b)).slice(0, n);
    const next12 = g.upcoming.filter((r) => +new Date(r.start) - +this.clock() < 12 * 3_600_000);
    return [head, ...top(g.live, 8).map(gameLine), ...top(next12, 10).sort((a, b) => new Date(a.start) - new Date(b.start)).map(gameLine),
      ...(asked.length ? [`No game found for "${asked.join(' ')}" on Betika in the next 48 hours.`] : [])];
  }
}
