import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ManualBets, findMatches, parseBetCommand, pickOn } from '../src/manualBet.js';
import { parseMarkets } from '../src/betika/api.js';
import { makeSettings } from '../src/config.js';
import { Store } from '../src/store.js';
import { startDashboard } from '../src/dashboard.js';
import { TelegramChat } from '../src/telegram.js';

const quiet = { info() {}, warn() {}, error() {} };
const NOW = new Date('2026-12-09T12:00:00Z');
const pickOf = (t) => parseBetCommand(t).pick;

test('bet commands: team, pick and stake; questions are not commands', () => {
  const c = parseBetCommand('bet on arsenal over 1.5');
  assert.deepEqual([c.team, c.opponent, c.pick, c.stake, c.sport], ['arsenal', null, { kind: 'total', over: true, line: 1.5 }, null, null]);
  assert.deepEqual([pickOf('Bet on Arsenal under 2.5 goals for 100'), parseBetCommand('Bet on Arsenal under 2.5 goals for 100').stake], [{ kind: 'total', over: false, line: 2.5 }, 100]);
  assert.deepEqual(pickOf('bet arsenal o1.5 kes 50'), { kind: 'total', over: true, line: 1.5 });
  assert.equal(parseBetCommand('bet arsenal o1.5 kes 50').stake, 50);
  assert.equal(parseBetCommand('bet on arsenal over 1.5 200 bob').stake, 200);
  assert.deepEqual(pickOf('bet on arsenal vs chelsea btts'), { kind: 'btts', yes: true });
  assert.equal(parseBetCommand('bet on arsenal vs chelsea btts').opponent, 'chelsea');
  assert.deepEqual(pickOf('bet on arsenal btts no'), { kind: 'btts', yes: false });
  assert.deepEqual(pickOf('bet on arsenal team over 1.5'), { kind: 'team_total', over: true, line: 1.5 });
  assert.deepEqual(pickOf('bet on arsenal win or draw'), { kind: 'dc' });
  assert.deepEqual(pickOf('bet on arsenal draw no bet'), { kind: 'dnb' });
  assert.deepEqual(pickOf('bet on arsenal to draw'), { kind: 'draw' });
  assert.deepEqual(pickOf('bet on arsenal to win for 100'), { kind: 'win' });
  assert.deepEqual(pickOf('bet on arsenal'), { kind: 'win', implicit: true });
  assert.equal(parseBetCommand('bet on lakers over 225.5 nba').sport, 'basketball');
  // "u21" is a team, not "under 21"
  assert.deepEqual(parseBetCommand('bet on arsenal u21 win').team, 'arsenal u21');
  assert.equal(parseBetCommand('why no bets?'), null);
  assert.equal(parseBetCommand('how did my bet on arsenal go'), null);
  assert.equal(parseBetCommand('bet'), null);
});

test('more bet types: score, handicap, combos, ht/ft, goals, team yes/no, corners, cards, halves', () => {
  assert.deepEqual(pickOf('bet on arsenal correct score 2-1'), { kind: 'cs', mine: 2, theirs: 1 });
  assert.deepEqual(pickOf('bet on arsenal 2:0'), { kind: 'cs', mine: 2, theirs: 0 });
  assert.deepEqual(pickOf('bet on arsenal -1'), { kind: 'hcp', n: -1 });
  assert.deepEqual(pickOf('bet on arsenal handicap +2'), { kind: 'hcp', n: 2 });
  assert.deepEqual(pickOf('bet on arsenal win and over 2.5'), { kind: 'res_total', res: 'win', over: true, line: 2.5 });
  assert.deepEqual(pickOf('bet on arsenal win or draw & over 1.5'), { kind: 'res_total', res: 'dc', over: true, line: 1.5 });
  assert.deepEqual(pickOf('bet on arsenal draw and under 2.5'), { kind: 'res_total', res: 'draw', over: false, line: 2.5 });
  assert.deepEqual(pickOf('bet on arsenal win and gg'), { kind: 'res_btts', res: 'win', yes: true });
  assert.deepEqual(pickOf('bet on arsenal win and ng'), { kind: 'res_btts', res: 'win', yes: false });
  assert.deepEqual(pickOf('bet on arsenal ht/ft 1/1'), { kind: 'htft', code: '1/1' });
  assert.deepEqual(pickOf('bet on arsenal halftime fulltime x/1'), { kind: 'htft', code: 'X/1' });
  assert.deepEqual(pickOf('bet on arsenal multigoals 2-3'), { kind: 'multigoals', team: false, range: '2-3' });
  assert.deepEqual(pickOf('bet on arsenal team multigoals 1-2'), { kind: 'multigoals', team: true, range: '1-2' });
  assert.deepEqual(pickOf('bet on arsenal exact goals 2'), { kind: 'exact', team: false, n: '2' });
  assert.deepEqual(pickOf('bet on arsenal clean sheet'), { kind: 'team_yes', market: 'CLEAN SHEET', yes: true });
  assert.deepEqual(pickOf('bet on arsenal to win to nil'), { kind: 'team_yes', market: 'WIN TO NIL', yes: true });
  assert.deepEqual(pickOf('bet on arsenal to score first'), { kind: 'first_goal' });
  assert.deepEqual(pickOf('bet on arsenal corners over 10.5'), { kind: 'corners', over: true, line: 10.5 });
  assert.deepEqual(pickOf('bet on arsenal cards over 3.5'), { kind: 'bookings', over: true, line: 3.5 });
  assert.deepEqual(pickOf('bet on arsenal 1st half over 0.5'), { kind: 'total', over: true, line: 0.5, period: 'h1' });
  assert.deepEqual(pickOf('bet on arsenal second half btts'), { kind: 'btts', yes: true, period: 'h2' });
  assert.deepEqual(pickOf('bet on arsenal ht draw'), { kind: 'draw', period: 'h1' });
  assert.deepEqual(pickOf('bet on memphis 3rd quarter over 55.5'), { kind: 'total', over: true, line: 55.5, period: 'q3' });
  assert.equal(parseBetCommand('bet on arsenal 1st half over 0.5').team, 'arsenal');
});

const btn = (name, label, price) => ({ sub: 0, name, label, price, sbv: '' });
const ARSENAL_BOOK = [
  btn('1X2', '1', 2.1), btn('1X2', 'X', 3.5), btn('1X2', '2', 3.4),
  btn('DOUBLE CHANCE', '1/X', 1.35), btn('DOUBLE CHANCE', 'X/2', 1.7), btn('DOUBLE CHANCE', '1/2', 1.3),
  btn('WHO WILL WIN? (IF DRAW, MONEY BACK)', '1', 1.6), btn('WHO WILL WIN? (IF DRAW, MONEY BACK)', '2', 2.5),
  btn('TOTAL', 'OVER 1.5', 1.25), btn('TOTAL', 'UNDER 1.5', 3.9), btn('TOTAL', 'OVER 2.5', 1.8), btn('TOTAL', 'UNDER 2.5', 2.0),
  btn('BOTH TEAMS TO SCORE (GG/NG)', 'YES', 1.7),
  btn('ARSENAL FC TOTAL', 'OVER 1.5', 2.05), btn('ARSENAL FC TOTAL', 'UNDER 1.5', 1.75), btn('CHELSEA FC TOTAL', 'OVER 1.5', 2.5),
  btn('1ST HALF - TOTAL', 'OVER 0.5', 1.29), btn('1ST HALF - 1X2', 'X', 2.49), btn('2ND HALF - BOTH TEAMS TO SCORE', 'YES', 3.2),
  btn('CORRECT SCORE', '2:1', 9.0), btn('CORRECT SCORE', '1:2', 15.0),
  btn('HANDICAP (1X2)', '1 (0:1)', 4.0), btn('HANDICAP (1X2)', '2 (0:1)', 1.67), btn('HANDICAP (1X2)', '1 (2:0)', 1.1), btn('HANDICAP (1X2)', '2 (1:0)', 6.5),
  btn('1X2 & TOTAL', '1 & OVER 2.5', 2.95), btn('1X2 & TOTAL', 'X & UNDER 2.5', 5.6), btn('1X2 & BOTH TEAMS TO SCORE', '1 & YES', 3.65), btn('1X2 & BOTH TEAMS TO SCORE', '1 & NO', 4.8),
  btn('DOUBLE CHANCE & TOTAL', '1/X & OVER 1.5', 1.64), btn('HALFTIME/FULLTIME', '1/1', 3.45),
  btn('MULTIGOALS', '2-3', 2.2), btn('ARSENAL FC MULTIGOALS', '1-2', 1.52), btn('EXACT GOALS', '2', 4.1),
  btn('ARSENAL FC CLEAN SHEET', 'YES', 3.85), btn('ARSENAL FC WIN TO NIL', 'YES', 4.6), btn('1ST GOAL', '1', 1.84), btn('1ST GOAL', '2', 2.15),
  btn('TOTAL CORNERS', 'OVER 10.5', 2.31), btn('TOTAL BOOKINGS (YELLOW CARD, RED CARD)', 'OVER 3.5', 1.9),
  btn('ANYTIME GOALSCORER', 'SAKA, BUKAYO', 2.6), btn('ANYTIME GOALSCORER', 'PALMER, COLE', 2.9), btn('1ST GOALSCORER', 'SAKA, BUKAYO', 6.0),
  btn('1ST BOOKING', '1', 2.13), btn('1ST BOOKING', '2', 1.7),
];
const arsenal = {
  sport: 'soccer', parentMatchId: '111', home: 'Arsenal FC', away: 'Chelsea FC', start: new Date('2026-12-10T17:30:00Z'), competition: 'Premier League',
};
const otherArsenal = { ...arsenal, parentMatchId: '222', home: 'Arsenal Tula', away: 'Spartak', start: new Date('2026-12-09T15:00:00Z') };
const women = { ...arsenal, parentMatchId: '333', home: 'Arsenal (W)', away: 'Chelsea (W)' };
const started = { ...arsenal, parentMatchId: '444', home: 'Arsenal', away: 'Everton', start: new Date('2026-12-09T11:00:00Z') };

test('finding the game: the clearest name first, never women/youth, never a started game from the pre-game list', () => {
  const found = findMatches(parseBetCommand('bet on arsenal over 1.5'), [otherArsenal, women, started, arsenal], NOW);
  assert.deepEqual(found.map((f) => f.rec.parentMatchId), ['111', '222']);
  assert.equal(found[0].side, '1');
  // the opponent narrows it down; the team may be the away side
  const away = findMatches(parseBetCommand('bet on chelsea vs arsenal to win'), [arsenal, otherArsenal], NOW);
  assert.deepEqual(away.map((f) => [f.rec.parentMatchId, f.side]), [['111', '2']]);
  // a live game comes from the live feed
  const live = { ...started, live: true, liveMatchId: '9' };
  assert.deepEqual(findMatches(parseBetCommand('bet on arsenal over 2.5'), [live], NOW).map((f) => f.rec.parentMatchId), ['444']);
});

test('picks map to the market and button the bot clicks on Betika', () => {
  const p = (cmd, side = '1') => pickOn(arsenal, pickOf(cmd), side, ARSENAL_BOOK);
  const ml = (cmd, side) => { const r = p(cmd, side); return r.error ?? `${r.market} | ${r.label} | ${r.odds}`; };
  assert.deepEqual(p('bet on arsenal over 1.5'), { market: 'TOTAL', label: 'OVER 1.5', odds: 1.25, text: 'Over 1.5 (match total)', gradeMarket: 'total' });
  assert.equal(ml('bet on arsenal under 2.5'), 'TOTAL | UNDER 2.5 | 2');
  assert.equal(ml('bet on arsenal to win'), '1X2 | 1 | 2.1');
  assert.equal(ml('bet on chelsea to win', '2'), '1X2 | 2 | 3.4');
  assert.equal(ml('bet on arsenal draw'), '1X2 | X | 3.5');
  assert.equal(ml('bet on chelsea win or draw', '2'), 'DOUBLE CHANCE | X/2 | 1.7');
  assert.equal(ml('bet on arsenal dnb'), 'WHO WILL WIN? (IF DRAW, MONEY BACK) | 1 | 1.6');
  assert.equal(ml('bet on arsenal btts'), 'BOTH TEAMS TO SCORE (GG/NG) | YES | 1.7');
  assert.equal(ml('bet on arsenal team over 1.5'), 'ARSENAL FC TOTAL | OVER 1.5 | 2.05');
  assert.equal(ml('bet on chelsea team over 1.5', '2'), 'CHELSEA FC TOTAL | OVER 1.5 | 2.5');
  // the score is from the named team's side; Betika writes it home:away
  assert.equal(ml('bet on arsenal correct score 2-1'), 'CORRECT SCORE | 2:1 | 9');
  assert.equal(ml('bet on chelsea correct score 2-1', '2'), 'CORRECT SCORE | 1:2 | 15');
  assert.equal(p('bet on chelsea correct score 2-1', '2').text, 'Correct score Arsenal FC 1-2 Chelsea FC');
  // 3-way handicap: -1 = the team starts a goal behind
  assert.equal(ml('bet on arsenal -1'), 'HANDICAP (1X2) | 1 (0:1) | 4');
  assert.equal(ml('bet on arsenal +2'), 'HANDICAP (1X2) | 1 (2:0) | 1.1');
  assert.equal(ml('bet on chelsea +1', '2'), 'HANDICAP (1X2) | 2 (0:1) | 1.67');
  assert.equal(ml('bet on chelsea -1', '2'), 'HANDICAP (1X2) | 2 (1:0) | 6.5');
  assert.equal(ml('bet on arsenal win and over 2.5'), '1X2 & TOTAL | 1 & OVER 2.5 | 2.95');
  assert.equal(ml('bet on arsenal draw and under 2.5'), '1X2 & TOTAL | X & UNDER 2.5 | 5.6');
  assert.equal(ml('bet on arsenal win and gg'), '1X2 & BOTH TEAMS TO SCORE | 1 & YES | 3.65');
  assert.equal(ml('bet on arsenal win and ng'), '1X2 & BOTH TEAMS TO SCORE | 1 & NO | 4.8');
  assert.equal(ml('bet on arsenal win or draw and over 1.5'), 'DOUBLE CHANCE & TOTAL | 1/X & OVER 1.5 | 1.64');
  assert.equal(ml('bet on arsenal htft 1/1'), 'HALFTIME/FULLTIME | 1/1 | 3.45');
  assert.equal(ml('bet on arsenal multigoals 2-3'), 'MULTIGOALS | 2-3 | 2.2');
  assert.equal(ml('bet on arsenal team multigoals 1-2'), 'ARSENAL FC MULTIGOALS | 1-2 | 1.52');
  assert.equal(ml('bet on arsenal exact goals 2'), 'EXACT GOALS | 2 | 4.1');
  assert.equal(ml('bet on arsenal clean sheet'), 'ARSENAL FC CLEAN SHEET | YES | 3.85');
  assert.equal(ml('bet on arsenal to win to nil'), 'ARSENAL FC WIN TO NIL | YES | 4.6');
  assert.equal(ml('bet on chelsea to score first', '2'), '1ST GOAL | 2 | 2.15');
  assert.equal(ml('bet on arsenal corners over 10.5'), 'TOTAL CORNERS | OVER 10.5 | 2.31');
  assert.equal(ml('bet on arsenal cards over 3.5'), 'TOTAL BOOKINGS (YELLOW CARD, RED CARD) | OVER 3.5 | 1.9');
  assert.equal(ml('bet on arsenal 1st half over 0.5'), '1ST HALF - TOTAL | OVER 0.5 | 1.29');
  assert.equal(ml('bet on arsenal ht draw'), '1ST HALF - 1X2 | X | 2.49');
  assert.equal(ml('bet on arsenal 2nd half btts'), '2ND HALF - BOTH TEAMS TO SCORE | YES | 3.2');
  // not on offer: say what is
  assert.match(ml('bet on arsenal over 3.5'), /no 3.5 line for Total\. Lines on offer: 1.5, 2.5/);
  assert.match(ml('bet on arsenal btts no'), /Both Teams To Score \(Gg\/Ng\) market has no "NO" button/);
  assert.match(ml('bet on arsenal correct score 5-0'), /has no "5:0" button.*2:1/);
  assert.match(ml('bet on arsenal 2nd half over 0.5'), /no 2nd Half - Total prices/);
  assert.match(ml('bet on arsenal +0'), /whole number/);
});

test('anything else on the page: free text matched against Betika\'s own words', () => {
  const p = (phrase, side = '1', period) => pickOn(arsenal, { kind: 'free', phrase, ...(period ? { period } : {}) }, side, ARSENAL_BOOK);
  const ml = (...a) => { const r = p(...a); return r.error ?? `${r.market} | ${r.label} | ${r.odds}`; };
  assert.equal(ml('saka to score'), 'ANYTIME GOALSCORER | SAKA, BUKAYO | 2.6');
  assert.equal(ml('saka to score first'), '1ST GOALSCORER | SAKA, BUKAYO | 6');
  assert.equal(ml('palmer anytime'), 'ANYTIME GOALSCORER | PALMER, COLE | 2.9');
  // the named team's button first
  assert.equal(ml('1st booking'), '1ST BOOKING | 1 | 2.13');
  assert.equal(ml('1st booking', '2'), '1ST BOOKING | 2 | 1.7');
  assert.equal(ml('first booking chelsea'), '1ST BOOKING | 2 | 1.7');
  // two equally good fits: ask which
  assert.match(ml('goalscorer'), /fits more than one bet.*Saka.*Palmer|fits more than one bet/);
  assert.match(ml('total offsides over 2.5'), /couldn't find "total offsides over 2.5"/);
});

const BOOKS = { 111: ARSENAL_BOOK, 222: [btn('1X2', '1', 1.9), btn('TOTAL', 'OVER 1.5', 1.3)] };

function setup({ live = true, today = [], balance = null, placeBet } = {}) {
  const s = makeSettings({ betikaLive: live, betikaMinStake: 10, betikaFixedStake: 0, betikaMaxBetsPerDay: 5, betikaDailyStakeLimit: 500 });
  const store = new Store(':memory:');
  store.data.bets = today;
  if (balance != null) store.data.balance = { amount: balance, at: NOW.toISOString() };
  const placed = [];
  const client = { placeBet: placeBet ?? (async (b) => { placed.push(b); return b.live ? { status: 'placed', betId: 'TK1234', odds: b.minOdds, balanceAfter: 900 } : { status: 'dry_run', odds: b.minOdds }; }) };
  const feed = {
    matches: async (sp) => (sp === 'soccer' ? [arsenal, otherArsenal] : sp === 'basketball' ? [memphis] : []), liveMatches: async () => [],
    matchMarkets: async (rec) => BOOKS[rec.parentMatchId] ?? MEMPHIS_BOOK,
  };
  const notes = [];
  const bets = new ManualBets({ s, store, client, feed, log: quiet, clock: () => NOW, notify: async (t) => notes.push(t) });
  return { s, store, bets, placed, notes };
}

test('free-text picks and extra words after the team name, end to end', async () => {
  const t = setup();
  let r = await t.bets.preview('bet on arsenal saka to score for 50');
  assert.equal(r.lines[1], 'Anytime Goalscorer: SAKA, BUKAYO @ 2.6');
  assert.equal(r.lines[2], 'On Betika: Anytime Goalscorer -> SAKA, BUKAYO');
  assert.match(r.lines[0], /^Arsenal FC vs Chelsea FC/);
  // "to score first" is known wording, but "arsenal saka" isn't a team: Saka to score first, not Arsenal
  r = await t.bets.preview('bet on arsenal saka to score first');
  assert.equal(r.lines[1], '1st Goalscorer: SAKA, BUKAYO @ 6');
  // a plain team name is still "to win"
  r = await t.bets.preview('bet on arsenal tula');
  assert.match(r.lines[0], /^Arsenal Tula vs Spartak/);
  assert.equal(r.lines[1], 'Arsenal Tula to win @ 1.9');
  r = await t.bets.preview('bet on arsenal vs chelsea 1st booking');
  assert.equal(r.lines[1], '1st Booking: 1 @ 2.13');
  assert.equal(t.placed.length, 0);
});

test('Betika match page markets: open buttons only', () => {
  const book = parseMarkets([
    { sub_type_id: 45, name: 'CORRECT  SCORE', odds: [{ display: '2:1', odd_value: '9.00' }, { display: '9:9', odd_value: '0.00' }] },
    { sub_type_id: 41, name: 'CORRECT SCORE [2:0]', market_active: '1', odds: [{ display: '3:0', odd_value: '3.65', odd_active: '1' }, { display: '4:0', odd_value: '13', odd_active: '0' }] },
    { sub_type_id: 18, name: 'TOTAL', market_active: '0', odds: [{ display: 'OVER 2.5', odd_value: '1.5', odd_active: '1' }] },
  ]);
  assert.deepEqual(book.map((e) => `${e.name}|${e.label}|${e.price}`), ['CORRECT SCORE|2:1|9', 'CORRECT SCORE [2:0]|3:0|3.65']);
  // in play Betika adds the current score to the name: still found
  const live = { ...arsenal, live: true, liveMatchId: '9' };
  assert.equal(pickOn(live, { kind: 'cs', mine: 3, theirs: 0 }, '1', book).market, 'CORRECT SCORE [2:0]');
});
test('a bet command is shown first and placed only when confirmed, once, with the shown price as the floor', async () => {
  const { store, bets, placed, notes } = setup();
  const r = await bets.preview('bet on arsenal over 1.5 for 100');
  assert.equal(r.title, 'Place this bet?');
  assert.match(r.lines[0], /^Arsenal FC vs Chelsea FC - .*Kenya time/);
  assert.equal(r.lines[1], 'Over 1.5 (match total) @ 1.25');
  assert.match(r.lines.join(' '), /REAL bet/);
  assert.match(r.lines.join(' '), /Also found: Arsenal Tula vs Spartak/);
  assert.equal(placed.length, 0); // nothing placed by looking
  assert.ok(/^[0-9a-f]{32}$/.test(r.confirm));

  const done = await bets.confirm(r.confirm);
  assert.equal(done.title, 'Bet placed');
  assert.deepEqual(placed, [{ parentMatchId: '111', market: 'TOTAL', label: 'OVER 1.5', minOdds: 1.23, minEffectiveOdds: 0, stake: 100, live: true }]);
  const b = store.data.bets.at(-1);
  assert.equal(b.manual, true);
  assert.equal(b.status, 'placed');
  assert.equal(b.stake, 100);
  assert.equal(b.grade.eventId, null); // settled from Betika's My Bets, not the score feed
  assert.equal(store.data.balance.amount, 900);
  assert.match(notes[0], /PLACED ticket TK1234 \(your command\)/);
  // the same confirmation can't place it twice
  assert.equal((await bets.confirm(r.confirm)).status, 'expired');
  assert.equal(placed.length, 1);
});

test('bet commands: dry run when BETIKA_LIVE is off; limits, balance and expiry are checked', async () => {
  let t = setup({ live: false });
  let r = await t.bets.preview('bet on arsenal to win for 50');
  assert.equal(r.title, 'Dry run - place this bet?');
  assert.equal((await t.bets.confirm(r.confirm)).status, 'dry_run');
  assert.equal(t.placed[0].live, false);

  // daily stake limit 500, 450 already staked today
  t = setup({ today: [{ at: NOW.toISOString(), live: true, status: 'placed', stake: 450 }] });
  r = await t.bets.preview('bet on arsenal to win for 100');
  assert.equal(r.title, 'Bet not placed');
  assert.match(r.lines[0], /over the KES 500 limit/);

  t = setup({ balance: 40 });
  assert.match((await t.bets.preview('bet on arsenal to win for 100')).lines[0], /balance is KES 40/);
  assert.match((await t.bets.preview('bet on arsenal to win for 5')).lines[0], /at least KES 10/);

  // the price shown is good for 2 minutes
  t = setup();
  let clock = NOW;
  t.bets.clock = () => clock;
  r = await t.bets.preview('bet on arsenal to win for 50');
  clock = new Date(+NOW + 3 * 60_000);
  assert.equal((await t.bets.confirm(r.confirm)).status, 'expired');
  assert.equal(t.placed.length, 0);

  // unknown team / no line / dashboard-only mode
  t = setup();
  assert.match((await t.bets.preview('bet on barcelona over 1.5')).title, /No game found/);
  assert.match((await t.bets.preview('bet on arsenal vs chelsea over 4.5')).lines[1], /no 4.5 line/);
  const off = new ManualBets({ s: t.s, store: t.store, client: null, feed: null, log: quiet });
  assert.match((await off.preview('bet on arsenal over 1.5')).lines[0], /scan mode|scanning/);
  assert.equal(await off.preview('why no bets'), null);
});

test('a moved price or a Betika error is reported, recorded and not retried', async () => {
  const t = setup({ placeBet: async () => ({ status: 'price_moved', odds: 1.2, minOdds: 1.25 }) });
  const r = await t.bets.preview('bet on arsenal over 1.5 for 100');
  const done = await t.bets.confirm(r.confirm);
  assert.equal(done.title, 'Price moved - not placed');
  assert.match(done.lines[1], /now offers 1.2/);
  assert.equal(t.store.data.bets.at(-1).status, 'price_moved');

  const crash = setup({ placeBet: async () => { throw new Error('browser gone'); } });
  const r2 = await crash.bets.preview('bet on arsenal over 1.5 for 100');
  const d2 = await crash.bets.confirm(r2.confirm);
  assert.equal(d2.status, 'error');
  assert.match(crash.notes[0], /ERROR/);
});

test('dashboard: a bet command shows Place bet; POST /api/bet places it; plain questions still go to the assistant', async () => {
  const t = setup();
  const srv = startDashboard({ store: t.store, s: t.s, port: 0, log: quiet, host: '127.0.0.1', key: '', bets: t.bets });
  await new Promise((r) => srv.on('listening', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const pv = await (await fetch(`${base}/api/ask?q=${encodeURIComponent('bet on arsenal over 1.5 for 100')}`)).json();
    assert.ok(pv.confirm);
    const q = await (await fetch(`${base}/api/ask?q=help`)).json();
    assert.equal(q.title, 'Ask me about the bot');
    // a form post (what another website could send) is refused
    const form = await fetch(`${base}/api/bet`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `confirm=${pv.confirm}` });
    assert.equal(form.status, 405);
    assert.equal(t.placed.length, 0);
    const res = await fetch(`${base}/api/bet`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: pv.confirm }) });
    assert.equal((await res.json()).title, 'Bet placed');
    assert.equal(t.placed.length, 1);
    const bad = await fetch(`${base}/api/bet`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: 'nope' }) });
    assert.equal((await bad.json()).status, 'expired');
  } finally {
    srv.close();
  }
});

test('telegram: a bet command waits for YES; NO cancels; other messages are questions', async () => {
  const t = setup();
  const sent = [];
  const fetchImpl = async (_u, o) => { sent.push(JSON.parse(o.body)); return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) }; };
  const s = { ...t.s, telegramBotToken: 'x', telegramChatId: '42' };
  const tg = new TelegramChat({ s, accounts: [{ name: 'main', store: t.store, s }], state: { mode: {} }, log: quiet, fetchImpl, clock: () => NOW, bets: t.bets });
  const msg = (text) => tg.handle({ text, chat: { id: 42 } });
  await msg('bet on arsenal over 1.5 for 100');
  assert.match(sent.at(-1).text, /Place this bet\?[\s\S]*Reply YES/);
  assert.equal(t.placed.length, 0);
  await msg('no');
  assert.match(sent.at(-1).text, /Cancelled/);
  await msg('yes'); // nothing waiting: just a question for the assistant
  assert.equal(t.placed.length, 0);
  await msg('bet on arsenal over 1.5 for 100');
  await msg('YES');
  assert.equal(t.placed.length, 1);
  assert.match(sent.at(-1).text, /^Bet placed/);
  // another chat can't place bets
  await tg.handle({ text: 'bet on arsenal over 1.5', chat: { id: 7 } });
  await tg.handle({ text: 'yes', chat: { id: 7 } });
  assert.equal(t.placed.length, 1);
});

test('the Betika browser does one job at a time: a typed bet waits for the scan bet in progress', async () => {
  const { BetikaClient } = await import('../src/betika/client.js');
  const c = new BetikaClient({ log: quiet });
  const order = [];
  c._placeBet = async (b) => { order.push(`start ${b.n}`); await new Promise((r) => setTimeout(r, 20)); order.push(`end ${b.n}`); if (b.n === 1) throw new Error('boom'); return { status: 'placed' }; };
  c._readBalance = async () => { order.push('balance'); return 100; };
  const results = await Promise.allSettled([c.placeBet({ n: 1 }), c.placeBet({ n: 2 }), c.readBalance()]);
  assert.deepEqual(order, ['start 1', 'end 1', 'start 2', 'end 2', 'balance']);
  assert.deepEqual(results.map((r) => r.status), ['rejected', 'fulfilled', 'fulfilled']); // one failure doesn't block the next
});

const memphis = { sport: 'basketball', parentMatchId: '555', home: 'Memphis', away: 'San Antonio', start: new Date('2026-12-10T02:30:00Z'), competition: 'NBA' };
const MEMPHIS_BOOK = [
  btn('WINNER (INCL. OVERTIME)', '1', 1.9), btn('WINNER (INCL. OVERTIME)', '2', 1.9), btn('1X2', 'X', 15),
  btn('TOTAL (INCL. OVERTIME)', 'OVER 215.5', 1.87), btn('TOTAL (INCL. OVERTIME)', 'UNDER 215.5', 1.87),
  btn('MEMPHIS TOTAL (INCL. OVERTIME)', 'OVER 105.5', 1.85),
  btn('1ST HALF - TOTAL', 'UNDER 110.5', 1.85),
  btn('1ST HALF - MEMPHIS TOTAL', 'OVER 55.5', 1.8), btn('1ST HALF - MEMPHIS TOTAL', 'UNDER 55.5', 1.9),
  btn('1ST HALF - SAN ANTONIO TOTAL', 'OVER 58.5', 1.85),
  btn('1ST QUARTER - TOTAL', 'OVER 55.5', 1.83), btn('1ST QUARTER - TOTAL', 'UNDER 55.5', 1.87),
  btn('1ST QUARTER - LAST POINT', '1', 2.01), btn('1ST QUARTER - LAST POINT', '2', 1.81),
];

test('basketball: full game, halves and quarters', () => {
  assert.deepEqual(pickOf('bet on memphis 1st quarter under 55.5'), { kind: 'total', over: false, line: 55.5, period: 'q1' });
  assert.deepEqual(pickOf('bet on memphis first half team under 55.5 for 50'), { kind: 'team_total', over: false, line: 55.5, period: 'h1' });
  assert.equal(pickOf('bet on memphis q1 over 55.5').period, 'q1');
  assert.equal(pickOf('bet on memphis 1h over 110.5').period, 'h1');
  assert.equal(parseBetCommand('bet on memphis 1st half team under 55.5').team, 'memphis');
  const p = (cmd, side = '1') => pickOn(memphis, pickOf(cmd), side, MEMPHIS_BOOK);
  const ml = (cmd, side) => { const r = p(cmd, side); return r.error ?? `${r.market} | ${r.label} | ${r.odds}`; };
  assert.equal(ml('bet on memphis to win'), 'WINNER (INCL. OVERTIME) | 1 | 1.9');
  assert.equal(ml('bet on memphis over 215.5'), 'TOTAL (INCL. OVERTIME) | OVER 215.5 | 1.87');
  assert.equal(ml('bet on memphis team over 105.5'), 'MEMPHIS TOTAL (INCL. OVERTIME) | OVER 105.5 | 1.85');
  assert.deepEqual(p('bet on memphis 1st quarter under 55.5'), { market: '1ST QUARTER - TOTAL', label: 'UNDER 55.5', odds: 1.87, text: 'Under 55.5 (match total) (1st quarter)', gradeMarket: 'total' });
  assert.equal(ml('bet on memphis 1st half team under 55.5'), '1ST HALF - MEMPHIS TOTAL | UNDER 55.5 | 1.9');
  assert.equal(ml('bet on san antonio 1st half team over 58.5', '2'), '1ST HALF - SAN ANTONIO TOTAL | OVER 58.5 | 1.85');
  assert.equal(ml('bet on memphis 1st half under 110.5'), '1ST HALF - TOTAL | UNDER 110.5 | 1.85');
  // the full-game line isn't 55.5: say where 55.5 is
  const e = ml('bet on memphis under 55.5');
  assert.match(e, /no 55.5 line for Total \(Incl\. Overtime\)\. Lines on offer: 215.5\./);
  assert.match(e, /55.5 is on: 1st Half - Memphis Total; 1st Quarter - Total/);
  // anything else, in Betika's words
  assert.equal(pickOn(memphis, { kind: 'free', phrase: 'last point', period: 'q1' }, '1', MEMPHIS_BOOK).label, '1');
  assert.equal(pickOn(memphis, { kind: 'free', phrase: 'last point', period: 'q1' }, '2', MEMPHIS_BOOK).label, '2');
});
