import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gameOf, hedgeSize, openBets, oppositeOf, paceNote, pickOfBet, planHedge, sportOf } from '../src/hedge.js';
import { ManualBets, parseBulkCommand, parseHedgeCommand } from '../src/manualBet.js';
import { makeSettings } from '../src/config.js';
import { Store } from '../src/store.js';

const quiet = { info() {}, warn() {}, error() {} };
const NOW = new Date('2026-12-09T03:00:00Z');
const btn = (name, label, price) => ({ sub: 0, name, label, price, sbv: '' });

test('the other side of a bet', () => {
  assert.deepEqual(oppositeOf('1st Quarter - Total', 'Under 55.5'), [{ market: '1ST QUARTER - TOTAL', label: 'OVER 55.5' }]);
  assert.deepEqual(oppositeOf('WINNER (INCL. OVERTIME)', '1'), [{ market: 'WINNER (INCL. OVERTIME)', label: '2' }]);
  assert.deepEqual(oppositeOf('Winner', '2'), [{ market: 'WINNER', label: '1' }]);
  assert.deepEqual(oppositeOf('1x2', '1'), [{ market: 'DOUBLE CHANCE', label: 'X/2' }]);
  assert.deepEqual(oppositeOf('1ST HALF - 1X2', 'X'), [{ market: '1ST HALF - DOUBLE CHANCE', label: '1/2' }]);
  assert.deepEqual(oppositeOf('Double Chance', '1/X'), [{ market: '1X2', label: '2' }]);
  assert.deepEqual(oppositeOf('BOTH TEAMS TO SCORE (GG/NG)', 'YES'), [{ market: 'BOTH TEAMS TO SCORE (GG/NG)', label: 'NO' }]);
  assert.equal(oppositeOf('CORRECT SCORE', '2:1'), null);
});

test('hedge size pays the same either way: a profit when the price moved your way, a smaller loss when it moved against you', () => {
  // KES 100 on Memphis @ 3.00; now San Antonio is 3.00 too -> hedge 100, +100 either way
  let h = hedgeSize({ stake: 100, odds: 3, hedgeOdds: 3 });
  assert.deepEqual([h.stake, h.ifBet, h.ifHedge, h.locked], [100, 100, 100, 100]);
  // KES 40 on Under 55.5 @ 1.84; the quarter is running hot and Over is 1.20 -> cut the loss
  h = hedgeSize({ stake: 40, odds: 1.84, hedgeOdds: 1.2 });
  assert.equal(h.stake, 61);
  assert.ok(h.locked < 0 && h.locked > -40);
  assert.ok(Math.abs(h.ifBet - h.ifHedge) < 2); // the same within a shilling of rounding
  // tax on winnings counts on both sides
  h = hedgeSize({ stake: 100, odds: 3, hedgeOdds: 3, tax: 0.2 });
  assert.equal(h.locked, 60);
  // never below Betika's minimum stake
  assert.equal(hedgeSize({ stake: 10, odds: 1.5, hedgeOdds: 20, minStake: 10 }).stake, 10);
});

const memphisLive = { sport: 'basketball', parentMatchId: '555', liveMatchId: '9', live: true, home: 'Memphis', away: 'San Antonio',
  competition: 'NBA', start: new Date('2026-12-09T02:30:00Z'), clock: '09:30', period: '1st quarter', score: '30:22' };

test('pace: points so far and where they are heading by the end of the bet\'s quarter, half or game', () => {
  assert.equal(paceNote(memphisLive, '1ST QUARTER - TOTAL', 'UNDER 55.5'), '52 pts after 9.5 of 12 min - on pace for 66, line 55.5');
  assert.equal(paceNote(memphisLive, '1ST HALF - MEMPHIS TOTAL', 'UNDER 55.5'), 'Memphis has 30 pts after 9.5 of 24 min - on pace for 76, line 55.5');
  assert.equal(paceNote({ ...memphisLive, competition: 'Euroleague' }, 'TOTAL (INCL. OVERTIME)', 'OVER 160.5'), '52 pts after 9.5 of 40 min - on pace for 219, line 160.5');
  assert.equal(paceNote({ ...memphisLive, clock: '13:00' }, '1ST QUARTER - TOTAL', 'UNDER 55.5'), null); // quarter over
  assert.equal(paceNote({ ...memphisLive, live: false }, '1ST QUARTER - TOTAL', 'UNDER 55.5'), null);
});

const bet = (o) => ({ key: `k${Math.random()}`, at: '2026-12-09T02:00:00Z', live: true, status: 'placed', stake: 40, odds: 1.84,
  matchup: 'Memphis vs San Antonio', selection: 'Under 55.5 (1st quarter)',
  betika: { sport: 'basketball', parentMatchId: '555', market: '1ST QUARTER - TOTAL', label: 'UNDER 55.5' },
  grade: { sport: 'basketball_manual', commenceTime: '2026-12-09T02:30:00Z', homeTeam: 'Memphis', awayTeam: 'San Antonio', winningsTax: 0 }, ...o });

test('open bets, their game and their Betika button (also for bets placed before buttons were stored)', () => {
  const settled = bet({ betikaStatus: 'won' }), hedged = bet({ hedgedBy: 'x' }), dry = bet({ live: false }), old = bet({ grade: { ...bet().grade, commenceTime: '2026-12-08T10:00:00Z' } });
  const ok = bet();
  assert.deepEqual(openBets([settled, hedged, dry, old, ok], NOW), [ok]);
  assert.equal(sportOf(ok), 'basketball');
  assert.equal(sportOf({ grade: { sport: 'tennis_atp_paris' } }), 'tennis');
  assert.equal(gameOf(ok, [{ ...memphisLive, live: false }, memphisLive]).live, true);
  // an older scan bet: found by team names, button worked out from the grade (Betika lists the teams the other way round)
  const scan = { grade: { sport: 'basketball_nba', homeTeam: 'San Antonio Spurs', awayTeam: 'Memphis Grizzlies', market: 'h2h', outcome: 'Memphis Grizzlies' } };
  const rec = gameOf(scan, [memphisLive]);
  assert.equal(rec?.parentMatchId, '555');
  assert.deepEqual(pickOfBet(scan, rec), { market: 'Winner (Incl. Overtime)', label: '1' });
  assert.deepEqual(pickOfBet({ grade: { ...scan.grade, market: 'totals_q1', outcome: 'Over', point: 55.5 } }, rec), { market: '1st Quarter - Total', label: 'Over 55.5' });
});

const LIVE_BOOK = [btn('1ST QUARTER - TOTAL', 'OVER 55.5', 1.2), btn('1ST QUARTER - TOTAL', 'UNDER 55.5', 4.2), btn('WINNER (INCL. OVERTIME)', '1', 1.6), btn('WINNER (INCL. OVERTIME)', '2', 2.4)];

test('a hedge plan: cut when behind, lock when ahead, a reason when there is no other side', () => {
  let p = planHedge(bet(), memphisLive, LIVE_BOOK);
  assert.equal(p.kind, 'cut');
  assert.deepEqual(p.hedge, { market: '1ST QUARTER - TOTAL', label: 'OVER 55.5', odds: 1.2 });
  assert.match(p.pace, /on pace for 66/);
  // KES 40 on San Antonio @ 3.50, now 2.40 the other way... and Memphis @ 1.60: locks a profit
  p = planHedge(bet({ odds: 3.5, betika: { sport: 'basketball', parentMatchId: '555', market: 'WINNER (INCL. OVERTIME)', label: '2' } }), memphisLive, LIVE_BOOK);
  assert.equal(p.kind, 'lock');
  assert.equal(p.hedge.label, '1');
  assert.equal(p.size.stake, 88);
  assert.ok(p.size.locked > 0);
  p = planHedge(bet({ betika: { ...bet().betika, label: 'UNDER 60.5' } }), memphisLive, LIVE_BOOK);
  assert.match(p.reason, /no "OVER 60.5" right now \(it has OVER 55.5, UNDER 55.5\)/);
});

test('commands: bulk favourites and hedges', () => {
  assert.deepEqual(parseBulkCommand('bet on 5 basketball and 5 tennis'), { parts: [{ n: 5, sport: 'basketball' }, { n: 5, sport: 'tennis' }], stake: null });
  assert.deepEqual(parseBulkCommand('bet on 3 nba games for 50'), { parts: [{ n: 3, sport: 'basketball' }], stake: 50 });
  assert.equal(parseBulkCommand('bet on arsenal over 1.5'), null);
  assert.equal(parseBulkCommand('bet on arsenal 2-1'), null);
  assert.deepEqual(parseHedgeCommand('hedge 5 matches'), { count: 5, sports: ['basketball', 'tennis'] });
  assert.deepEqual(parseHedgeCommand('hedge'), { count: 5, sports: ['basketball', 'tennis'] });
  assert.deepEqual(parseHedgeCommand('hedge basketball'), { sports: ['basketball'] });
  assert.deepEqual(parseHedgeCommand('hedge basketball and tennis'), { sports: ['basketball', 'tennis'] });
  assert.deepEqual(parseHedgeCommand('hedge the match between arsenal and real madrid'), { teams: ['arsenal', 'real madrid'] });
  assert.deepEqual(parseHedgeCommand('hedge arsenal vs real madrid'), { teams: ['arsenal', 'real madrid'] });
  assert.deepEqual(parseHedgeCommand('hedge memphis'), { teams: ['memphis'] });
  assert.equal(parseHedgeCommand('how do I hedge'), null);
});

function setup({ bets = [], live = true } = {}) {
  const s = makeSettings({ betikaLive: live, betikaMinStake: 10, betikaFixedStake: 0, betikaMaxBetsPerDay: 50, betikaDailyStakeLimit: 5000 });
  const store = new Store(':memory:');
  store.data.bets = bets;
  const placed = [], notes = [];
  const client = { placeBet: async (b) => { placed.push(b); return b.live ? { status: 'placed', betId: `T${placed.length}`, odds: b.minOdds } : { status: 'dry_run', odds: b.minOdds }; } };
  const up = (id, home, away, winner, hrs) => ({ sport: 'basketball', parentMatchId: id, home, away, winner, start: new Date(+NOW + hrs * 3600_000), competition: 'NBA' });
  const ten = (id, home, away, winner, hrs) => ({ ...up(id, home, away, winner, hrs), sport: 'tennis', competition: 'ATP' });
  const feed = {
    matches: async (sp) => (sp === 'basketball'
      ? [up('1', 'A', 'B', [1.3, 3.5], 2), up('2', 'C', 'D', [2.6, 1.5], 3), up('3', 'E', 'F', [1.05, 12], 1), up('4', 'G', 'H', [1.9, 1.9], 4), up('5', 'I', 'J', [1.25, 4], 30), up('555', 'Memphis', 'San Antonio', [1.5, 2.6], -1)]
      : sp === 'tennis' ? [ten('7', 'Alcaraz, Carlos', 'Sinner, Jannik', [1.7, 2.1], 5), ten('8', 'Doe, John', 'Roe, Rick', [3.2, 1.33], 6)] : []),
    liveMatches: async (sp) => (sp === 'basketball' ? [memphisLive] : []),
    matchMarkets: async () => LIVE_BOOK,
  };
  const mb = new ManualBets({ s, store, client, feed, log: quiet, clock: () => NOW, notify: async (t) => notes.push(t) });
  return { mb, store, placed, notes };
}

test('bet on N favourites: the shortest favourites 1.2-1.9 in the next 24 h, shown first, placed one at a time when confirmed', async () => {
  const t = setup();
  const r = await t.mb.preview('bet on 3 basketball and 1 tennis for 20');
  assert.equal(r.title, 'Place 4 favourites to win?');
  assert.deepEqual(r.lines.slice(0, 4).map((l) => l.replace(/ - .*/, '')), ['1. A to win @ 1.3', '2. D to win @ 1.5', '3. G to win @ 1.9', '4. Roe, Rick to win @ 1.33']);
  assert.match(r.lines.join(' '), /only 3 of 3|KES 80 in all/);
  assert.equal(r.button, 'Place 4 bets - KES 80');
  assert.equal(t.placed.length, 0);
  const done = await t.mb.confirm(r.confirm);
  assert.equal(done.status, 'started');
  await t.mb.lastBatch;
  assert.deepEqual(t.placed.map((b) => `${b.parentMatchId} ${b.market} ${b.label} ${b.stake}`),
    ['1 Winner (Incl. Overtime) 1 20', '2 Winner (Incl. Overtime) 2 20', '4 Winner (Incl. Overtime) 1 20', '8 Winner 2 20']);
  assert.equal(t.store.data.bets.length, 4);
  assert.match(t.notes.at(-1), /Bet commands done: 4 of 4 placed/);
  // already bet on: not picked again
  const again = await t.mb.preview('bet on 5 basketball');
  assert.match(again.title, /No favourites found/);
});

test('hedge commands: "hedge basketball" shows a losing bet as a cut with the pace; "hedge 5 matches" only locks profits', async () => {
  const losing = bet();
  const winning = bet({ odds: 3.5, selection: 'San Antonio to win', betika: { sport: 'basketball', parentMatchId: '555', market: 'WINNER (INCL. OVERTIME)', label: '2' } });
  let t = setup({ bets: [losing] });
  let r = await t.mb.preview('hedge basketball');
  assert.equal(r.title, 'Place 1 hedge?');
  const text = r.lines.join('\n');
  assert.match(text, /Your bet: 1st Quarter - Total UNDER 55.5, KES 40 @ 1.84/);
  assert.match(text, /52 pts after 9.5 of 12 min - on pace for 66, line 55.5/);
  assert.match(text, /Hedge: 1st Quarter - Total OVER 55.5 @ 1.2, KES 61/);
  assert.match(text, /CUT LOSS: -KES \d+ whichever wins \(without hedging: \+KES 34 or -KES 40\)/);
  // "hedge 5 matches" won't place a loss-cutting hedge, it says how to see it
  r = await t.mb.preview('hedge 5 matches');
  assert.equal(r.title, 'No hedge to place');
  assert.match(r.lines.join(' '), /1 more bet is behind and can only cut the loss: say "hedge basketball and tennis"/);

  t = setup({ bets: [losing, winning] });
  r = await t.mb.preview('hedge 5 matches');
  assert.equal(r.title, 'Place 1 hedge?');
  assert.match(r.lines.join('\n'), /LOCK \+KES \d+ whichever wins/);
  await t.mb.confirm(r.confirm);
  await t.mb.lastBatch;
  assert.deepEqual(t.placed.map((b) => `${b.market} ${b.label} ${b.stake} ${b.liveMatchId}`), ['WINNER (INCL. OVERTIME) 1 88 9']);
  const h = t.store.data.bets.at(-1);
  assert.deepEqual(h.hedgeOf, [winning.key]);
  assert.equal(winning.hedgedBy, h.key); // never hedged twice
  r = await t.mb.preview('hedge 5 matches');
  assert.equal(r.title, 'No hedge to place');

  // a named game
  t = setup({ bets: [losing] });
  r = await t.mb.preview('hedge the match between memphis and san antonio');
  assert.equal(r.title, 'Place 1 hedge?');
  r = await t.mb.preview('hedge arsenal vs real madrid');
  assert.match(r.lines[0], /no open real bets on arsenal vs real madrid/);
});

test('in-play bets Betika left "being processed" can be hedged, with a warning to check My Bets', async () => {
  const pending = bet({ status: 'unknown', response: { async: true, message: 'Your bet is being processed. Kindly check your notifications shortly' } });
  const lost = bet({ status: 'unknown', message: 'no bet API response seen' });
  assert.deepEqual(openBets([pending, lost], NOW), [pending]);
  const t = setup({ bets: [pending] });
  const r = await t.mb.preview('hedge basketball');
  assert.match(r.lines.join('\n'), /never confirmed this bet - check My Bets before hedging/);
});

test('bets on both sides of one game (as the scan sometimes places) are hedged as one position, with one bet', async () => {
  // KES 40 on San Antonio @ 2.35 and KES 40 on Memphis @ 1.75: +14 if San Antonio, -10 if Memphis
  const sa = bet({ odds: 2.35, selection: 'San Antonio', betika: { sport: 'basketball', parentMatchId: '555', market: 'WINNER (INCL. OVERTIME)', label: '2' } });
  const mem = bet({ odds: 1.75, selection: 'Memphis', betika: { sport: 'basketball', parentMatchId: '555', market: 'WINNER (INCL. OVERTIME)', label: '1' } });
  const book = [btn('WINNER (INCL. OVERTIME)', '1', 1.6), btn('WINNER (INCL. OVERTIME)', '2', 2.4)];
  const { planGroup } = await import('../src/hedge.js');
  const p = planGroup([sa, mem], memphisLive, book);
  assert.deepEqual(p.before, { 2: 14, 1: -10 });
  assert.deepEqual(p.hedge, { market: 'WINNER (INCL. OVERTIME)', label: '1', odds: 1.6 }); // Memphis pays less: back it
  assert.equal(p.size.stake, 15); // 94 vs 70 back: 24 more on Memphis @ 1.60
  assert.deepEqual([Math.round(p.size.after[1]), Math.round(p.size.after[2]), p.kind], [-1, -1, 'cut']);
  // end to end: one hedge for the two bets, both marked hedged
  const t = setup({ bets: [sa, mem] });
  t.mb.feed.matchMarkets = async () => book;
  const r = await t.mb.preview('hedge basketball');
  assert.equal(r.title, 'Place 1 hedge?');
  assert.match(r.lines.join('\n'), /Your bets: 2 KES 40 @ 2.35; 1 KES 40 @ 1.75 on Winner \(Incl. Overtime\)\n   Now: -KES 10 if Memphis, \+KES 14 if San Antonio/);
  await t.mb.confirm(r.confirm);
  await t.mb.lastBatch;
  assert.equal(t.placed.length, 1);
  assert.ok(sa.hedgedBy && sa.hedgedBy === mem.hedgedBy);
  // already even: nothing to do
  const even = planGroup([sa, bet({ odds: 2.35, betika: { ...mem.betika } })], memphisLive, book, { minStake: 10 });
  assert.match(even.reason, /as even as Betika's minimum stake allows: 14 if San Antonio, 14 if Memphis/);
});

test('hedge alerts: a profit to lock or a total running against you is offered once with a one-tap button, placed only on the tap', async () => {
  const losing = bet({ manual: true }); // typed bets with AUTO_HEDGE_TYPED=false: only offered
  const winning = bet({ manual: true, odds: 3.5, selection: 'San Antonio to win', betika: { sport: 'basketball', parentMatchId: '555', market: 'WINNER (INCL. OVERTIME)', label: '2' } });
  const t = setup({ bets: [losing, winning] });
  t.mb.s = { ...t.mb.s, autoHedgeTyped: false };
  const offers = [], prepared = [];
  t.mb.onAlert = async (a) => offers.push(a);
  t.mb.client.prepare = async (w) => { prepared.push(w); return true; };
  const a = await t.mb.watchHedges();
  // Under 55.5 on pace for 66 with 9.5 of 12 min gone: cut the loss; San Antonio @ 3.50 now 2.40: lock a profit
  assert.equal(a.title, 'Hedge now: 1 profit to lock, a total running against you');
  assert.match(a.lines.join('\n'), /on pace for 66, line 55.5[\s\S]*CUT LOSS[\s\S]*LOCK \+KES \d+/);
  assert.equal(a.button, 'Place 2 hedges - KES 149');
  assert.equal(offers.length, 1);
  assert.deepEqual(prepared, [{ parentMatchId: '555', liveMatchId: '9' }]); // the match page opened ahead of the tap
  assert.equal(t.placed.length, 0); // nothing without the tap
  assert.equal(t.mb.currentAlert().confirm, a.confirm);
  // the next check: nothing new, no second message
  assert.equal(await t.mb.watchHedges(), null);
  assert.equal(offers.length, 1);
  // the tap
  await t.mb.confirm(a.confirm);
  await t.mb.lastBatch;
  assert.equal(t.placed.length, 2);
  assert.equal(t.mb.currentAlert(), null);
  assert.ok(losing.hedgedBy && winning.hedgedBy);
  assert.equal(await t.mb.watchHedges(), null); // hedged bets are not offered again
});

test('hedge alerts: small locks and early-quarter pace are left alone; an unanswered alert comes back after 5 min; never twice on one bet', async () => {
  // only 3 of 12 minutes played: the pace is noise, no alert
  const early = setup({ bets: [bet()] });
  early.mb.feed.liveMatches = async () => [{ ...memphisLive, clock: '03:00', score: '10:9' }];
  assert.equal(await early.mb.watchHedges(), null);
  // not live: no alert
  const pre = setup({ bets: [bet()] });
  pre.mb.feed.liveMatches = async () => [];
  assert.equal(await pre.mb.watchHedges(), null);

  let now = +NOW;
  const winning = bet({ odds: 3.5, betika: { sport: 'basketball', parentMatchId: '555', market: 'WINNER (INCL. OVERTIME)', label: '2' } });
  const t = setup({ bets: [winning] });
  t.mb.clock = () => new Date(now);
  t.mb.s = { ...t.mb.s, autoLock: false }; // the tap alert itself (a bot bet would be locked automatically)
  const first = await t.mb.watchHedges();
  assert.match(first.title, /^Hedge now: lock \+KES \d+$/);
  now += 3 * 60_000; // the 2-minute button has lapsed
  assert.equal(t.mb.currentAlert(), null);
  assert.equal(await t.mb.watchHedges(), null); // not yet 5 minutes
  now += 2 * 60_000;
  const again = await t.mb.watchHedges();
  assert.ok(again && again.confirm !== first.confirm);
  // a typed hedge goes first: the alert's button then refuses to hedge the same bet again
  const typed = await t.mb.preview('hedge basketball');
  await t.mb.confirm(typed.confirm);
  const late = await t.mb.confirm(again.confirm);
  assert.equal(late.status, 'already_hedged');
  assert.equal(t.placed.length, 1);
});

test('auto-hedge: the bot own live bet the market gives under 25% is hedged without asking, shown with original, hedge and profit after', async () => {
  // Under 55.5 @ 1.84 for KES 40; now Under 4.20 / Over 1.20: about 22% to win
  const own = bet();
  const typed = bet({ manual: true, key: 'typed', odds: 3.5, betika: { sport: 'basketball', parentMatchId: '555', market: 'WINNER (INCL. OVERTIME)', label: '2' } });
  const t = setup({ bets: [own, typed] });
  t.mb.s = { ...t.mb.s, autoHedgeTyped: false };
  const offers = [];
  t.mb.onAlert = async (a) => offers.push(a);
  await t.mb.watchHedges();
  assert.deepEqual(t.placed.map((b) => `${b.market} ${b.label} ${b.stake}`), ['1ST QUARTER - TOTAL OVER 55.5 61']); // the bot's own bet only
  const h = t.store.data.bets.find((b) => b.autoHedge);
  assert.deepEqual(h.hedgeOf, [own.key]);
  assert.equal(own.hedgedBy, h.key);
  assert.equal(typed.hedgedBy, undefined);
  assert.equal(offers.length, 1); // the typed bet is still offered for a tap
  const note = t.notes.find((n) => n.startsWith('AUTO-HEDGE'));
  assert.deepEqual(note.split('\n').slice(0, 3), ['AUTO-HEDGE PLACED: Memphis vs San Antonio', 'Original: Under 55.5 (1st quarter) - KES 40 @ 1.84',
    `Hedge: 1st Quarter - Total OVER 55.5 - KES 61 @ ${h.odds}`]);
  assert.match(note.split('\n')[3], /^After hedging: -KES \d+ if UNDER 55.5, -KES \d+ if OVER 55.5 \(without: \+KES 34 or -KES 40\)$/);
  // the dashboard rows
  const { hedgeRows } = await import('../src/hedge.js');
  const [row] = hedgeRows(t.store.data.bets);
  assert.equal(row.auto, true);
  assert.deepEqual(row.original, [{ selection: 'Under 55.5 (1st quarter)', stake: 40, odds: 1.84 }]);
  assert.equal(row.hedge.stake, 61);
  // Under wins: 40 x 1.84 back, 101 staked; Over wins: the hedge pays (after the tax Betika takes on it)
  const tax = h.grade.winningsTax;
  assert.deepEqual(row.outcomes.map((o) => [o.name, Math.round(o.profit)]), [['UNDER 55.5', Math.round(40 * 1.84 - 101)], ['OVER 55.5', Math.round(61 * (1 + (1 - tax) * (h.odds - 1)) - 101)]]);
  assert.equal(row.locked, Math.min(...row.outcomes.map((o) => o.profit)));
  assert.ok(row.locked > -40); // better than losing the whole stake
  assert.deepEqual(row.unhedged, { win: 33.60000000000001, lose: -40 });
  // not twice
  await t.mb.watchHedges();
  assert.equal(t.placed.filter((b) => b.label === 'OVER 55.5').length, 1);
});

test('auto-hedge on NBA: Sportradar second opinion - no hedge if it says the game is over, its score on the summary otherwise', async () => {
  const over = setup({ bets: [bet()] });
  over.mb.radar = { enabled: true, confirm: async () => ({ ok: false, note: 'Sportradar: 60-50, final', why: 'Sportradar says the game is over' }) };
  await over.mb.watchHedges();
  assert.equal(over.placed.length, 0);
  const ok = setup({ bets: [bet()] });
  ok.mb.radar = { enabled: true, confirm: async () => ({ ok: true, note: 'Sportradar: 30-22, Q1 02:30 left' }) };
  await ok.mb.watchHedges();
  assert.equal(ok.placed.length, 1);
  assert.equal(ok.store.data.bets.find((b) => b.autoHedge).radar, 'Sportradar: 30-22, Q1 02:30 left');
  assert.equal(ok.notes.find((n) => n.startsWith('AUTO-HEDGE')).split('\n').at(-1), 'Sportradar: 30-22, Q1 02:30 left');
});

test('auto-hedge leaves alone: bets still in it, bets all but lost, unconfirmed bets, games not live, and anything while stopped', async () => {
  const run = async (o, { book, live = [memphisLive], state } = {}) => {
    const t = setup({ bets: [bet(o)] });
    if (book) t.mb.feed.matchMarkets = async () => book;
    t.mb.feed.liveMatches = async () => live;
    if (state) t.mb.state = state;
    await t.mb.watchHedges();
    return t.placed.length;
  };
  const book = (under, over) => [btn('1ST QUARTER - TOTAL', 'OVER 55.5', over), btn('1ST QUARTER - TOTAL', 'UNDER 55.5', under)];
  assert.equal(await run({}, { book: book(2.0, 1.8) }), 0);   // about 47% to win: still in it
  assert.equal(await run({}, { book: book(15, 1.02) }), 0);   // all but lost: a hedge saves almost nothing
  assert.equal(await run({ status: 'unknown', response: { async: true, message: 'being processed' } }), 0); // never confirmed
  assert.equal(await run({}, { live: [] }), 0);                // not in play
  assert.equal(await run({}, { state: { stopped: { at: 'x' } } }), 0); // "stop" pauses it
  assert.equal(await run({}), 1);                              // the same bet otherwise: hedged
  const off = setup({ bets: [bet()] });
  off.mb.s = { ...off.mb.s, autoHedge: false };
  await off.mb.watchHedges();
  assert.equal(off.placed.length, 0);                          // AUTO_HEDGE=false
});

test('auto lock-in: the bot own live bet going well is hedged when that guarantees a profit either way; not below the minimum or when off', async () => {
  // San Antonio @ 3.50 for KES 40, now 2.40 (Memphis 1.60): KES 88 on Memphis locks about +12 either way
  const winning = () => bet({ odds: 3.5, selection: 'San Antonio to win', betika: { sport: 'basketball', parentMatchId: '555', market: 'WINNER (INCL. OVERTIME)', label: '2' } });
  const t = setup({ bets: [winning()] });
  await t.mb.watchHedges();
  assert.deepEqual(t.placed.map((b) => `${b.market} ${b.label} ${b.stake}`), ['WINNER (INCL. OVERTIME) 1 88']);
  const h = t.store.data.bets.find((b) => b.autoHedge);
  assert.equal(h.autoLock, true);
  const note = t.notes.find((n) => n.startsWith('AUTO-HEDGE'));
  assert.match(note, /^AUTO-HEDGE \(PROFIT LOCKED\) PLACED: Memphis vs San Antonio/);
  assert.match(note, /After hedging: \+KES \d+ if San Antonio, \+KES \d+ if Memphis/);
  // a lock under the minimum (10% of the stake): left to run, offered for a tap instead
  const small = setup({ bets: [winning()] });
  small.mb.s = { ...small.mb.s, autoLockMinProfit: 0.5 };
  await small.mb.watchHedges();
  assert.equal(small.placed.length, 0);
  // AUTO_LOCK=false
  const off = setup({ bets: [winning()] });
  off.mb.s = { ...off.mb.s, autoLock: false };
  await off.mb.watchHedges();
  assert.equal(off.placed.length, 0);
  // hedge stake over AUTO_LOCK_MAX_STAKE_X
  const big = setup({ bets: [winning()] });
  big.mb.s = { ...big.mb.s, autoLockMaxStakeX: 2 };
  await big.mb.watchHedges();
  assert.equal(big.placed.length, 0);
});

test('auto-hedge on typed bets (AUTO_HEDGE_TYPED, on by default): a typed bet going badly is hedged, one going well is locked in', async () => {
  const losing = bet({ manual: true });
  const winning = bet({ manual: true, key: 'w', odds: 3.5, selection: 'San Antonio to win', betika: { sport: 'basketball', parentMatchId: '555', market: 'WINNER (INCL. OVERTIME)', label: '2' } });
  const t = setup({ bets: [losing, winning] });
  const offers = [];
  t.mb.onAlert = async (a) => offers.push(a);
  await t.mb.watchHedges();
  assert.deepEqual(t.placed.map((b) => `${b.market} ${b.label}`).sort(), ['1ST QUARTER - TOTAL OVER 55.5', 'WINNER (INCL. OVERTIME) 1']);
  assert.ok(losing.hedgedBy && winning.hedgedBy);
  assert.equal(offers.length, 0); // hedged already: nothing left to offer
  // the hedges themselves are never hedged
  await t.mb.watchHedges();
  assert.equal(t.placed.length, 2);
});

test('another Betika account (alerts off): its own bets are auto-hedged, but no tap-to-hedge alert is raised', async () => {
  const own = bet();
  const typed = bet({ manual: true, key: 'typed', odds: 3.5, betika: { sport: 'basketball', parentMatchId: '555', market: 'WINNER (INCL. OVERTIME)', label: '2' } });
  const t = setup({ bets: [own, typed] });
  t.mb.s = { ...t.mb.s, autoHedgeTyped: false };
  t.mb.alerts = false;
  const offers = [];
  t.mb.onAlert = async (a) => offers.push(a);
  assert.equal(await t.mb.watchHedges(), null);
  assert.deepEqual(t.placed.map((b) => `${b.market} ${b.label} ${b.stake}`), ['1ST QUARTER - TOTAL OVER 55.5 61']);
  assert.equal(own.hedgedBy, t.store.data.bets.find((b) => b.autoHedge).key);
  assert.equal(offers.length, 0);
  assert.equal(t.mb.alert ?? null, null);
});

test('auto-hedge early (55%): a bet going worse than when placed is hedged once it is 55% to lose; a fresh underdog bet is not undone', async () => {
  const run = async (odds, under, over) => {
    const t = setup({ bets: [bet({ odds })] });
    t.mb.feed.matchMarkets = async () => [btn('1ST QUARTER - TOTAL', 'OVER 55.5', over), btn('1ST QUARTER - TOTAL', 'UNDER 55.5', under)];
    t.mb.feed.liveMatches = async () => [memphisLive];
    await t.mb.watchHedges();
    return t.placed.length;
  };
  assert.equal(await run(1.4, 2.2, 1.65), 1);  // placed at 1.40 (about 29% to lose), now about 57% to lose: hedged
  assert.equal(await run(1.4, 2.0, 1.75), 0);  // about 53% to lose: not yet
  assert.equal(await run(1.4, 1.5, 2.5), 0);   // now about 38% to lose: still in it
  assert.equal(await run(2.2, 2.0, 1.75), 0);  // placed at 2.20 (about 55% to lose): 53% now is no worse - left alone
  assert.equal(await run(2.2, 3.0, 1.35), 1);  // ...but at about 69% to lose it is hedged
});

test('auto-hedge says why it left a live bet alone (logs/hedge-decisions.log): once per reason, again only after 10 min', async () => {
  const t = setup({ bets: [bet({ odds: 1.4 })] });
  t.mb.feed.liveMatches = async () => [memphisLive];
  t.mb.feed.matchMarkets = async () => [btn('1ST QUARTER - TOTAL', 'OVER 55.5', 2.5), btn('1ST QUARTER - TOTAL', 'UNDER 55.5', 1.5)];
  await t.mb.watchHedges();
  await t.mb.watchHedges();
  assert.equal(t.placed.length, 0);
  assert.equal(t.mb.skipLines.length, 1); // the same reason is not repeated
  assert.match(t.mb.skipLines[0], /\[main\] Under 55\.5 \(1st quarter\) \(Memphis vs San Antonio, KES 40 @ 1\.4\) \| Memphis 30-22 San Antonio, 1st quarter 09:30 \| not hedged: still in it: Betika gives it 63% to win - hedged once it is 55% to lose/);
  // Betika takes the line off: a new reason, noted at once
  t.mb.feed.matchMarkets = async () => [btn('1ST QUARTER - TOTAL', 'OVER 58.5', 1.5), btn('1ST QUARTER - TOTAL', 'UNDER 58.5', 2.5)];
  await t.mb.watchHedges();
  assert.equal(t.mb.skipLines.length, 2);
  assert.match(t.mb.skipLines[1], /not hedged: Betika has no "OVER 55\.5" right now \(it has OVER 58\.5, UNDER 58\.5\)/);
});
