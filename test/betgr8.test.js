import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Betgr8Client, Betgr8Site, attachBetgr8, betBody, betgr8PickFor, classifyBetgr8, flatPrices, parseKey, toMarkets } from '../src/books/betgr8.js';
import { BetikaExecutor } from '../src/betika/executor.js';
import { runCycle } from '../src/bot.js';
import { makeSettings } from '../src/config.js';
import { Store } from '../src/store.js';

const quiet = { info() {}, warn() {}, error() {} };
// a price map as betgr8.com sends it (2026-12-13): "<market>_<selection>[@line]": { v }, -1 = suspended
const prices = {
  '2300_4': { v: 1.62, p: {} }, '2300_5': { v: 2.37, p: {} },
  '2002_12@220.5': { v: 1.89, p: {} }, '2002_13@220.5': { v: 1.93, p: {} }, '2002_12@221.5': { v: -1, p: {} },
  '2000_1714@-6.5': { v: 1.9, p: {} }, '2000_1715@-6.5': { v: 1.92, p: {} }, '2000_1714@-6': { v: 1.85, p: {} },
  '2004_12@113.5': { v: 1.87, p: {} }, '2005_13@107.5': { v: 1.94, p: {} },
  '169_74': { v: 17, p: {} },
};

test('Betgr8 keys and markets: money line, totals, half-point handicaps (home line), team totals; suspended left out', () => {
  assert.deepEqual(parseKey('2000_1714@-6.5'), { market: 2000, sel: 1714, line: -6.5 });
  assert.deepEqual(parseKey('2300_4'), { market: 2300, sel: 4, line: null });
  const m = Object.fromEntries(toMarkets('77', prices, 'New York Knicks', 'Miami Heat').map((x) => [x.key, x.outcomes]));
  assert.deepEqual(m.h2h.map((o) => [o.name, o.price]), [['New York Knicks', 1.62], ['Miami Heat', 2.37]]);
  assert.deepEqual(m.totals.map((o) => [o.name, o.point, o.price]), [['Over', 220.5, 1.89], ['Under', 220.5, 1.93]]);
  // the line is the home team's handicap: away gets the opposite; whole-number lines (pushes) left out
  assert.deepEqual(m.spreads.map((o) => [o.name, o.point]), [['New York Knicks', -6.5], ['Miami Heat', 6.5]]);
  assert.deepEqual(m.team_totals.map((o) => [o.description, o.name, o.point]), [['New York Knicks', 'Over', 113.5], ['Miami Heat', 'Under', 107.5]]);
  assert.deepEqual(m.h2h[1].ref, { game: '77', key: '2300_5', odds: 2.37 });
  assert.equal(Object.keys(m).length, 4); // nothing from other markets
  assert.deepEqual(flatPrices({ O: { '2_2300': { '2300_4': { v: 1.5 } }, '2_2002': { '2002_12@200.5': { v: 1.9 } } } }),
    { '2300_4': { v: 1.5 }, '2002_12@200.5': { v: 1.9 } });
});

test('Betgr8 end to end: matched, priced against Pinnacle, price re-checked, dry run only', async () => {
  const now = new Date('2026-12-13T10:00:00Z');
  const iso = now.toISOString();
  let current = prices;
  const site = {
    games: async () => [{ sport: 'basketball', gameId: '77', home: 'New York Knicks', away: 'Miami Heat', start: new Date('2026-12-14T00:30:00Z'), competition: '1301', prices }],
    game: async () => ({ live: false, prices: current }),
  };
  const ev = { id: 'e1', sport_key: 'basketball_nba', home_team: 'New York Knicks', away_team: 'Miami Heat', commence_time: '2026-12-14T00:30:00Z',
    bookmakers: [{ key: 'pinnacle', title: 'Pinnacle', last_update: iso, markets: [{ key: 'h2h', last_update: iso, outcomes: [{ name: 'New York Knicks', price: 1.75 }, { name: 'Miami Heat', price: 2.15 }] }] }] };
  await attachBetgr8([ev], site, now, quiet);
  assert.ok(ev.bookmakers.some((b) => b.key === 'betgr8'));
  const s = makeSettings({ betikaEnabled: false, ownFeedBooks: ['betgr8'], minEv: 0.02, winningsTax: {}, maxLineAgeSeconds: 300, altTotals: false, teamTotals: false, soccerModel: false });
  const client = new Betgr8Client(site, { log: quiet });
  const ex = new BetikaExecutor({ ...s, betikaLive: false, betikaFixedStake: 40 }, client, new Store(':memory:'),
    { log: quiet, book: 'betgr8', title: 'Betgr8', pickFor: betgr8PickFor });
  const r = await runCycle({ events: [ev], s, store: new Store(':memory:'), notifier: { sendOpportunities: async () => {} }, executors: { betgr8: ex }, log: quiet, now });
  const heat = r.results.find((x) => x.opp.outcome === 'Miami Heat');
  assert.equal(heat?.result.status, 'dry_run', JSON.stringify(r.results.map((x) => [x.opp.outcome, x.result])));
  // a moved or suspended price is refused before anything is sent
  const ref = { game: '77', key: '2300_5' };
  current = { ...prices, '2300_5': { v: 2.2 } };
  assert.equal((await client.placeBet({ ref, minOdds: 2.3 })).status, 'price_moved');
  current = { ...prices, '2300_5': { v: -1 } };
  assert.equal((await client.placeBet({ ref, minOdds: 2.3 })).status, 'outcome_not_found');
});

test('Betgr8 leaves events alone without basketball, or when the list fails', async () => {
  let asked = 0;
  const site = { games: async () => { asked++; throw new Error('HTTP 500'); } };
  assert.deepEqual(await attachBetgr8([{ sport_key: 'boxing_boxing', commence_time: '2026-12-14T00:00:00Z' }], site, new Date('2026-12-13T00:00:00Z'), quiet), { games: 0, matched: 0 });
  assert.equal(asked, 0);
  const ev = { sport_key: 'basketball_nba', home_team: 'A', away_team: 'B', commence_time: '2026-12-14T00:00:00Z', bookmakers: [] };
  assert.deepEqual(await attachBetgr8([ev], site, new Date('2026-12-13T00:00:00Z'), quiet), { games: 0, matched: 0 });
  assert.equal(ev.bookmakers.length, 0);
});

test('Betgr8 real bet: sent like its own bet slip, never taking a changed price or a cut stake; replies read', async () => {
  const sent = [];
  let reply = { status: 200, json: { bid: 90000000000001, sel: [{ eventId: 77, oddsValue: 2.37, selectionId: '2300_5' }], stkgrs: 40, stk: 40, wt: { amount: { amount: 960.5, currency: 'KES' } } } };
  const site = { game: async () => ({ live: false, prices: { '2300_5': { v: 2.37 } } }), post: async (url, body) => { sent.push({ url, body }); return reply; } };
  const client = new Betgr8Client(site, { log: { info() {}, warn() {}, error() {} } });
  const ref = { game: '77', key: '2300_5' };
  const ok = await client.placeBet({ ref, minOdds: 2.3, stake: 40, live: true });
  assert.deepEqual(ok, { status: 'placed', odds: 2.37, betId: '90000000000001', confirmedStake: 40, balanceAfter: 960.5, message: 'BetID 90000000000001' });
  assert.match(sent[0].url, /\/api\/sb\/pb\/placebet\?/);
  assert.deepEqual(sent[0].body.selections, [{ selectionId: '77$2300_5', oddsValue: 2.37, isFixed: false, isLive: false }]);
  assert.deepEqual(sent[0].body.subBets, [{ stake: 40, groupingId: 1 }]);
  assert.equal(sent[0].body.allowOddChanges, 0);
  assert.equal(sent[0].body.stakeReduction, 0);
  // a dry run never sends
  assert.equal((await client.placeBet({ ref, minOdds: 2.3, stake: 40 })).status, 'dry_run');
  assert.equal(sent.length, 1);
  // lines keep their "@line" in the selection id (checked against Betgr8's own price snapshot)
  assert.equal(betBody({ game: '5449767', key: '2002_13@213.5' }, 2.08, 40).selections[0].selectionId, '5449767$2002_13@213.5');
  // replies
  assert.equal(classifyBetgr8({ status: 401, json: null }, 40, 2).status, 'not_logged_in');
  assert.deepEqual(classifyBetgr8({ status: 400, json: { message: 'Odds have changed' } }, 40, 2), { status: 'rejected', odds: 2, message: 'Odds have changed' });
  assert.equal(classifyBetgr8({ status: 500, json: null, text: 'oops' }, 40, 2).status, 'unknown');
  const cut = classifyBetgr8({ status: 200, json: { bid: 5, sel: [{ oddsValue: 1.9 }], stkgrs: 20 } }, 40, 2);
  assert.equal(cut.stakeMismatch, true);
  assert.equal(cut.oddsChanged, true);
});

test('Betgr8 balance: only the wallet amount is read; a 401 means logged out', async () => {
  const site = new Betgr8Site({ log: { info() {}, warn() {}, error() {} } });
  const replies = { checkSession: { status: 200, json: {} }, balance: { status: 200, json: { userBalance: { userId: 1, amount: 12.5, credit: 0, currency: 'KES' }, bonusWallet: {} } } };
  site.get = async (url) => (/checkSession/.test(url) ? replies.checkSession : replies.balance);
  assert.deepEqual(await site.balance(), { amount: 12.5 });
  replies.checkSession = { status: 401, json: null };
  assert.deepEqual(await site.balance(), { amount: null, reason: 'not logged in' });
});

test('Betgr8 football: 1X2, double chance, draw no bet, half-goal totals, both teams to score', async () => {
  const fb = {
    '1_1': { v: 1.7 }, '1_2': { v: 4.1 }, '1_3': { v: 4.6 },
    '10_9': { v: 1.2 }, '10_11': { v: 2.1 }, '10_10': { v: 1.3 },
    '11_4': { v: 1.25 }, '11_5': { v: 3.6 },
    '17_12@2.5': { v: 1.8 }, '17_13@2.5': { v: 2.0 }, '17_12@2': { v: 1.5 },
    '27_74': { v: 1.75 }, '27_76': { v: 2.0 },
    '18_12@1.5': { v: 1.6 }, // home total: not used
  };
  const m = Object.fromEntries(toMarkets('9', fb, 'Arsenal', 'Bournemouth', 'soccer').map((x) => [x.key, x.outcomes]));
  assert.deepEqual(m.h2h.map((o) => [o.name, o.price]), [['Arsenal', 1.7], ['Draw', 4.1], ['Bournemouth', 4.6]]);
  assert.deepEqual(m.double_chance.map((o) => [o.code, o.name]), [['HD', 'Arsenal or Draw'], ['DA', 'Draw or Bournemouth'], ['HA', 'Arsenal or Bournemouth']]);
  assert.deepEqual(m.draw_no_bet.map((o) => [o.code, o.name]), [['H', 'Arsenal'], ['A', 'Bournemouth']]);
  assert.deepEqual(m.totals.map((o) => [o.name, o.point]), [['Over', 2.5], ['Under', 2.5]]);
  assert.deepEqual(m.soccer_props.map((o) => [o.name, o.rule.btts]), [['YES', true], ['NO', false]]);
  assert.equal(Object.keys(m).length, 5);
  assert.deepEqual(m.h2h[0].ref, { game: '9', key: '1_1', odds: 1.7 });
  // basketball numbers mean nothing in football, and the other way round
  assert.equal(toMarkets('9', { '2300_4': { v: 1.5 } }, 'A', 'B', 'soccer').length, 0);
  assert.equal(toMarkets('9', { '1_1': { v: 1.5 } }, 'A', 'B', 'basketball').length, 0);
  // football events ask for the football list
  const asked = [];
  const site = { games: async (sport) => { asked.push(sport); return [{ sport, gameId: '9', home: 'Arsenal', away: 'Bournemouth', start: new Date('2026-12-13T14:00:00Z'), competition: '1', prices: fb }]; } };
  const ev = { sport_key: 'soccer_epl', home_team: 'Arsenal', away_team: 'Bournemouth', commence_time: '2026-12-13T14:00:00Z', bookmakers: [] };
  assert.deepEqual(await attachBetgr8([ev], site, new Date('2026-12-13T10:00:00Z'), quiet), { games: 1, matched: 1 });
  assert.deepEqual(asked, ['soccer']);
  assert.equal(betgr8PickFor({ ref: { game: '9', key: '1_1' }, sport: 'soccer_epl', market: 'h2h', outcome: 'Arsenal' }).sport, 'soccer');
});
