// Bet commands you type yourself, on the dashboard or on Telegram: "bet on arsenal over 1.5 for 100".
// Two steps: the command is looked up on Betika and shown with the match, pick, price and stake;
// nothing is placed until you confirm it. It goes through the same browser as the scan (one bet at a
// time), on the main account, within the same daily limits and balance check, and it is a real bet
// only when BETIKA_LIVE=true. The scan carries on as normal. These bets are yours, not the bot's
// picks: they are kept in the bet log marked "manual" and left out of the EV and strategy numbers.
//
// Any market on the game's Betika page can be bet: the game's full market list is loaded
// (BetikaAPI.matchMarkets) and the pick is found in it. Common picks have their own wording below;
// anything else is matched word by word against Betika's market names and buttons, and the preview
// shows Betika's own market and button so you can check it before you confirm.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SPORTS } from './sports.js';
import { teamSimilarity } from './teamMatch.js';
import { gameOf, hedgeRows, liveBoard, loseChance, openBets, pickOfBet, planGroup, planHedge, processing, runningBets, sportOf } from './hedge.js';
import { botState } from './dashboard.js';
import { isNba } from './sportradar.js';
import { recordEvent } from './notifier.js';

const CONFIRM_MS = 2 * 60_000; // a preview's price is only good for a short while
const ALERT_AGAIN_MS = 5 * 60_000; // a hedge alert left unanswered is offered again after this, if still worth it
// Betika's page can show a price a hair under its odds list (4.09 vs 4.10): accept up to 1% below the price you were shown
const PRICE_SLACK = 0.01;
const floorOf = (odds) => Math.floor(odds * (1 - PRICE_SLACK) * 100) / 100;
const LIVE_STATUSES = new Set(['placed', 'unknown']);
const kes = (n) => `KES ${Math.round(n).toLocaleString('en-US')}`;
const U = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toUpperCase();
const titleCase = (s) => String(s).toLowerCase().replace(/(^|[\s(/-])([a-z])/g, (m, a, b) => a + b.toUpperCase());

/** Betika's market-name prefix for each part of a game. */
const PERIODS = {
  h1: ['1ST HALF - ', '1st half'], h2: ['2ND HALF - ', '2nd half'],
  q1: ['1ST QUARTER - ', '1st quarter'], q2: ['2ND QUARTER - ', '2nd quarter'], q3: ['3RD QUARTER - ', '3rd quarter'], q4: ['4TH QUARTER - ', '4th quarter'],
};
const ORD = { '1st': 1, first: 1, '2nd': 2, second: 2, '3rd': 3, third: 3, '4th': 4, fourth: 4 };

const ou = (m) => ({ over: m[0] === 'o', line: Number(m.replace(/^\D+ ?/, '')) });
const OU = '((?:over|under|o|u) ?\\d+\\.\\d+)'; // lines need their ".5": "arsenal u21" is a team, not "under 21"
const R = (s) => new RegExp(`^(.+?) ${s}$`);
const yn = (x) => x !== 'no';
const RES = '(win|to win|wins|draw|to draw|win or draw|or draw|dc|double chance)';
const resOf = (w) => (/draw$/.test(w) && !/or draw/.test(w) ? 'draw' : /or draw|dc|double/.test(w) ? 'dc' : 'win');

/** Pick phrases, tried in order against the end of the command; group 1 is always the team. */
const PICKS = [
  [R('htft ([12x])/([12x])'), (m) => ({ kind: 'htft', code: `${m[2]}/${m[3]}`.toUpperCase() })],
  [R(`${RES} (?:and|&|\\+) ${OU}(?: goals)?`), (m) => ({ kind: 'res_total', res: resOf(m[2]), ...ou(m[3]) })],
  [R(`${RES} (?:and|&|\\+) (?:(btts|gg|both teams to score)(?: (yes|no))?|(ng))`), (m) => ({ kind: 'res_btts', res: resOf(m[2]), yes: !m[5] && yn(m[4]) })],
  [R('(?:correct score|cs|score) (\\d+)[-:](\\d+)'), (m) => ({ kind: 'cs', mine: Number(m[2]), theirs: Number(m[3]) })],
  [R(`team (?:goals )?${OU}(?: goals)?`), (m) => ({ kind: 'team_total', ...ou(m[2]) })],
  [R(`${OU} team (?:goals|total|points)`), (m) => ({ kind: 'team_total', ...ou(m[2]) })],
  [R(`(?:total )?corners? ${OU}`), (m) => ({ kind: 'corners', ...ou(m[2]) })],
  [R(`(?:total )?(?:yellow )?(?:cards?|bookings?) ${OU}`), (m) => ({ kind: 'bookings', ...ou(m[2]) })],
  [R(`(?:match |total |goals )*${OU}(?: (?:goals|points|total))?`), (m) => ({ kind: 'total', ...ou(m[2]) })],
  [R('(team )?multi ?goals? (\\d+-\\d+|\\d+\\+)'), (m) => ({ kind: 'multigoals', team: !!m[2], range: m[3] })],
  [R('(team )?exact(?:ly)? (?:goals )?(\\d+\\+?)(?: goals)?'), (m) => ({ kind: 'exact', team: !!m[2], n: m[3] })],
  [R('(\\d+)[-:](\\d+)'), (m) => ({ kind: 'cs', mine: Number(m[2]), theirs: Number(m[3]) })],
  [R('(?:handicap |hcp |hc |h )?([+-]\\d+)'), (m) => ({ kind: 'hcp', n: Number(m[2]) })],
  [R('(?:btts|gg|both teams? to score)(?: (yes|no))?'), (m) => ({ kind: 'btts', yes: yn(m[2]) })],
  [R('(?:btts no|ng|no goal goal)'), () => ({ kind: 'btts', yes: false })],
  [R('(?:to )?(?:keep a )?clean sheet(?: (yes|no))?'), (m) => ({ kind: 'team_yes', market: 'CLEAN SHEET', yes: yn(m[2]) })],
  [R('(?:to )?win to nil(?: (yes|no))?'), (m) => ({ kind: 'team_yes', market: 'WIN TO NIL', yes: yn(m[2]) })],
  [R('(?:to )?win both halves(?: (yes|no))?'), (m) => ({ kind: 'team_yes', market: 'TO WIN BOTH HALVES', yes: yn(m[2]) })],
  [R('(?:to )?win either half(?: (yes|no))?'), (m) => ({ kind: 'team_yes', market: 'TO WIN EITHER HALF', yes: yn(m[2]) })],
  [R('(?:to )?score (?:in )?both halves(?: (yes|no))?'), (m) => ({ kind: 'team_yes', market: 'TO SCORE IN BOTH HALVES', yes: yn(m[2]) })],
  [R('(?:to )?(?:score first|first to score|first goal|1st goal)'), () => ({ kind: 'first_goal' })],
  [R('(?:most corners|corner 1x2)'), () => ({ kind: 'corner_win' })],
  [R('(?:dnb|draw no bet)'), () => ({ kind: 'dnb' })],
  [R('(?:win or draw|or draw|double chance|dc)'), () => ({ kind: 'dc' })],
  [R('(?:to )?draw'), () => ({ kind: 'draw' })],
  [R('(?:to win|wins?|ml|moneyline|1x2)'), () => ({ kind: 'win' })],
];

/**
 * "bet on arsenal over 1.5 for 100" -> { team: 'arsenal', opponent: null, pick: { kind: 'total', over: true, line: 1.5 },
 * stake: 100, sport: null }. With no pick wording the whole rest is the team and the pick is "win" for now
 * (`pick.implicit`): once the games are known, the words after the team name become a free-text pick.
 * Null when the text is not a bet command (then it is a question for the assistant).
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
    .replace(/\b(?:ht ?\/ ?ft|ht-ft|half ?time ?\/? ?full ?time)\b/g, 'htft') // before "ht" is read as the 1st half
    .replace(/\s+/g, ' ').trim();
  // part of the game: "1st half", "second half", "3rd quarter", "1h", "ht", "2h", "q1"
  let period = null;
  rest = rest.replace(/\b(?:in the |in )?(?:(1st|first|2nd|second|3rd|third|4th|fourth) (half|quarter)|(1h|h1|ht|fh|2h|h2|sh|q[1-4]|[1-4]q))\b/g, (w, ord, unit, short) => {
    if (short) period = /q/.test(short) ? `q${short.replace(/\D/g, '')}` : /^(2h|h2|sh)$/.test(short) ? 'h2' : 'h1';
    else period = unit === 'quarter' ? `q${ORD[ord]}` : ORD[ord] <= 2 ? `h${ORD[ord]}` : period;
    return '';
  }).replace(/\s+/g, ' ').trim();
  let team = rest, pick = { kind: 'win', implicit: true }; // "bet on arsenal" = arsenal to win
  for (const [re, make] of PICKS) {
    const m = re.exec(rest);
    if (m) { team = m[1]; pick = make(m); break; }
  }
  if (period) pick = { ...pick, period };
  team = team.replace(/^(?:the )/, '').replace(/ (?:to|in|for)$/, '').trim();
  const vs = /^(.+?) (?:vs\.?|v|versus|against|-) (.+)$/.exec(team);
  const out = { team: vs ? vs[1].trim() : team, opponent: vs ? vs[2].trim() : null, pick, stake, sport, rest };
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

/**
 * "arsenal saka to score" has no pick wording the bot knows: find where the team name ends (the
 * clearest match, longer names first on a tie) and keep the rest as a free-text pick. Null if the
 * whole text is the team name.
 */
export function splitTeam(cmd, matches, now = new Date()) {
  const text = cmd.rest ?? cmd.team;
  const vs = /^(.+?) (?:vs\.?|v|versus|against|-) (.+)$/.exec(text);
  const key = vs ? 'opponent' : 'team';
  const words = (vs ? vs[2] : text).split(' ');
  cmd = { ...cmd, team: vs ? vs[1].replace(/^(?:the )/, '') : cmd.team, opponent: null };
  let best = null;
  for (let k = 1; k <= words.length; k++) {
    const c = { ...cmd, [key]: words.slice(0, k).join(' ') };
    const found = findMatches(c, matches, now);
    const score = found[0]?.score ?? 0;
    if (score && (!best || score >= best.score)) best = { k, score, c, found };
  }
  if (!best || best.k === words.length) return null;
  return { k: best.k, score: best.score, cmd: { ...best.c, pick: { kind: 'free', phrase: words.slice(best.k).join(' '), ...(cmd.pick.period ? { period: cmd.pick.period } : {}) } }, found: best.found };
}

const STOP = new Set(['to', 'the', 'a', 'an', 'will', 'in', 'of', 'on', 'be', 'and', '&', '-', 'match', 'game', 'bet', 'for', 'with']);
const words = (s) => String(s).toLowerCase().replace(/[(),[\]]/g, ' ').split(/[\s&]+/).filter((w) => w && !STOP.has(w));
// your word inside Betika's ("score" in "goalscorer"), or Betika's word plus a plural ending ("bookings"); numbers exactly
const same = (p, c) => p === c || (!/\d/.test(p) && !/\d/.test(c) && ((p.length >= 4 && c.includes(p)) || (c.length >= 4 && p.startsWith(c) && p.length - c.length <= 2)));

/** Free text against every button of the game: { entry } or { error }. All the words must be found. */
export function freePick(book, rec, side, phrase, period) {
  let p = phrase.replace(/\bgg\b/g, 'both teams to score yes').replace(/\bng\b/g, 'both teams to score no').replace(/\bbtts\b/g, 'both teams to score')
    .replace(/\bcards?\b/g, 'bookings').replace(/\bfirst\b/g, '1st').replace(/\bsecond\b/g, '2nd').replace(/(?<!teams )\bto score\b(?! (?:first|1st|last))/g, 'anytime goalscorer');
  if (period) p = `${PERIODS[period][1]} ${p}`;
  const want = words(p);
  if (!want.length) return { error: 'tell me what to bet on after the team name' };
  const own = words(side === '1' ? rec.home : rec.away), other = words(side === '1' ? rec.away : rec.home);
  const scored = [];
  for (const e of book) {
    const side1 = (t) => (t === '1' ? words(rec.home) : t === '2' ? words(rec.away) : t === 'x' ? ['draw'] : []);
    const have = [...words(e.name), ...words(e.label), ...words(e.label).flatMap(side1)];
    if (!want.every((w) => have.some((h) => same(w, h)))) continue;
    // a market named after the other team only if you named it too
    if (other.every((w) => words(e.name).includes(w)) && !other.every((w) => want.includes(w))) continue;
    const mine = own.every((w) => have.includes(w)) ? 1 : 0;
    scored.push({ e, mine, extra: have.length - want.length });
  }
  scored.sort((a, b) => b.mine - a.mine || a.extra - b.extra);
  if (!scored.length) return { error: `I couldn't find "${phrase}" among this game's ${new Set(book.map((e) => e.name)).size} Betika markets. Try Betika's own words, e.g. "total corners over 9.5"` };
  const [a, b] = scored;
  if (b && b.mine === a.mine && b.extra === a.extra) {
    const opts = scored.filter((x) => x.mine === a.mine && x.extra === a.extra).slice(0, 4).map((x) => `${titleCase(x.e.name)}: ${x.e.label}`);
    return { error: `"${phrase}" fits more than one bet - say which: ${opts.join(' | ')}` };
  }
  return { entry: a.e };
}

/** Where else this game offers a line, e.g. ' 55.5 is on: 1st Quarter - Total; 1st Half - Memphis Total' ('' if nowhere). */
function lineElsewhere(book, label, not) {
  const names = [...new Set(book.filter((e) => U(e.label) === label && !not.includes(U(e.name))).map((e) => titleCase(e.name)))];
  return names.length ? ` ${label.replace(/^\D+ /, '')} is on: ${names.slice(0, 5).join('; ')}` : '';
}

/**
 * The button for a pick in the game's market list (BetikaAPI.matchMarkets):
 * { market, label, odds, text, gradeMarket } or { error }. side '1'/'2' = the named team is Betika's first/second team.
 */
export function pickOn(rec, pick, side, book) {
  const spec = SPORTS[rec.sport] ?? {};
  const P = pick.period ? PERIODS[pick.period][0] : '';
  const per = pick.period ? ` (${PERIODS[pick.period][1]})` : '';
  const team = side === '1' ? rec.home : rec.away, T = U(team);
  const OUL = pick.line != null ? `${pick.over ? 'OVER' : 'UNDER'} ${pick.line}` : null;
  const ouText = OUL ? `${pick.over ? 'over' : 'under'} ${pick.line}` : '';
  const resCode = (r) => (r === 'draw' ? 'X' : r === 'dc' ? (side === '1' ? '1/X' : 'X/2') : side);
  const resText = (r) => (r === 'draw' ? 'Draw' : r === 'dc' ? `${team} or draw` : `${team} to win`);
  const what = (names) => titleCase(names[0]);
  // find the button: market name (exact, or the start of it for "CORRECT SCORE [2:0]" in play) + its label
  const want = (names, label, text, { prefix = false } = {}) => {
    const inMarket = book.filter((e) => names.some((n) => (prefix ? U(e.name).startsWith(n) : U(e.name) === n)));
    const e = inMarket.find((x) => U(x.label) === U(label));
    if (e) return { market: e.name, label: e.label, odds: e.price, text, gradeMarket: pick.kind, ...(pick.kind === 'win' && !pick.period ? { outcome: team } : {}) };
    if (OUL) {
      const lines = [...new Set(inMarket.map((x) => Number(/(\d+(?:\.\d+)?)$/.exec(x.label)?.[1])).filter(Number.isFinite))].sort((a, b) => a - b);
      const elsewhere = lineElsewhere(book, U(label), names);
      return { error: lines.length ? `Betika has no ${pick.line} line for ${what(names)}. Lines on offer: ${lines.join(', ')}.${elsewhere}`
        : `Betika has no ${what(names)} prices for this game right now.${elsewhere}` };
    }
    return { error: inMarket.length ? `Betika's ${what(names)} market has no "${label}" button right now (it has: ${[...new Set(inMarket.map((x) => x.label))].slice(0, 8).join(', ')})`
      : `Betika has no ${what(names)} market for this game right now` };
  };
  switch (pick.kind) {
    case 'win': return want(P ? [`${P}1X2`] : [U(spec.h2h?.title ?? '1X2'), '1X2'], side, `${team} to win${per}`);
    case 'draw': return want([`${P}1X2`], 'X', `Draw${per}`);
    case 'dc': return want([`${P}DOUBLE CHANCE`], resCode('dc'), `${team} or draw (double chance)${per}`);
    case 'dnb': return want(P ? [`${P}DRAW NO BET`] : [U(spec.drawNoBet?.title ?? 'WHO WILL WIN? (IF DRAW, MONEY BACK)'), 'DRAW NO BET'], side, `${team} draw no bet${per}`);
    case 'total': return want(P ? [`${P}TOTAL`] : [U(spec.totals?.title ?? 'TOTAL'), 'TOTAL'], OUL, `${titleCase(ouText)} (match total)${per}`);
    case 'team_total': return want(P ? [`${P}${T} TOTAL`] : [`${T} ${U(spec.teamTotals?.titleSuffix ?? 'TOTAL')}`, `${T} TOTAL`], OUL, `${team} ${ouText}${per}`);
    case 'btts': return want(P ? [`${P}BOTH TEAMS TO SCORE`] : ['BOTH TEAMS TO SCORE (GG/NG)', 'BOTH TEAMS TO SCORE'], pick.yes ? 'YES' : 'NO', `Both teams to score: ${pick.yes ? 'Yes' : 'No'}${per}`);
    case 'cs': {
      const [h, a] = side === '1' ? [pick.mine, pick.theirs] : [pick.theirs, pick.mine];
      return want([`${P}CORRECT SCORE`], `${h}:${a}`, `Correct score ${rec.home} ${h}-${a} ${rec.away}${per}`, { prefix: true });
    }
    case 'htft': return want(['HALFTIME/FULLTIME'], pick.code, `Half-time/full-time ${pick.code} (1 = ${rec.home}, X = draw, 2 = ${rec.away})`);
    case 'res_total':
      return want(pick.res === 'dc' ? [`${P}DOUBLE CHANCE & TOTAL`] : [`${P}1X2 & TOTAL`, `WINNER & ${U(spec.totals?.title ?? 'TOTAL')}`], `${resCode(pick.res)} & ${OUL}`, `${resText(pick.res)} and ${ouText}${per}`);
    case 'res_btts':
      return want(pick.res === 'dc' ? [`${P}DOUBLE CHANCE & BOTH TEAMS TO SCORE`] : [`${P}1X2 & BOTH TEAMS TO SCORE`], `${resCode(pick.res)} & ${pick.yes ? 'YES' : 'NO'}`,
        `${resText(pick.res)} and both teams to score: ${pick.yes ? 'Yes' : 'No'}${per}`);
    case 'corners': return want([`${P}TOTAL CORNERS`], OUL, `Total corners ${ouText}${per}`);
    case 'bookings': return want([`${P}TOTAL BOOKINGS`], OUL, `Total bookings ${ouText}${per}`, { prefix: true });
    case 'multigoals': return want([pick.team ? `${P}${T} MULTIGOALS` : `${P}MULTIGOALS`], pick.range.toUpperCase(), `${pick.team ? `${team} ` : ''}multigoals ${pick.range}${per}`);
    case 'exact': return want([pick.team ? `${P}${T} EXACT GOALS` : `${P}EXACT GOALS`], pick.n, `${pick.team ? `${team} ` : ''}exactly ${pick.n} goals${per}`);
    case 'hcp': {
      if (!Number.isInteger(pick.n) || pick.n === 0) return { error: 'the handicap must be a whole number of goals, e.g. "arsenal -1"' };
      const g = Math.abs(pick.n), give = pick.n < 0; // -1: the team starts a goal behind
      const hcp = (side === '1') === give ? `0:${g}` : `${g}:0`;
      return want([`${P}HANDICAP (1X2)`], `${side} (${hcp})`, `${team} ${pick.n > 0 ? '+' : ''}${pick.n} (3-way handicap)${per}`);
    }
    case 'team_yes': return want([`${P}${T} ${pick.market}`], pick.yes ? 'YES' : 'NO', `${team} ${pick.market.toLowerCase()}: ${pick.yes ? 'Yes' : 'No'}${per}`);
    case 'first_goal': return want([`${P}1ST GOAL`], side, `${team} to score first${per}`);
    case 'corner_win': return want([`${P}CORNER 1X2`], side, `${team} most corners${per}`);
    case 'free': {
      const r = freePick(book, rec, side, pick.phrase, pick.period);
      return r.error ? r : { market: r.entry.name, label: r.entry.label, odds: r.entry.price, text: `${titleCase(r.entry.name)}: ${r.entry.label}`, gradeMarket: 'other' };
    }
    default: return { error: 'I did not understand the pick' };
  }
}

const HELP = ['Write it like: "bet on arsenal over 1.5 for 100".',
  'Picks: win, draw, win or draw, draw no bet, over/under 2.5, team over 1.5, btts / btts no, correct score 2-1, -1 (handicap), win and over 2.5, win and btts, htft 1/1, multigoals 2-3, exact goals 2, clean sheet, win to nil, to score first, corners over 9.5, cards over 3.5.',
  'Halves and quarters: "1st half over 0.5", "2nd half btts", "1st quarter under 55.5", "1st half team under 55.5".',
  'Anything else on the Betika page: use its words, e.g. "bet on arsenal saka to score" or "bet on arsenal 1st booking".',
  'Add "vs chelsea" if the team name could be another club. Without a stake, your usual stake is used.',
  'Several favourites at once: "bet on 5 basketball and 5 tennis for 50".',
  'Hedging your open bets: "hedge 5 matches" (best profit locks, basketball and tennis), "hedge basketball" (losing ones too), "hedge arsenal vs real madrid".',
  '"stop" stops the bot\'s automatic betting (typed bets still work); "start" turns it back on. Both ask first.'];

export class ManualBets {
  /**
   * s: main account settings; store: its bet log; client: its Betika browser (null = bot not scanning);
   * feed: BetikaAPI for looking matches and their markets up.
   */
  constructor({ s, store, client, feed, notify = async () => {}, log = console, clock = () => new Date(), sports = ['soccer', 'basketball', 'tennis'], state = botState, radar = null, alerts = true }) {
    // alerts: false = auto-hedge and lock-in only, no tap-to-hedge alerts (the other Betika accounts)
    Object.assign(this, { s, store, client, feed, notify, log, clock, sports, state, radar, alerts });
    // "stop" survives a restart: it is kept in the main bet log
    if (client && store.data.stopped && !state.stopped) state.stopped = store.data.stopped;
    this.pending = new Map(); // token -> preview
    this.busy = false;
  }

  /**
   * Same limits as the scan's bets (they share the daily budget): `count` bets totalling `total`.
   * Reason string, or null if they may go ahead.
   */
  check(total, count = 1) {
    const s = this.s;
    const bal = this.store.data.balance;
    if (s.betikaLive && bal?.amount != null && this.clock() - new Date(bal.at) < 20 * 60_000 && bal.amount < total) {
      return `Your balance is ${kes(bal.amount)}, less than ${count > 1 ? 'the total stake' : 'the stake'} (${kes(total)}).`;
    }
    const today = this.store.liveBetsToday(LIVE_STATUSES, this.clock());
    if (today.length + count > s.betikaMaxBetsPerDay) {
      return `${count > 1 ? `${count} more bets` : 'Another bet'} would pass today's limit of ${s.betikaMaxBetsPerDay} bets (${today.length} placed; BETIKA_MAX_BETS_PER_DAY).`;
    }
    const staked = today.reduce((a, b) => a + (b.stake ?? 0), 0);
    if (staked + total > s.betikaDailyStakeLimit) {
      return `That would take today's stakes to ${kes(staked + total)}, over the ${kes(s.betikaDailyStakeLimit)} limit (BETIKA_DAILY_STAKE_LIMIT).`;
    }
    return null;
  }

  get defaultStake() { return this.s.betikaFixedStake > 0 ? Math.floor(this.s.betikaFixedStake) : this.s.betikaMinStake; }

  async lookup(cmd) {
    const sports = cmd.sport ? [cmd.sport] : this.sports.filter((x) => SPORTS[x]);
    const lists = await Promise.all(sports.flatMap((sp) => [
      this.feed.matches(sp).catch((e) => { this.log.warn?.(`bet command: ${sp} odds unavailable: ${e.message}`); return []; }),
      this.feed.liveMatches ? this.feed.liveMatches(sp).catch(() => []) : [],
    ]));
    return lists.flat();
  }

  /** Keep a confirmable plan for 2 minutes; returns its token. */
  hold(plan) {
    this.cleanup();
    const token = crypto.randomBytes(16).toString('hex');
    this.pending.set(token, { at: +this.clock(), ...plan });
    return token;
  }

  /** Look a command up. Null if the text isn't a bet or hedge command; else { title, lines, confirm?, suggest }. */
  async preview(text) {
    const t = String(text ?? '').toLowerCase().replace(/[’']/g, "'").replace(/[!?]+/g, ' ').replace(/\s+/g, ' ').trim();
    const hedge = parseHedgeCommand(t);
    const bulk = !hedge && parseBulkCommand(t);
    const control = parseControlCommand(t);
    let cmd = !hedge && !bulk && !control && parseBetCommand(text);
    if (!hedge && !bulk && !control && !cmd) return null;
    if (control) return this.controlPreview(control);
    if (!this.client) return { title: 'Bets can\'t be placed right now', lines: ['Bet commands work while the bot is scanning with Betika on (BETIKA_ENABLED=true), not in dashboard-only mode.'], suggest: [] };
    if (hedge) return this.hedgePreview(hedge);
    if (bulk) return this.bulkPreview(bulk);
    const stake = cmd.stake ?? this.defaultStake;
    if (!(stake >= (this.s.betikaMinStake ?? 1))) return { title: 'Bet not placed', lines: [`The stake must be at least ${kes(this.s.betikaMinStake ?? 1)}.`], suggest: [] };
    const why = this.check(stake);
    if (why) return { title: 'Bet not placed', lines: [why], suggest: [] };
    let matches;
    try { matches = await this.lookup(cmd); } catch (e) { return { title: 'Betika not reachable', lines: [e.message], suggest: [] }; }
    const now = this.clock();
    let found = findMatches(cmd, matches, now);
    // no pick wording: the words after the team name are the pick ("arsenal saka to score")
    // and pick wording whose team part has extra words ("arsenal saka to score first"): the clear team name, then the rest as free text
    const split = splitTeam(cmd, matches, now);
    if (split && (cmd.pick.implicit ? !found.length || split.score >= found[0].score : split.score === 1 && split.score > (found[0]?.score ?? 0))) ({ cmd, found } = split);
    const who = cmd.opponent ? `${cmd.team} vs ${cmd.opponent}` : cmd.team;
    if (!found.length) return { title: `No game found for "${who}"`, lines: ['Betika has no upcoming or live game for that name. Check the spelling, or add the other team: "bet on arsenal vs chelsea over 1.5".', ...HELP.slice(1)], suggest: [] };
    const best = found[0];
    const others = found.slice(1).filter((f) => f.rec.parentMatchId !== best.rec.parentMatchId && f.score >= 0.9).slice(0, 3);
    const game = `${best.rec.home} vs ${best.rec.away}`;
    const when = whenOf(best.rec);
    let book;
    try { book = await this.feed.matchMarkets(best.rec); } catch (e) { return { title: 'Betika not reachable', lines: [`${game}, ${when}`, `Couldn't load its markets: ${e.message}`], suggest: [] }; }
    const p = pickOn(best.rec, cmd.pick, best.side, book);
    if (p.error) return { title: 'Can\'t place that', lines: [`${game}, ${when}`, `${p.error.replace(/\.$/, '')}.`], suggest: [] };
    const live = !!this.s.betikaLive;
    const tax = this.s.winningsTax?.betika ?? 0;
    const payout = stake + (stake * p.odds - stake) * (1 - tax);
    const token = this.hold({ type: 'one', live, items: [{ rec: best.rec, pick: p, stake }], text });
    return {
      title: live ? 'Place this bet?' : 'Dry run - place this bet?',
      lines: [
        `${game} - ${when}${best.rec.competition ? `, ${best.rec.competition}` : ''}`,
        `${p.text[0].toUpperCase()}${p.text.slice(1)} @ ${p.odds}`,
        `On Betika: ${titleCase(p.market)} -> ${p.label}`,
        `Stake ${kes(stake)}, returns about ${kes(payout)} if it wins${tax ? ' (after tax)' : ''}.`,
        live ? 'This is a REAL bet on your Betika account.' : 'BETIKA_LIVE is off, so the slip is filled and checked but not placed.',
        ...(others.length ? [`Not this game? Also found: ${others.map((o) => `${o.rec.home} vs ${o.rec.away}`).join('; ')}. Add "vs <team>" to pick one.`] : []),
        `Confirm within 2 minutes. If the price drops below ${floorOf(p.odds)} (1% under) before it is placed, it is not placed.`,
      ],
      confirm: token, stake, odds: p.odds, real: live, suggest: [],
    };
  }

  /** "bet on 5 basketball and 5 tennis": the clearest favourites to win, starting in the next 24 hours. */
  async bulkPreview({ parts, stake: given }) {
    const stake = given ?? this.defaultStake;
    if (!(stake >= (this.s.betikaMinStake ?? 1))) return { title: 'Bets not placed', lines: [`The stake must be at least ${kes(this.s.betikaMinStake ?? 1)}.`], suggest: [] };
    const now = this.clock();
    const taken = new Set(this.store.data.bets.filter((b) => b.betika?.parentMatchId).map((b) => String(b.betika.parentMatchId)));
    const takenGames = new Set(this.store.data.bets.filter((b) => now - new Date(b.at) < 2 * 86400_000).map((b) => U(b.matchup)));
    const items = [], short = [];
    for (const { n, sport } of parts) {
      let list;
      try { list = await this.feed.matches(sport); } catch (e) { return { title: 'Betika not reachable', lines: [`${sport}: ${e.message}`], suggest: [] }; }
      const spec = SPORTS[sport];
      const picks = list
        .filter((r) => r.winner && r.start > new Date(+now + 5 * 60_000) && r.start < new Date(+now + 24 * 3600_000)
          && !taken.has(r.parentMatchId) && !takenGames.has(U(`${r.home} vs ${r.away}`)))
        .map((r) => { const side = r.winner[0] <= r.winner[1] ? '1' : '2'; return { r, side, odds: r.winner[side === '1' ? 0 : 1] }; })
        .filter((x) => x.odds >= FAV_MIN && x.odds <= FAV_MAX)
        .sort((a, b) => a.odds - b.odds || a.r.start - b.r.start)
        .slice(0, n);
      if (picks.length < n) short.push(`${spec.title}: only ${picks.length} of ${n} found`);
      for (const { r, side, odds } of picks) {
        const team = side === '1' ? r.home : r.away;
        items.push({ rec: r, stake, pick: { market: spec.h2h.title, label: side, odds, text: `${team} to win`, gradeMarket: 'win', outcome: team } });
      }
    }
    if (!items.length) return { title: 'No favourites found', lines: [`No ${parts.map((p) => p.sport).join(' or ')} favourite priced ${FAV_MIN}-${FAV_MAX} starts in the next 24 hours (games you already bet on are left out).`], suggest: [] };
    const total = stake * items.length;
    const why = this.check(total, items.length);
    if (why) return { title: 'Bets not placed', lines: [why, `(${items.length} bets x ${kes(stake)} = ${kes(total)})`], suggest: [] };
    const live = !!this.s.betikaLive;
    const token = this.hold({ type: 'batch', live, items, text: 'favourites' });
    const ret = items.reduce((t, i) => t + i.stake * i.pick.odds, 0);
    return {
      title: `${live ? '' : 'Dry run - '}Place ${items.length} favourite${items.length > 1 ? 's' : ''} to win?`,
      lines: [
        ...items.map((i, k) => `${k + 1}. ${i.pick.text} @ ${i.pick.odds} - ${i.rec.home} vs ${i.rec.away}, ${whenOf(i.rec)}`),
        `Stake ${kes(stake)} each, ${kes(total)} in all; about ${kes(ret)} back if every one wins.`,
        `Picked: the shortest favourites priced ${FAV_MIN}-${FAV_MAX}, starting in the next 24 hours, games you haven't bet on.`,
        ...short,
        live ? 'These are REAL bets on your Betika account, placed one at a time (about 20 s each).' : 'BETIKA_LIVE is off: slips are filled and checked, not placed.',
        'Any whose price drops more than 1% before its turn is skipped.',
      ],
      confirm: token, stake: total, odds: null, real: live, button: `${live ? 'Place' : 'Dry run'} ${items.length} bets - ${kes(total)}`, suggest: [],
    };
  }

  /**
   * Hedges: "hedge 5 matches" (the best profit locks on basketball/tennis bets), "hedge basketball"
   * (every open basketball bet, losing ones too), "hedge arsenal vs real madrid" (that game).
   */
  async hedgePreview(h) {
    const now = this.clock();
    let open = openBets(this.store.data.bets, now);
    if (h.sports) open = open.filter((b) => h.sports.includes(sportOf(b)));
    if (h.teams) {
      open = open.filter((b) => {
        const names = [b.grade?.homeTeam, b.grade?.awayTeam, ...String(b.matchup ?? '').split(/ vs | @ /)].filter(Boolean);
        return h.teams.every((t) => names.some((n) => teamSimilarity(t, n) >= 0.75));
      });
    }
    const what = h.teams ? h.teams.join(' vs ') : h.sports.join(' and ');
    if (!open.length) return { title: 'Nothing to hedge', lines: [`You have no open real bets on ${what} (placed, not settled, not already hedged).`], suggest: [] };
    const plans = await this.hedgePlans(open);
    let use = plans.filter((p) => p.hedge);
    const locks = use.filter((p) => p.kind === 'lock').sort((a, b) => b.size.locked - a.size.locked);
    const cuts = use.filter((p) => p.kind === 'cut');
    // "hedge 5 matches": profit locks only (a losing bet is hedged when you name its sport or game)
    use = h.count ? locks.slice(0, h.count) : [...locks, ...cuts];
    const skipped = plans.filter((p) => !p.hedge);
    const lines = describeHedges(use);
    if (h.count && cuts.length) lines.push(`${cuts.length} more bet${cuts.length > 1 ? 's are' : ' is'} behind and can only cut the loss: say "hedge ${h.sports.join(' and ')}" or "hedge <team>" to see ${cuts.length > 1 ? 'them' : 'it'}.`);
    if (skipped.length) lines.push(`Can't hedge: ${skipped.slice(0, 5).map((p) => `${p.bet.selection} (${p.reason})`).join('; ')}.`);
    if (!use.length) return { title: 'No hedge to place', lines: lines.length ? lines : ['Nothing can be hedged right now.'], suggest: [] };
    return this.offerHedges(use, lines);
  }

  /**
   * Hedge plans for open bets. Only what's needed is fetched: the live listings of their sports (and the
   * upcoming ones only if a game isn't live), then every game's markets at once.
   */
  async hedgePlans(open) {
    const sports = [...new Set(open.map(sportOf).filter((x) => SPORTS[x]))];
    let recs = (await Promise.all(sports.map((sp) => this.feed.liveMatches(sp).catch(() => [])))).flat();
    if (open.some((b) => !gameOf(b, recs))) recs = recs.concat((await Promise.all(sports.map((sp) => this.feed.matches(sp).catch(() => [])))).flat());
    const plans = [];
    const opts = { tax: this.s.winningsTax?.betika ?? 0, minStake: this.s.betikaMinStake ?? 1 };
    // bets on the same market of one game (the scan sometimes backs both teams) are one position, hedged once
    const groups = new Map();
    for (const b of open) {
      const rec = gameOf(b, recs);
      if (!rec) { plans.push({ bet: b, reason: 'the game isn\'t on Betika now (over, or not found)' }); continue; }
      const pick = pickOfBet(b, rec);
      const k = `${rec.parentMatchId}|${pick ? U(pick.market) : b.key}`;
      if (!groups.has(k)) groups.set(k, { rec, bets: [] });
      groups.get(k).bets.push(b);
    }
    const games = [...new Map([...groups.values()].map((g) => [g.rec.parentMatchId, g.rec])).values()];
    const books = new Map(await Promise.all(games.map(async (rec) => [rec.parentMatchId, await this.feed.matchMarkets(rec).catch((e) => e)])));
    for (const { rec, bets: group } of groups.values()) {
      const book = books.get(rec.parentMatchId);
      if (book instanceof Error) { plans.push(...group.map((b) => ({ bet: b, rec, reason: `couldn't load its markets (${book.message})` }))); continue; }
      const joint = group.length > 1 ? planGroup(group, rec, book, opts) : null;
      if (joint) plans.push(joint);
      else plans.push(...group.map((b) => planHedge(b, rec, book, opts)));
    }
    return plans;
  }

  /**
   * Hedge alerts, checked about every minute while you have open basketball/tennis bets on games in play:
   * a hedge that now locks a profit, or a total running against your line (cut the loss before it is lost).
   * Shown on the dashboard and sent to Telegram with a one-tap button; never placed without that tap.
   */
  async watchHedges() {
    if (!this.client || this.busy) return null;
    const now = this.clock();
    const all = openBets(this.store.data.bets, now);
    const open = this.alerts ? all.filter((b) => ['basketball', 'tennis'].includes(sportOf(b))) : [];
    // auto-hedge looks at the bets Betika confirmed, any sport: the bot's own, and your typed ones too unless AUTO_HEDGE_TYPED=false; paused by "stop"
    const mine = this.s.autoHedge && !this.state.stopped ? all.filter((b) => (!b.manual || this.s.autoHedgeTyped !== false) && b.status === 'placed' && SPORTS[sportOf(b)]) : [];
    if (!open.length && !mine.length) return null;
    const plans = await this.hedgePlans([...new Set([...open, ...mine])]);
    if (mine.length) {
      // live bets the auto-hedge can't even consider: why (no price on Betika, the line moved, two bets on one market)
      for (const p of plans) {
        if (p.hedge && !p.group) continue;
        for (const b of p.bets ?? [p.bet]) {
          if (mine.includes(b)) this.noteSkip(b, p.rec, p.group ? 'two or more bets on the same market - hedged together by tap only' : p.reason ?? 'no hedge on Betika');
        }
      }
      await this.autoHedge(plans.filter((p) => p.hedge && !p.group && mine.includes(p.bet)));
    }
    if (!this.alerts) return null;
    const staked = (p) => (p.bets ?? [p.bet]).reduce((t, b) => t + b.stake, 0);
    // worth a tap: a lock of at least KES 5 and 5% of the stake, or a basketball total running against you
    const worth = plans.filter((p) => p.hedge && p.rec?.live && (p.bets ?? [p.bet]).every((b) => open.includes(b) && !b.hedgedBy) && (p.kind === 'lock' ? p.size.locked >= Math.max(5, 0.05 * staked(p)) : p.against));
    this.alerted ??= new Map();
    let fresh = worth.filter((p) => {
      const last = this.alerted.get(posKey(p));
      return !last || +now - last.at >= ALERT_AGAIN_MS || p.size.locked >= last.locked + Math.max(10, Math.abs(last.locked) * 0.25);
    });
    // NBA: Sportradar's score on the alert; no alert for a game it says is over (one call per game, only when alerting)
    if (this.radar?.enabled) {
      for (const p of fresh.filter((x) => isNba(x.rec))) {
        const c = await this.radar.confirm(p.rec);
        p.radar = c.note;
        if (!c.ok && /over/.test(c.why)) p.radarOver = true;
      }
      fresh = fresh.filter((p) => !p.radarOver);
    }
    if (!fresh.length) return null;
    // a newer alert replaces the last (and its button), so a bet is never on offer twice at once
    if (this.alert) this.pending.delete(this.alert.confirm);
    this.alert = null;
    const locks = fresh.filter((p) => p.kind === 'lock');
    const title = locks.length === fresh.length
      ? `Hedge now: lock ${fresh.length > 1 ? `${fresh.length} profits` : `+${kes(fresh[0].size.locked)}`}`
      : `Hedge now: ${locks.length ? `${locks.length} profit${locks.length > 1 ? 's' : ''} to lock, ` : ''}${fresh.length - locks.length > 1 ? `${fresh.length - locks.length} totals` : 'a total'} running against you`;
    const r = this.offerHedges(fresh, describeHedges(fresh), { title });
    if (!r.confirm) { this.log.info?.(`hedge alert not sent: ${r.lines.at(-1)}`); return null; }
    for (const p of fresh) this.alerted.set(posKey(p), { at: +now, locked: p.size.locked });
    this.alert = { ...r, at: now.toISOString(), expires: new Date(+now + CONFIRM_MS).toISOString() };
    // open the first hedge's match page now, so the tap doesn't wait for Betika to load it
    const g = fresh[0].rec;
    this.client.prepare?.({ parentMatchId: g.parentMatchId, liveMatchId: g.liveMatchId })?.catch?.(() => {});
    this.log.info?.(`hedge alert: ${r.title} - ${fresh.map((p) => `${p.rec.home} vs ${p.rec.away}`).join('; ')}`);
    await this.onAlert?.(this.alert)?.catch?.(() => {});
    return this.alert;
  }

  /**
   * Why the auto-hedge left a live bet alone, kept in logs/hedge-decisions.log (it survives restarts): one line when the
   * reason changes, else at most every 10 minutes per bet. Ask "why didn't it hedge?" and the answer is there.
   */
  noteSkip(b, rec, why) {
    if (!rec?.live || !why) return;
    const now = +this.clock();
    this.skipNoted ??= new Map();
    const last = this.skipNoted.get(b.key);
    if (last && last.why === why && now - last.at < 10 * 60_000) return;
    this.skipNoted.set(b.key, { why, at: now });
    const where = [rec.score && `${rec.home} ${String(rec.score).replace(':', '-')} ${rec.away}`, [rec.period, rec.clock].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    const line = `${new Date(now).toISOString()} [${this.s.account ?? 'main'}] ${b.selection} (${b.matchup}, KES ${b.stake} @ ${b.odds ?? b.expectedOdds})${where ? ` | ${where}` : ''} | not hedged: ${why}\n`;
    (this.skipLines ??= []).push(line);
    if (this.skipLines.length > 200) this.skipLines.shift();
    if (this.store?.path === ':memory:') return; // tests: kept in memory only
    try {
      const file = this.s.hedgeLogPath ?? path.join('logs', 'hedge-decisions.log');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, line);
    } catch (e) { this.log.warn?.(`hedge log: ${e.message}`); }
  }

  /**
   * Auto-hedge: confirmed bets (the bot's own, and your typed ones unless AUTO_HEDGE_TYPED=false) on games in play that Betika's live prices now give little chance
   * (AUTO_HEDGE_MIN_LOSE_CHANCE), hedged without asking when that saves at least AUTO_HEDGE_MIN_SAVE of the stake
   * with a hedge stake of at most AUTO_HEDGE_MAX_STAKE_X times it. Same daily limits; each bet tried at most every 2 min.
   * Lock-in: a bet going well enough that a hedge now guarantees a profit of at least AUTO_LOCK_MIN_PROFIT of the
   * stake (and KES 5) whichever way it ends is hedged too (AUTO_LOCK), with a hedge stake of at most AUTO_LOCK_MAX_STAKE_X.
   */
  async autoHedge(plans) {
    const s = this.s, now = +this.clock();
    this.autoTried ??= new Map();
    for (const p of plans) {
      const b = p.bet;
      if (!p.rec?.live || b.hedgedBy) continue;
      const lose = loseChance(p);
      const lock = s.autoLock !== false && p.size.locked >= Math.max(5, (s.autoLockMinProfit ?? 0.1) * b.stake)
        && p.size.stake <= (s.autoLockMaxStakeX ?? 3) * b.stake;
      if (!lock) {
        const pc = (x) => `${Math.round(x * 100)}%`;
        const skip = (why) => this.noteSkip(b, p.rec, why);
        if (lose == null) { skip(`Betika has no price for the bet's own side, so its chance can't be told (hedge ${p.hedge.label} @ ${p.hedge.odds})`); continue; }
        if (lose < s.autoHedgeMinLoseChance) { skip(`still in it: Betika gives it ${pc(1 - lose)} to win - hedged once it is ${pc(s.autoHedgeMinLoseChance)} to lose`); continue; }
        // and it must be going worse than when it was placed (its odds then, plus 10 points): an underdog bet
        // starts out more likely to lose than not, and hedging it at once would only undo a fresh bet
        const odds = b.odds ?? b.expectedOdds;
        const bar = Math.min(0.95, 1 - 1 / odds + 0.1);
        if (odds > 1 && lose < bar) { skip(`${pc(lose)} to lose, but it was about ${pc(1 - 1 / odds)} when placed @ ${odds} - hedged once it is ${pc(bar)} to lose`); continue; }
        if (p.size.locked + b.stake < s.autoHedgeMinSave * b.stake) { skip(`all but lost: a hedge @ ${p.hedge.odds} would save only ${pc(Math.max(0, (p.size.locked + b.stake) / b.stake))} of the stake (needs ${pc(s.autoHedgeMinSave)})`); continue; }
        if (p.size.stake > s.autoHedgeMaxStakeX * b.stake) { skip(`the hedge would need KES ${p.size.stake}, over ${s.autoHedgeMaxStakeX}x the KES ${b.stake} bet`); continue; }
      }
      if (now - (this.autoTried.get(b.key) ?? 0) < 2 * 60_000) continue;
      this.autoTried.set(b.key, now);
      const why = this.check(p.size.stake);
      if (why) { this.log.info?.(`auto-hedge: ${b.selection} (${b.matchup}) not hedged - ${why}`); this.noteSkip(b, p.rec, why); continue; }
      // NBA: Sportradar's live score as a second opinion (not hedged if the game is over or Betika's feed is behind)
      const sr = this.radar?.enabled && isNba(p.rec) ? await this.radar.confirm(p.rec) : null;
      if (sr && !sr.ok) { this.log.info?.(`auto-hedge: ${b.selection} (${b.matchup}) not hedged - ${sr.why} (${sr.note})`); this.noteSkip(b, p.rec, `${sr.why} (${sr.note})`); continue; }
      this.log.info?.(lock
        ? `auto-hedge: ${b.selection} (${b.matchup}) is going well - locking +KES ${Math.round(p.size.locked)} either way: ${p.hedge.label} @ ${p.hedge.odds}, KES ${p.size.stake}`
        : `auto-hedge: ${b.selection} (${b.matchup}) has about ${Math.round((1 - lose) * 100)}% to win - hedging ${p.hedge.label} @ ${p.hedge.odds}, KES ${p.size.stake}`);
      const item = { rec: p.rec, stake: p.size.stake, hedgeOf: [b.key], auto: true, lock, radar: sr?.note ?? null,
        pick: { market: p.hedge.market, label: p.hedge.label, odds: p.hedge.odds, text: `Hedge: ${titleCase(p.hedge.market)} ${p.hedge.label}`, gradeMarket: 'hedge' } };
      this.busy = true; // a tap on the same bet waits ("busy") instead of hedging it twice
      try { await this.placeOne(item, !!s.betikaLive); } finally { this.busy = false; }
    }
  }

  /**
   * Live bets for the dashboard: the games in play you have running bets on (this account's bet log),
   * with minute, score and stats. Betika's live listings are fetched at most every 15 s, only for sports you have bets on.
   */
  /**
   * Jarvis's live commentary: once a minute, how each of your running bets stands (winning, losing, a total over or
   * under its line). A change - not the first sight - becomes a short spoken update ("Heads up: Lakers are losing
   * now, 80-88 against the Celtics"). At most one update per bet every 3 minutes, so a see-saw game doesn't chatter;
   * at most 3 at a time. Jarvis only (the dashboard), never Telegram.
   */
  async commentary() {
    const now = +this.clock();
    let games;
    try { games = await this.liveBoard(this.store); } catch { return []; }
    this.standings ??= new Map(); // "<game>|<selection>" -> { tone, text, at }
    const said = [], seen = new Set();
    for (const g of games) {
      const sc = /^(\d+):(\d+)$/.exec(String(g.score ?? ''));
      const where = `${g.home} ${sc ? `${sc[1]}-${sc[2]}` : 'v'} ${g.away}${g.clock ? `, ${[g.period, g.clock].filter(Boolean).join(' ')}` : ''}`;
      for (const b of g.bets) {
        if (!b.standing) continue;
        const k = `${g.id}|${b.selection}`, last = this.standings.get(k), st = b.standing;
        seen.add(k);
        if (!last) { this.standings.set(k, { tone: st.tone, text: st.text, at: now }); continue; }
        const settledNow = /^(won already|lost)/.test(st.text) && st.text.split(' ')[0] !== last.text.split(' ')[0];
        if (st.tone === last.tone && !settledNow) continue;
        if (now - last.at < 3 * 60_000 && !settledNow) continue;
        this.standings.set(k, { tone: st.tone, text: st.text, at: now });
        const who = b.kind === 'yours' ? 'your bet' : b.kind === 'bot' ? "the bot's bet" : `the ${b.kind}`;
        const hedged = b.hedged ? " It's hedged." : '';
        said.push(st.tone === 'bad'
          ? `Heads up: ${who} on ${b.selection} is ${st.text} - ${where}.${hedged}`
          : st.tone === 'good' && last.tone === 'bad'
            ? `Good news: ${who} on ${b.selection} is ${st.text} again - ${where}.`
            : `${b.selection} (${who}): ${st.text} - ${where}.${hedged}`);
      }
    }
    for (const k of this.standings.keys()) if (!seen.has(k)) this.standings.delete(k); // game over or bet settled
    if (said.length > 3) said.splice(2, said.length, `...and ${said.length - 2} more of your live bets changed - ask me "how are my live bets?"`);
    for (const t of said) recordEvent(t, new Date(now));
    return said;
  }

  async liveBoard(store = this.store) {
    const now = this.clock();
    const running = runningBets(store.data.bets ?? [], now);
    const sports = [...new Set(running.map(sportOf).filter((x) => SPORTS[x]))];
    if (!sports.length) return [];
    this.liveCache ??= new Map();
    // Betika's live feed can take seconds: the page gets the last listing at once and a fresh one is fetched
    // behind it (one at a time per sport); only the very first look waits for it
    const fetchSport = (sp) => {
      const hit = this.liveCache.get(sp);
      if (hit?.loading) return hit.loading;
      const loading = this.feed.liveMatches(sp).catch(() => hit?.recs ?? [])
        .then((recs) => { this.liveCache.set(sp, { at: +this.clock(), recs }); return recs; });
      this.liveCache.set(sp, { ...(hit ?? { at: 0, recs: null }), loading });
      return loading;
    };
    const recs = (await Promise.all(sports.map(async (sp) => {
      const hit = this.liveCache.get(sp);
      if (hit?.recs && +now - hit.at < 30_000) return hit.recs;
      if (hit?.recs) { fetchSport(sp); return hit.recs; }
      return fetchSport(sp);
    }))).flat();
    return liveBoard(store.data.bets ?? [], recs, now, this.s.winningsTax?.betika ?? 0);
  }

  /** The hedge alert still waiting for a tap (for the dashboard), or null. */
  currentAlert() {
    this.cleanup();
    if (this.alert && !this.pending.has(this.alert.confirm)) this.alert = null;
    return this.alert;
  }

  /** Hedge plans -> a confirmable offer (title, lines, button, token), or why not (limits). */
  offerHedges(use, lines, { title = null } = {}) {
    const total = use.reduce((t, p) => t + p.size.stake, 0);
    const why = this.check(total, use.length);
    if (why) return { title: 'Hedges not placed', lines: [...lines, why], suggest: [] };
    const live = !!this.s.betikaLive;
    const items = use.map((p) => ({
      rec: p.rec, stake: p.size.stake, hedgeOf: (p.bets ?? [p.bet]).map((b) => b.key),
      pick: { market: p.hedge.market, label: p.hedge.label, odds: p.hedge.odds, text: `Hedge: ${titleCase(p.hedge.market)} ${p.hedge.label}`, gradeMarket: 'hedge' },
    }));
    // one hedge: placed at once and answered there; several: one after another in the background
    const token = this.hold({ type: items.length === 1 ? 'one' : 'batch', live, items, text: 'hedge' });
    const net = use.reduce((t, p) => t + p.size.locked, 0);
    return {
      title: title ?? `${live ? '' : 'Dry run - '}Place ${use.length} hedge${use.length > 1 ? 's' : ''}?`,
      lines: [...lines, ...(use.length > 1 ? [`Hedge stakes ${kes(total)} in all; together they settle at ${signed(net)} whichever way the games go.`] : []),
        live ? `REAL bet${use.length > 1 ? 's' : ''} on your Betika account. Live prices move fast: a hedge whose price drops more than 1% is not placed, and the bet stays unhedged.`
          : 'BETIKA_LIVE is off: slips are filled and checked, not placed.'],
      confirm: token, stake: total, odds: null, real: live, button: `${live ? 'Place' : 'Dry run'} ${use.length} hedge${use.length > 1 ? 's' : ''} - ${kes(total)}`, suggest: [],
    };
  }

  cleanup() {
    const now = +this.clock();
    for (const [k, v] of this.pending) if (now - v.at > CONFIRM_MS) this.pending.delete(k);
  }

  /** Place one bet and record it. Returns Betika's result. */
  async placeOne({ rec, pick, stake, hedgeOf = null, auto = false, lock = false, radar = null }, live) {
    // never hedge the same bet twice (an alert and a typed hedge, or two alerts)
    if (hedgeOf && this.store.data.bets.some((b) => hedgeOf.includes(b.key) && b.hedgedBy)) return { status: 'already_hedged' };
    const bet = {
      parentMatchId: rec.parentMatchId, ...(rec.live ? { liveMatchId: rec.liveMatchId } : {}),
      market: pick.market, label: pick.label, minOdds: floorOf(pick.odds), minEffectiveOdds: 0, stake, live,
    };
    let result;
    const t0 = Date.now();
    try {
      result = await this.client.placeBet(bet);
    } catch (e) {
      result = { status: 'error', message: e.message.split('\n')[0] };
      await this.client.close?.().catch(() => {});
    }
    const nowIso = this.clock().toISOString();
    const usable = /usable balance\s*(?:KES|Ksh)?\s*([\d,]+(?:\.\d+)?)/i.exec(result.message ?? '');
    if (usable) this.store.data.balance = { amount: Number(usable[1].replace(/,/g, '')), at: nowIso };
    else if (result.balanceAfter != null) this.store.data.balance = { amount: result.balanceAfter, at: nowIso };
    const game = `${rec.home} vs ${rec.away}`;
    const key = `manual:${rec.parentMatchId}:${pick.market}:${pick.label}:${t0}`;
    if (hedgeOf && ['placed', 'unknown'].includes(result.status)) {
      for (const orig of this.store.data.bets.filter((b) => hedgeOf.includes(b.key))) orig.hedgedBy = key;
    }
    this.store.recordBet({
      key, at: nowIso, matchup: game, selection: pick.text, stake, minOdds: bet.minOdds, expectedOdds: pick.odds, live, manual: true,
      ...(hedgeOf ? { hedgeOf } : {}), ...(auto ? { autoHedge: true } : {}), ...(auto && lock ? { autoLock: true } : {}), ...(radar ? { radar } : {}), ...(rec.live ? { inPlay: true } : {}), placeMs: Date.now() - t0,
      betika: { sport: rec.sport, parentMatchId: rec.parentMatchId, market: pick.market, label: pick.label }, ...result,
      // no Odds API event: Betika's own record (My Bets) settles it
      grade: { sport: `${rec.sport}_manual`, eventId: null, commenceTime: rec.start ? new Date(rec.start).toISOString() : null,
        homeTeam: rec.home, awayTeam: rec.away, market: pick.gradeMarket, outcome: pick.outcome ?? null,
        winningsTax: this.s.winningsTax?.betika ?? 0 },
    });
    const ticket = result.betId ? ` ticket ${result.betId}` : '';
    const msg = `Betika ${String(result.status).toUpperCase()}${ticket} (${auto ? 'auto-hedge' : 'your command'}): ${pick.text} (${game}) stake KES ${stake} @ ${result.odds ?? pick.odds}`
      + `${result.message && result.status !== 'placed' ? ` - ${result.message}` : ''}`;
    this.log.info?.(msg);
    if (auto && ['placed', 'unknown'].includes(result.status)) {
      // the whole picture for Telegram: original, hedge, and where it now ends up
      const row = hedgeRows(this.store.data.bets, this.s.winningsTax?.betika ?? 0).find((r) => r.at === nowIso && r.matchup === game);
      if (row) {
        const o = row.original[0];
        await this.notify([`AUTO-HEDGE${lock ? " (PROFIT LOCKED)" : ""} ${String(result.status).toUpperCase()}: ${game}`, `Original: ${o.selection} - KES ${o.stake} @ ${o.odds}`,
          `Hedge: ${row.hedge.selection} - KES ${row.hedge.stake} @ ${row.hedge.odds}`,
          `After hedging: ${row.outcomes.map((x) => `${signed(x.profit)} if ${x.name}`).join(', ')} (without: ${signed(row.unhedged.win)} or ${signed(row.unhedged.lose)})`, ...(radar ? [radar] : [])].join('\n')).catch(() => {});
        return result;
      }
    }
    if (['placed', 'unknown', 'rejected', 'error', 'not_logged_in', 'insufficient_balance'].includes(result.status)) await this.notify(msg).catch(() => {});
    return result;
  }

  /**
   * Place a previewed bet or batch (each preview once). One bet: placed now, result returned.
   * Several: placed one after another in the background; each result goes to the bet log and Telegram.
   */
  /** Is automatic betting stopped? { at } if so, else null. */
  get stopped() { return this.state.stopped ?? null; }

  /** Stop or start the bot's own (automatic) bets, kept across restarts. Typed bets and hedges still work. */
  setStopped(on) {
    const v = on ? { at: this.clock().toISOString() } : null;
    this.state.stopped = v;
    this.store.data.stopped = v;
    this.store.save();
  }

  /** "stop" / "start": what it will do, with a button. */
  controlPreview(action) {
    if (!this.client) return { title: 'Not available', lines: ['Start and stop work while the bot is scanning, not in dashboard-only mode.'], suggest: [] };
    const since = this.stopped && new Date(this.stopped.at).toLocaleString('en-GB', { timeZone: 'Africa/Nairobi', weekday: 'short', hour: '2-digit', minute: '2-digit' });
    if (action === 'stop' && this.stopped) return { title: 'Already stopped', lines: [`Automatic betting has been stopped since ${since} (Kenya time). Type "start" to turn it back on.`], suggest: ['start'] };
    if (action === 'start' && !this.stopped) return { title: 'Already running', lines: ['Automatic betting is on. Type "stop" to stop it.'], suggest: ['stop'] };
    const confirm = this.hold({ type: 'control', action, items: [] });
    return action === 'stop'
      ? { title: 'Stop automatic betting?', lines: ['The bot stops placing its own bets on all accounts until you type "start" - also after a restart.', 'It keeps scanning, and your typed bets and hedges still work. Bets already placed are not affected.'], confirm, button: 'Stop auto-betting', suggest: [] }
      : { title: 'Start automatic betting?', lines: [`The bot has been stopped since ${since} (Kenya time). It will place its own bets again from the next scan, within the usual limits.`], confirm, button: 'Start auto-betting', suggest: [] };
  }

  async confirm(token) {
    this.cleanup();
    const p = this.pending.get(String(token ?? ''));
    if (!p) return { title: 'Nothing to place', lines: ['That bet has expired or was already sent. Type the command again.'], status: 'expired' };
    this.pending.delete(String(token));
    if (this.alert?.confirm === String(token)) this.alert = null;
    if (p.type === 'control') {
      this.setStopped(p.action === 'stop');
      this.log.info?.(`auto-betting ${p.action === 'stop' ? 'stopped' : 'started'} by command`);
      return p.action === 'stop'
        ? { title: 'Automatic betting stopped', lines: ['No new bets of its own until you type "start". Scanning, typed bets and hedges carry on.'], status: 'stopped' }
        : { title: 'Automatic betting on', lines: ['It will bet again from the next scan.'], status: 'started' };
    }
    if (this.busy) return { title: 'Busy', lines: ['Other bet commands are still being placed. Try again when they are done.'], status: 'busy' };
    const total = p.items.reduce((t, i) => t + i.stake, 0);
    const why = this.check(total, p.items.length);
    if (why) return { title: 'Not placed', lines: [why], status: 'limit' };
    this.busy = true;
    if (p.type === 'one') {
      const item = p.items[0];
      let result;
      try { result = await this.placeOne(item, p.live); } finally { this.busy = false; }
      return { title: TITLES[result.status] ?? `Not placed (${result.status})`, lines: [`${item.pick.text} - ${item.rec.home} vs ${item.rec.away}`, ...explain(result, item)], status: result.status };
    }
    const run = (async () => {
      const done = [];
      try {
        for (const item of p.items) {
          const r = await this.placeOne(item, p.live);
          done.push(`${item.pick.text} (${item.rec.home} vs ${item.rec.away}): ${r.status}`);
        }
      } finally {
        this.busy = false;
      }
      const ok = done.filter((d) => /: (placed|dry_run)$/.test(d)).length;
      await this.notify(`Bet commands done: ${ok} of ${p.items.length} ${p.live ? 'placed' : 'dry runs'}\n${done.join('\n')}`).catch(() => {});
    })();
    this.lastBatch = run; // tests wait on it
    return { title: `Placing ${p.items.length} ${p.text === 'hedge' ? 'hedges' : 'bets'}`, lines: [`One at a time, about ${Math.ceil((p.items.length * 20) / 60)} min in all. Each result shows in Recent bets and on Telegram, with a summary at the end.`], status: 'started' };
  }
}

/** Favourites for "bet on 5 basketball": priced at least this (shorter pays too little) and at most this (longer isn't a clear favourite). */
const FAV_MIN = 1.2, FAV_MAX = 1.9;
const signed = (x) => `${x >= 0 ? '+' : '-'}${kes(Math.abs(x))}`;
const whenOf = (rec) => (rec.live ? `LIVE ${[rec.period, rec.clock, rec.score].filter(Boolean).join(' ')}`.trim()
  : new Date(rec.start).toLocaleString('en-GB', { timeZone: 'Africa/Nairobi', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' (Kenya time)');

const SPORT_WORDS = { basketball: 'basketball', basket: 'basketball', nba: 'basketball', tennis: 'tennis', football: 'soccer', soccer: 'soccer' };
const SPORT_RE = '(basketball|basket|nba|tennis|football|soccer)';

/** "bet on 5 basketball and 5 tennis for 50" -> { parts: [{ n: 5, sport: 'basketball' }, { n: 5, sport: 'tennis' }], stake: 50 }. */
export function parseBulkCommand(t) {
  const m = /^(?:please )?(?:bet|place(?: a)? bets?)(?: on)? (.+?)(?: (?:for|with|stake|kes|ksh)\.? ?(\d{1,7})(?: ?(?:bob|kes|ksh|each))?)?$/.exec(t);
  if (!m) return null;
  const parts = [];
  for (const seg of m[1].split(/ ?(?:,|&| and |\+) ?/)) {
    const p = new RegExp(`^(\\d{1,2}) ${SPORT_RE}(?: (?:favou?rites?|matches|games|teams))?$`).exec(seg.trim());
    if (!p) return null;
    parts.push({ n: Math.min(Number(p[1]), 20), sport: SPORT_WORDS[p[2]] });
  }
  return parts.length && parts.every((p) => p.n > 0) ? { parts, stake: m[2] ? Number(m[2]) : null } : null;
}

/** "stop" / "stop the bot" / "pause betting" -> 'stop'; "start" / "resume betting" -> 'start'; else null. */
export function parseControlCommand(t) {
  const m = /^(?:please )?(stop|pause|halt|start|resume|unpause)(?: the)?(?: bot| betting| auto ?-?betting| automatic betting| bets| bot betting)?$/.exec(t);
  return m ? (/^(stop|pause|halt)$/.test(m[1]) ? 'stop' : 'start') : null;
}

/**
 * "hedge 5 matches" ->{ count: 5, sports: basketball+tennis }; "hedge basketball" -> { sports: ['basketball'] };
 * "hedge the match between arsenal and real madrid" / "hedge arsenal vs real madrid" / "hedge arsenal" -> { teams }.
 */
export function parseHedgeCommand(t) {
  const m = /^hedge(?: my)?(?: bets?)?(?: on)? ?(.*)$/.exec(t);
  if (!m) return null;
  const rest = m[1].replace(/[.,]+$/, '').trim();
  const n = /^(\d{1,2})(?: (?:matches|games|bets))?$/.exec(rest);
  if (!rest || n) return { count: n ? Number(n[1]) : 5, sports: ['basketball', 'tennis'] };
  const sp = new RegExp(`^(?:all |the |my )?${SPORT_RE}(?: (?:and|&) ${SPORT_RE})?(?: (?:matches|games|bets))?$`).exec(rest);
  if (sp) return { sports: [...new Set([SPORT_WORDS[sp[1]], ...(sp[2] ? [SPORT_WORDS[sp[2]]] : [])])] };
  const g = rest.replace(/^(?:the )?(?:match|game) (?:between |of )?/, '');
  const two = /^(.+?) (?:vs\.?|v|versus|against|and|-) (.+)$/.exec(g);
  return { teams: two ? [two[1].trim(), two[2].trim()] : [g] };
}

const TITLES = { already_hedged: 'Already hedged - not placed', placed: 'Bet placed', dry_run: 'Dry run done - not placed', unknown: 'Not sure it was placed', price_moved: 'Price moved - not placed' };

function explain(r, item) {
  switch (r.status) {
    case 'already_hedged': return ['That bet was hedged a moment ago (another alert or command), so this one was not placed.'];
    case 'placed': return [`Stake ${kes(item.stake)} @ ${r.odds ?? item.pick.odds}${r.betId ? `, ticket ${r.betId}` : ''}.`, ...(r.balanceAfter != null ? [`Balance now ${kes(r.balanceAfter)}.`] : [])];
    case 'dry_run': return [`Everything checked at ${r.odds}; BETIKA_LIVE is off so it was not sent.`];
    case 'unknown': return ['Betika did not confirm it. Check My Bets on Betika before trying again.'];
    case 'price_moved': return [`Betika now offers ${r.odds ?? '?'} (you were shown ${item.pick.odds}). Type the command again for the new price.`];
    case 'insufficient_balance': return [`Betika says the balance${r.balance != null ? ` (${kes(r.balance)})` : ''} is too low.`];
    case 'market_not_found': case 'outcome_not_found':
      return [`The bot couldn't find "${item.pick.market}" / "${item.pick.label}" on Betika's match page, so nothing was placed. Some markets sit on another tab of the page; tell me which one and I'll add it.`];
    case 'not_logged_in': return ['The bot is not logged in to Betika. Run: node bin/ev-bot.js login (with the bot stopped).'];
    default: return [r.message ? String(r.message) : `Betika said: ${r.status}.`];
  }
}

/** The lines of a hedge offer: each game, your bet(s), where it stands, the hedge and what it locks. */
function describeHedges(use) {
  const lines = [];
  use.forEach((p, k) => {
    const b = p.bet, r = p.rec, all = p.bets ?? [b];
    lines.push(`${k + 1}. ${r.home} vs ${r.away} - ${whenOf(r)}`);
    if (p.group) {
      lines.push(`   Your bets: ${all.map((x) => `${pickOfBet(x, r).label} ${kes(x.stake)} @ ${x.odds ?? x.expectedOdds}`).join('; ')} on ${titleCase(p.pick.market)}`);
      const side = (l) => (l === '1' ? r.home : l === '2' ? r.away : l);
      lines.push(`   Now: ${Object.entries(p.before).map(([l, v]) => `${signed(v)} if ${side(l)}`).join(', ')}`);
    } else lines.push(`   Your bet: ${titleCase(p.pick.market)} ${p.pick.label}, ${kes(b.stake)} @ ${b.odds ?? b.expectedOdds}`);
    if (all.some(processing)) lines.push(`   (Betika said "being processed" and never confirmed ${all.length > 1 ? 'some of these bets' : 'this bet'} - check My Bets before hedging)`);
    if (p.pace) lines.push(`   ${p.pace}`);
    if (p.radar) lines.push(`   ${p.radar}`);
    lines.push(`   Hedge: ${titleCase(p.hedge.market)} ${p.hedge.label} @ ${p.hedge.odds}, ${kes(p.size.stake)}`);
    const without = p.group ? Object.values(p.before).map(signed).join(' or ') : `${signed(b.stake * (b.odds ?? b.expectedOdds) - b.stake)} or -${kes(b.stake)}`;
    lines.push(p.kind === 'lock'
      ? `   LOCK +${kes(p.size.locked)} whichever wins (without hedging: ${without})`
      : `   CUT LOSS: ${signed(p.size.locked)} whichever wins (without hedging: ${without})`);
  });
  return lines;
}

/** One position (a bet, or the bets of one market hedged together). */
const posKey = (p) => (p.bets ?? [p.bet]).map((b) => b.key).sort().join('|');
