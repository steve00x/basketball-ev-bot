import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ManualBets, findMatches, parseBetCommand, pickOn } from '../src/manualBet.js';
import { makeSettings } from '../src/config.js';
import { Store } from '../src/store.js';
import { startDashboard } from '../src/dashboard.js';
import { TelegramChat } from '../src/telegram.js';

const quiet = { info() {}, warn() {}, error() {} };
const NOW = new Date('2026-12-09T12:00:00Z');

test('bet commands: team, pick and stake; questions are not commands', () => {
  assert.deepEqual(parseBetCommand('bet on arsenal over 1.5'), { team: 'arsenal', opponent: null, pick: { kind: 'total', over: true, line: 1.5 }, stake: null, sport: null });
  assert.deepEqual(parseBetCommand('Bet on Arsenal under 2.5 goals for 100'), { team: 'arsenal', opponent: null, pick: { kind: 'total', over: false, line: 2.5 }, stake: 100, sport: null });
  assert.deepEqual(parseBetCommand('bet arsenal o1.5 kes 50').pick, { kind: 'total', over: true, line: 1.5 });
  assert.equal(parseBetCommand('bet arsenal o1.5 kes 50').stake, 50);
  assert.equal(parseBetCommand('bet on arsenal over 1.5 200 bob').stake, 200);
  assert.deepEqual(parseBetCommand('bet on arsenal vs chelsea btts').pick, { kind: 'btts', yes: true });
  assert.equal(parseBetCommand('bet on arsenal vs chelsea btts').opponent, 'chelsea');
  assert.deepEqual(parseBetCommand('bet on arsenal btts no').pick, { kind: 'btts', yes: false });
  assert.deepEqual(parseBetCommand('bet on arsenal team over 1.5').pick, { kind: 'team_total', over: true, line: 1.5 });
  assert.deepEqual(parseBetCommand('bet on arsenal win or draw').pick, { kind: 'dc' });
  assert.deepEqual(parseBetCommand('bet on arsenal draw no bet').pick, { kind: 'dnb' });
  assert.deepEqual(parseBetCommand('bet on arsenal to draw').pick, { kind: 'draw' });
  assert.deepEqual(parseBetCommand('bet on arsenal to win for 100').pick, { kind: 'win' });
  assert.deepEqual(parseBetCommand('bet on arsenal'), { team: 'arsenal', opponent: null, pick: { kind: 'win' }, stake: null, sport: null });
  assert.equal(parseBetCommand('bet on lakers over 225.5 nba').sport, 'basketball');
  // "u21" is a team, not "under 21"
  assert.deepEqual(parseBetCommand('bet on arsenal u21 win').team, 'arsenal u21');
  assert.equal(parseBetCommand('why no bets?'), null);
  assert.equal(parseBetCommand('how did my bet on arsenal go'), null);
  assert.equal(parseBetCommand('bet'), null);
});

const arsenal = {
  sport: 'soccer', parentMatchId: '111', home: 'Arsenal FC', away: 'Chelsea FC', start: new Date('2026-12-10T17:30:00Z'), competition: 'Premier League',
  winner: [2.1, 3.4], draw: 3.5, totals: [{ point: 1.5, over: 1.25, under: 3.9 }, { point: 2.5, over: 1.8, under: 2.0 }],
  doubleChance: { '1X': 1.35, X2: 1.7, '12': 1.3 }, drawNoBet: [1.6, 2.5],
  props: [{ kind: 'btts', title: 'Both Teams To Score (GG/NG)', label: 'YES', price: 1.7, rule: { btts: true } },
    { kind: 'team_total', title: 'Arsenal FC Total', label: 'OVER 1.5', price: 2.05, rule: { team: { side: '1', line: 1.5, over: true } } }],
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

test('picks map to the market title and button the bot clicks on Betika', () => {
  const p = (cmd, side = '1') => pickOn(arsenal, parseBetCommand(cmd).pick, side);
  assert.deepEqual(p('bet on arsenal over 1.5'), { market: 'Total', label: 'Over 1.5', odds: 1.25, text: 'Over 1.5 (match total)', gradeMarket: 'totals' });
  assert.equal(p('bet on arsenal under 2.5').label, 'Under 2.5');
  assert.deepEqual([p('bet on arsenal to win').label, p('bet on arsenal to win').odds], ['1', 2.1]);
  assert.deepEqual([p('bet on chelsea to win', '2').label, p('bet on chelsea to win', '2').odds], ['2', 3.4]);
  assert.deepEqual([p('bet on arsenal draw').label, p('bet on arsenal draw').odds], ['X', 3.5]);
  assert.deepEqual([p('bet on chelsea win or draw', '2').market, p('bet on chelsea win or draw', '2').label], ['Double Chance', 'X/2']);
  assert.deepEqual([p('bet on arsenal dnb').market, p('bet on arsenal dnb').label], ['Who Will Win? (If Draw, Money Back)', '1']);
  assert.deepEqual([p('bet on arsenal btts').market, p('bet on arsenal btts').label], ['Both Teams To Score (GG/NG)', 'YES']);
  assert.deepEqual([p('bet on arsenal team over 1.5').market, p('bet on arsenal team over 1.5').label], ['Arsenal FC Total', 'OVER 1.5']);
  assert.match(p('bet on arsenal over 3.5').error, /no 3.5 line.*1.5, 2.5/);
  assert.match(p('bet on arsenal btts no').error, /both-teams-to-score/);
  assert.match(pickOn({ ...arsenal, sport: 'basketball' }, { kind: 'draw' }, '1').error, /no draw market/);
});

function setup({ live = true, today = [], balance = null, placeBet } = {}) {
  const s = makeSettings({ betikaLive: live, betikaMinStake: 10, betikaFixedStake: 0, betikaMaxBetsPerDay: 5, betikaDailyStakeLimit: 500 });
  const store = new Store(':memory:');
  store.data.bets = today;
  if (balance != null) store.data.balance = { amount: balance, at: NOW.toISOString() };
  const placed = [];
  const client = { placeBet: placeBet ?? (async (b) => { placed.push(b); return b.live ? { status: 'placed', betId: 'TK1234', odds: b.minOdds, balanceAfter: 900 } : { status: 'dry_run', odds: b.minOdds }; }) };
  const feed = { matches: async (sp) => (sp === 'soccer' ? [arsenal, otherArsenal] : []), liveMatches: async () => [] };
  const notes = [];
  const bets = new ManualBets({ s, store, client, feed, log: quiet, clock: () => NOW, notify: async (t) => notes.push(t) });
  return { s, store, bets, placed, notes };
}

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
  assert.deepEqual(placed, [{ parentMatchId: '111', market: 'Total', label: 'Over 1.5', minOdds: 1.25, minEffectiveOdds: 0, stake: 100, live: true }]);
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
