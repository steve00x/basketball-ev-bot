// Bet commands you type yourself, on the dashboard or on Telegram: "bet on arsenal over 1.5 for 100".
// Two steps: the command is looked up on Betika and shown with the match, pick, price and stake;
// nothing is placed until you confirm it. It goes through the same browser as the scan (one bet at a
// time), on the main account, within the same daily limits and balance check, and it is a real bet
// only when BETIKA_LIVE=true. The scan carries on as normal. These bets are yours, not the bot's
// picks: they are kept in the bet log marked "manual" and left out of the EV and strategy numbers.
import crypto from 'node:crypto';
import { SPORTS } from './sports.js';
import { teamSimilarity } from './teamMatch.js';

const CONFIRM_MS = 2 * 60_000; // a preview's price is only good for a short while
const LIVE_STATUSES = new Set(['placed', 'unknown']);
const kes = (n) => `KES ${Math.round(n).toLocaleString('en-US')}`;

/** Pick phrases, tried in order against the end of the command. */
const PICKS = [
  // "arsenal team over 1.5", "arsenal over 1.5 team goals"
  // (lines need their ".5", so "arsenal u21" is a team name, not "under 21")
  [/^(.+?) team (?:goals )?(over|under|o|u) ?(\d+\.\d+)(?: goals)?$/, (m) => ({ kind: 'team_total', over: m[2][0] === 'o', line: Number(m[3]) })],
  [/^(.+?) (over|under|o|u) ?(\d+\.\d+) team (?:goals|total|points)$/, (m) => ({ kind: 'team_total', over: m[2][0] === 'o', line: Number(m[3]) })],
  // "arsenal over 1.5", "arsenal o2.5 goals", "lakers under 225.5"
  [/^(.+?) (?:match |total |goals )*(over|under|o|u) ?(\d+\.\d+)(?: (?:goals|points|total))?$/, (m) => ({ kind: 'total', over: m[2][0] === 'o', line: Number(m[3]) })],
  [/^(.+?) (?:btts|gg|both teams? to score)(?: (yes|no))?$/, (m) => ({ kind: 'btts', yes: m[2] !== 'no' })],
  [/^(.+?) (?:btts no|ng|no goal goal)$/, () => ({ kind: 'btts', yes: false })],
  [/^(.+?) (?:dnb|draw no bet)$/, () => ({ kind: 'dnb' })],
  [/^(.+?) (?:win or draw|or draw|double chance|dc)$/, () => ({ kind: 'dc' })],
  [/^(.+?) (?:to )?draw$/, () => ({ kind: 'draw' })],
  [/^(.+?) (?:to win|wins?|ml|moneyline|1x2)$/, () => ({ kind: 'win' })],
];

/**
 * "bet on arsenal over 1.5 for 100" -> { team: 'arsenal', opponent: null, pick: { kind: 'total', over: true, line: 1.5 },
 * stake: 100, sport: null }. Null when the text is not a bet command (then it is a question for the assistant).
 */
export function parseBetCommand(text) {
  const t = String(text ?? '').toLowerCase().replace(/[’']/g, "'").replace(/[,!?]+/g, ' ').replace(/\s+/g, ' ').trim();
  const head = /^(?:please )?(?:bet|place(?: a)? bet|stake)(?: on| for)? (.+)$/.exec(t);
  if (!head) return null;
  let rest = head[1];
  // stake at the end: "for 100", "kes 100", "ksh100", "100 bob", "100/-"
  let stake = null;
  const sm = /(?:^| )(?:for|with|stake|kes|ksh|sh)\.? ?(\d{1,7})(?: ?(?:bob|kes|ksh|\/-|shillings?|\/=))?$/.exec(rest)
    ?? /(?:^| )(\d{1,7}) ?(?:bob|kes|ksh|\/-|shillings?|\/=)$/.exec(rest);
  if (sm) { stake = Number(sm[1]); rest = rest.slice(0, sm.index).trim(); }
  // sport words help find the right match ("bet on lakers win nba")
  let sport = null;
  rest = rest.replace(/\b(?:in the |in )?(nba|basketball|football|soccer)\b/g, (w, x) => { sport = /nba|basketball/.test(x) ? 'basketball' : 'soccer'; return ''; })
    .replace(/\s+/g, ' ').trim();
  let team = rest, pick = { kind: 'win' }; // "bet on arsenal" = arsenal to win
  for (const [re, make] of PICKS) {
    const m = re.exec(rest);
    if (m) { team = m[1]; pick = make(m); break; }
  }
  team = team.replace(/^(?:the )/, '').replace(/ (?:to|in|for)$/, '').trim();
  const vs = /^(.+?) (?:vs\.?|v|versus|against|-) (.+)$/.exec(team);
  const out = { team: vs ? vs[1].trim() : team, opponent: vs ? vs[2].trim() : null, pick, stake, sport };
  return out.team.length >= 2 && !/^\d/.test(out.team) ? out : null;
}

/** Betika matches for the command, best first: [{ rec, side: '1'|'2', score }]. */
export function findMatches(cmd, matches, now = new Date()) {
  const out = [];
  for (const rec of matches) {
    if (!rec.live && !(rec.start > now)) continue; // started games only through the live feed
    if (cmd.sport && rec.sport !== cmd.sport) continue;
    const h = teamSimilarity(cmd.team, rec.home), a = teamSimilarity(cmd.team, rec.away);
    const side = h >= a ? '1' : '2';
    let score = Math.max(h, a);
    if (cmd.opponent) score = Math.min(score, teamSimilarity(cmd.opponent, side === '1' ? rec.away : rec.home));
    if (score >= 0.75) out.push({ rec, side, score });
  }
  // the clearest name first, then the game that is on now or soonest
  return out.sort((x, y) => y.score - x.score || (y.rec.live ? 1 : 0) - (x.rec.live ? 1 : 0) || x.rec.start - y.rec.start);
}

const line = (x) => String(x);
const ladderLines = (ladder) => ladder.map((l) => l.point).join(', ');

/** Betika's market title, button label and price for the pick: { market, label, odds, text, gradeMarket } or { error }. */
export function pickOn(rec, pick, side) {
  const spec = SPORTS[rec.sport];
  if (!spec) return { error: `${rec.sport} is not a sport the bot knows` };
  const team = side === '1' ? rec.home : rec.away;
  const i = side === '1' ? 0 : 1;
  switch (pick.kind) {
    case 'win': {
      const odds = rec.winner?.[i];
      return odds ? { market: spec.h2h.title, label: side, odds, text: `${team} to win`, gradeMarket: 'h2h', outcome: team }
        : { error: 'Betika has no match-winner price for this game right now' };
    }
    case 'draw':
      if (!spec.h2h.draw) return { error: `${spec.title} has no draw market` };
      return rec.draw ? { market: spec.h2h.title, label: 'X', odds: rec.draw, text: 'Draw', gradeMarket: 'h2h', outcome: 'Draw' }
        : { error: 'Betika has no draw price for this game right now' };
    case 'dc': {
      const key = side === '1' ? '1X' : 'X2';
      const odds = spec.doubleChance && rec.doubleChance?.[key];
      return odds ? { market: spec.doubleChance.title, label: side === '1' ? '1/X' : 'X/2', odds, text: `${team} or draw (double chance)`, gradeMarket: 'double_chance' }
        : { error: 'Betika has no double chance price for this game right now' };
    }
    case 'dnb': {
      const odds = spec.drawNoBet && rec.drawNoBet?.[i];
      return odds ? { market: spec.drawNoBet.title, label: side, odds, text: `${team} draw no bet`, gradeMarket: 'draw_no_bet' }
        : { error: 'Betika has no draw no bet price for this game right now' };
    }
    case 'total': {
      if (!spec.totals) return { error: `the bot has no totals market for ${spec.title}` };
      const l = (rec.totals ?? []).find((x) => x.point === pick.line);
      const word = pick.over ? 'Over' : 'Under';
      if (!l) return { error: rec.totals?.length ? `Betika has no ${line(pick.line)} line for this game. Lines on offer: ${ladderLines(rec.totals)}` : 'Betika has no over/under prices for this game right now' };
      return { market: spec.totals.title, label: `${word} ${l.point}`, odds: pick.over ? l.over : l.under, text: `${word} ${l.point} (match total)`, gradeMarket: 'totals' };
    }
    case 'team_total': {
      const word = pick.over ? 'Over' : 'Under';
      // soccer: Betika's own team-goals buttons; basketball: the team totals ladder
      const prop = (rec.props ?? []).find((p) => p.kind === 'team_total' && p.rule?.team?.side === side
        && p.rule.team.line === pick.line && p.rule.team.over === pick.over);
      if (prop) return { market: prop.title, label: prop.label, odds: prop.price, text: `${team} ${word.toLowerCase()} ${pick.line} goals`, gradeMarket: 'soccer_props' };
      const ladder = spec.teamTotals && rec.teamTotals?.[side === '1' ? 'home' : 'away'];
      const l = ladder?.find((x) => x.point === pick.line);
      if (l) return { market: `${team} ${spec.teamTotals.titleSuffix}`, label: `${word} ${l.point}`, odds: pick.over ? l.over : l.under, text: `${team} ${word.toLowerCase()} ${l.point}`, gradeMarket: 'team_totals' };
      return { error: `Betika has no ${team} ${word.toLowerCase()} ${line(pick.line)} price for this game right now` };
    }
    case 'btts': {
      const prop = (rec.props ?? []).find((p) => p.kind === 'btts' && p.rule?.btts === pick.yes);
      return prop ? { market: prop.title, label: prop.label, odds: prop.price, text: `Both teams to score: ${pick.yes ? 'Yes' : 'No'}`, gradeMarket: 'soccer_props' }
        : { error: 'Betika has no both-teams-to-score price for this game right now' };
    }
    default: return { error: 'I did not understand the pick' };
  }
}

const HELP = ['Write it like: "bet on arsenal over 1.5 for 100".',
  'Picks: win, draw, win or draw, draw no bet, over/under 2.5, team over 1.5, btts / btts no.',
  'Add "vs chelsea" if the team name could be another club. Without a stake, your usual stake is used.'];

export class ManualBets {
  /**
   * s: main account settings; store: its bet log; client: its Betika browser (null = bot not scanning);
   * feed: BetikaAPI for looking matches up.
   */
  constructor({ s, store, client, feed, notify = async () => {}, log = console, clock = () => new Date(), sports = ['soccer', 'basketball'] }) {
    Object.assign(this, { s, store, client, feed, notify, log, clock, sports });
    this.pending = new Map(); // token -> preview
    this.busy = false;
  }

  /** Same limits as the scan's bets (they share the daily budget). Reason string, or null if it may go ahead. */
  check(stake) {
    const s = this.s;
    if (!(stake >= (s.betikaMinStake ?? 1))) return `The stake must be at least ${kes(s.betikaMinStake ?? 1)}.`;
    const bal = this.store.data.balance;
    if (s.betikaLive && bal?.amount != null && this.clock() - new Date(bal.at) < 20 * 60_000 && bal.amount < stake) {
      return `Your balance is ${kes(bal.amount)}, less than the stake.`;
    }
    const today = this.store.liveBetsToday(LIVE_STATUSES);
    if (today.length >= s.betikaMaxBetsPerDay) return `Today's limit of ${s.betikaMaxBetsPerDay} bets is reached (BETIKA_MAX_BETS_PER_DAY).`;
    const staked = today.reduce((a, b) => a + (b.stake ?? 0), 0);
    if (staked + stake > s.betikaDailyStakeLimit) {
      return `That would take today's stakes to ${kes(staked + stake)}, over the ${kes(s.betikaDailyStakeLimit)} limit (BETIKA_DAILY_STAKE_LIMIT).`;
    }
    return null;
  }

  async lookup(cmd) {
    const sports = cmd.sport ? [cmd.sport] : this.sports.filter((x) => SPORTS[x]);
    const lists = await Promise.all(sports.flatMap((sp) => [
      this.feed.matches(sp).catch((e) => { this.log.warn?.(`bet command: ${sp} odds unavailable: ${e.message}`); return []; }),
      this.feed.liveMatches ? this.feed.liveMatches(sp).catch(() => []) : [],
    ]));
    return lists.flat();
  }

  /** Look a command up. Null if the text isn't a bet command; else { title, lines, confirm?, suggest }. */
  async preview(text) {
    const cmd = parseBetCommand(text);
    if (!cmd) return null;
    if (!this.client) return { title: 'Bets can\'t be placed right now', lines: ['Bet commands work while the bot is scanning with Betika on (BETIKA_ENABLED=true), not in dashboard-only mode.'], suggest: [] };
    const stake = cmd.stake ?? (this.s.betikaFixedStake > 0 ? Math.floor(this.s.betikaFixedStake) : this.s.betikaMinStake);
    const why = this.check(stake);
    if (why) return { title: 'Bet not placed', lines: [why], suggest: [] };
    let matches;
    try { matches = await this.lookup(cmd); } catch (e) { return { title: 'Betika not reachable', lines: [e.message], suggest: [] }; }
    const found = findMatches(cmd, matches, this.clock());
    const who = cmd.opponent ? `${cmd.team} vs ${cmd.opponent}` : cmd.team;
    if (!found.length) return { title: `No game found for "${who}"`, lines: ['Betika has no upcoming or live game for that name. Check the spelling, or add the other team: "bet on arsenal vs chelsea over 1.5".', ...HELP.slice(1)], suggest: [] };
    const best = found[0];
    const others = found.slice(1).filter((f) => f.rec.parentMatchId !== best.rec.parentMatchId && f.score >= 0.9).slice(0, 3);
    const p = pickOn(best.rec, cmd.pick, best.side);
    const game = `${best.rec.home} vs ${best.rec.away}`;
    const when = best.rec.live ? `LIVE now${best.rec.score ? `, ${best.rec.score}` : ''}${best.rec.clock ? ` (${best.rec.clock}')` : ''}`
      : new Date(best.rec.start).toLocaleString('en-GB', { timeZone: 'Africa/Nairobi', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' (Kenya time)';
    if (p.error) return { title: 'Can\'t place that', lines: [`${game}, ${when}`, `${p.error}.`], suggest: [] };
    const token = crypto.randomBytes(16).toString('hex');
    const live = !!this.s.betikaLive;
    const tax = this.s.winningsTax?.betika ?? 0;
    const payout = stake + (stake * p.odds - stake) * (1 - tax);
    this.cleanup();
    this.pending.set(token, { at: +this.clock(), cmd, stake, live, rec: best.rec, pick: p, text });
    return {
      title: live ? 'Place this bet?' : 'Dry run - place this bet?',
      lines: [
        `${game} - ${when}${best.rec.competition ? `, ${best.rec.competition}` : ''}`,
        `${p.text} @ ${p.odds}`,
        `Stake ${kes(stake)}, returns about ${kes(payout)} if it wins${tax ? ' (after tax)' : ''}.`,
        live ? 'This is a REAL bet on your Betika account.' : 'BETIKA_LIVE is off, so the slip is filled and checked but not placed.',
        ...(others.length ? [`Not this game? Also found: ${others.map((o) => `${o.rec.home} vs ${o.rec.away}`).join('; ')}. Add "vs <team>" to pick one.`] : []),
        'Confirm within 2 minutes. If the price drops before it is placed, it is not placed.',
      ],
      confirm: token, stake, odds: p.odds, real: live, suggest: [],
    };
  }

  cleanup() {
    const now = +this.clock();
    for (const [k, v] of this.pending) if (now - v.at > CONFIRM_MS) this.pending.delete(k);
  }

  /** Place a previewed bet (each preview once). Returns { title, lines, status }. */
  async confirm(token) {
    this.cleanup();
    const p = this.pending.get(String(token ?? ''));
    if (!p) return { title: 'Nothing to place', lines: ['That bet has expired or was already sent. Type the command again.'], status: 'expired' };
    this.pending.delete(String(token));
    if (this.busy) return { title: 'Busy', lines: ['Another bet command is being placed. Try again in a moment.'], status: 'busy' };
    const why = this.check(p.stake);
    if (why) return { title: 'Bet not placed', lines: [why], status: 'limit' };
    this.busy = true;
    const { rec, pick } = p;
    const bet = {
      parentMatchId: rec.parentMatchId, ...(rec.live ? { liveMatchId: rec.liveMatchId } : {}),
      market: pick.market, label: pick.label, minOdds: pick.odds, minEffectiveOdds: 0, stake: p.stake, live: p.live,
    };
    let result;
    const t0 = Date.now();
    try {
      result = await this.client.placeBet(bet);
    } catch (e) {
      result = { status: 'error', message: e.message.split('\n')[0] };
      await this.client.close?.().catch(() => {});
    } finally {
      this.busy = false;
    }
    const nowIso = this.clock().toISOString();
    const usable = /usable balance\s*(?:KES|Ksh)?\s*([\d,]+(?:\.\d+)?)/i.exec(result.message ?? '');
    if (usable) this.store.data.balance = { amount: Number(usable[1].replace(/,/g, '')), at: nowIso };
    else if (result.balanceAfter != null) this.store.data.balance = { amount: result.balanceAfter, at: nowIso };
    const game = `${rec.home} vs ${rec.away}`;
    this.store.recordBet({
      key: `manual:${rec.parentMatchId}:${pick.market}:${pick.label}:${t0}`, at: nowIso, matchup: game,
      selection: pick.text, stake: p.stake, minOdds: pick.odds, expectedOdds: pick.odds, live: p.live, manual: true,
      command: String(p.text).slice(0, 200), ...(rec.live ? { inPlay: true } : {}), placeMs: Date.now() - t0, ...result,
      // no Odds API event: Betika's own record (My Bets) settles it
      grade: { sport: `${rec.sport}_manual`, eventId: null, commenceTime: rec.start ? new Date(rec.start).toISOString() : null,
        homeTeam: rec.home, awayTeam: rec.away, market: pick.gradeMarket, outcome: pick.outcome ?? null,
        winningsTax: this.s.winningsTax?.betika ?? 0 },
    });
    const ticket = result.betId ? ` ticket ${result.betId}` : '';
    const msg = `Betika ${String(result.status).toUpperCase()}${ticket} (your command): ${pick.text} (${game}) stake KES ${p.stake} @ ${result.odds ?? pick.odds}`
      + `${result.message && result.status !== 'placed' ? ` - ${result.message}` : ''}`;
    this.log.info?.(msg);
    if (['placed', 'unknown', 'rejected', 'error', 'not_logged_in', 'insufficient_balance'].includes(result.status)) await this.notify(msg).catch(() => {});
    return { title: TITLES[result.status] ?? `Not placed (${result.status})`, lines: [`${pick.text} - ${game}`, ...explain(result, p)], status: result.status };
  }
}

const TITLES = { placed: 'Bet placed', dry_run: 'Dry run done - not placed', unknown: 'Not sure it was placed', price_moved: 'Price moved - not placed' };

function explain(r, p) {
  switch (r.status) {
    case 'placed': return [`Stake ${kes(p.stake)} @ ${r.odds ?? p.pick.odds}${r.betId ? `, ticket ${r.betId}` : ''}.`, ...(r.balanceAfter != null ? [`Balance now ${kes(r.balanceAfter)}.`] : [])];
    case 'dry_run': return [`Everything checked at ${r.odds}; BETIKA_LIVE is off so it was not sent.`];
    case 'unknown': return ['Betika did not confirm it. Check My Bets on Betika before trying again.'];
    case 'price_moved': return [`Betika now offers ${r.odds ?? '?'} (you were shown ${p.pick.odds}). Type the command again for the new price.`];
    case 'insufficient_balance': return [`Betika says the balance${r.balance != null ? ` (${kes(r.balance)})` : ''} is too low.`];
    case 'not_logged_in': return ['The bot is not logged in to Betika. Run: node bin/ev-bot.js login (with the bot stopped).'];
    default: return [r.message ? String(r.message) : `Betika said: ${r.status}.`];
  }
}
