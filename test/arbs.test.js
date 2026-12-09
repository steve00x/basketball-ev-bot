import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arbText, findArbs, newArbs } from '../src/arbs.js';
import { breakdown, strategyOf } from '../src/insights.js';
import { makeSettings } from '../src/config.js';

const NOW = new Date('2026-12-09T12:00:00Z');
const bm = (key, markets) => ({ key, last_update: NOW.toISOString(), markets });
const h2h = (home, away, draw = null) => ({ key: 'h2h', outcomes: [{ name: 'Lakers', price: home }, { name: 'Celtics', price: away }, ...(draw ? [{ name: 'Draw', price: draw }] : [])] });
const ev = (bookmakers, o = {}) => ({ id: 'e1', sport_key: 'basketball_nba', home_team: 'Lakers', away_team: 'Celtics', commence_time: '2026-12-09T20:00:00Z', bookmakers, ...o });
const S = (o = {}) => makeSettings({ winningsTax: { betika: 0 }, ...o });

test('arbs: best price per outcome across two bookmakers; stakes win the same whichever wins', () => {
  // Betika pays 2.10 on the Lakers, OdiBets 2.10 on the Celtics: 1/2.1 + 1/2.1 = 0.952 -> +5%
  const [a, ...rest] = findArbs([ev([bm('betika', [h2h(2.1, 1.75)]), bm('odibets', [h2h(1.7, 2.1)]), bm('pinnacle', [h2h(3, 3)])])], S(), NOW);
  assert.equal(rest.length, 0);
  assert.ok(Math.abs(a.margin - 0.05) < 1e-9);
  assert.deepEqual(a.legs.map((x) => [x.book, x.name, x.price, x.stake, x.returns]), [['betika', 'Lakers', 2.1, 500, 1050], ['odibets', 'Celtics', 2.1, 500, 1050]]);
  assert.equal(a.profit, 50);
  assert.match(arbText(a), /^ARBITRAGE \+5\.0%: Lakers vs Celtics/);
  assert.match(arbText(a), /Betika: Lakers @ 2\.1 - stake KES 500 \(returns 1050\)/);
});

test('arbs: tax counts, one bookmaker alone or Pinnacle never makes one, started games and absurd margins skipped', () => {
  const two = [bm('betika', [h2h(2.1, 1.75)]), bm('odibets', [h2h(1.7, 2.1)])];
  assert.equal(findArbs([ev(two)], S({ winningsTax: { betika: 0.2 } }), NOW).length, 0); // 20% tax: 1.88 each, no arb
  assert.equal(findArbs([ev([bm('betika', [h2h(2.2, 2.2)])])], S(), NOW).length, 0); // one bookmaker
  assert.equal(findArbs([ev([bm('betika', [h2h(2.1, 1.5)]), bm('pinnacle', [h2h(1.5, 2.2)])])], S(), NOW).length, 0); // Pinnacle is not yours
  assert.equal(findArbs([ev(two, { commence_time: '2026-12-09T11:00:00Z' })], S(), NOW).length, 0); // started
  assert.equal(findArbs([ev([bm('betika', [h2h(3, 1.5)]), bm('odibets', [h2h(1.5, 3)])])], S(), NOW).length, 0); // +50%: a misread
});

test('arbs: a 3-way market needs all three outcomes covered; each arb is sent once', () => {
  const soccer = (o) => ev(o, { sport_key: 'soccer_epl' });
  const noDraw = findArbs([soccer([bm('betika', [{ key: 'h2h', outcomes: [{ name: 'Lakers', price: 3 }, { name: 'Celtics', price: 2 }] }]), bm('odibets', [h2h(2, 3, 3.4)])])], S(), NOW);
  assert.equal(noDraw.length, 0); // Betika's line lacks a draw: a different market, never paired
  const three = findArbs([soccer([bm('betika', [h2h(3.2, 2.6, 3.4)]), bm('sportpesa', [h2h(2.9, 3.0, 3.1)])])], S(), NOW);
  assert.equal(three.length, 1);
  assert.equal(three[0].legs.length, 3);
  assert.equal(newArbs(three).length, 1);
  assert.equal(newArbs(three).length, 0);
});

test('scorecard: profit by strategy, with your typed bets and hedges kept apart from the scan strategies', () => {
  assert.equal(strategyOf({ manual: true }), 'your typed bets');
  assert.equal(strategyOf({ manual: true, hedgeOf: ['k'], autoHedge: true }), 'hedge: automatic');
  assert.equal(strategyOf({ steam: true }), 'pre-match: steam');
  const b = (o) => ({ key: `k${Math.random()}`, at: '2026-12-01T10:00:00Z', live: true, status: 'placed', stake: 100, odds: 2, ev: 0.03, result: 'won', profit: 100,
    grade: { sport: 'basketball_nba', market: 'totals' }, ...o });
  const rows = breakdown([b({ steam: true }), b({ steam: true, result: 'lost', profit: -100 }), b({ opener: true })]).real.byStrategy;
  assert.deepEqual(rows.map((r) => [r.name, r.bets]), [['pre-match: steam', 2], ['pre-match: opener', 1]]);
});
