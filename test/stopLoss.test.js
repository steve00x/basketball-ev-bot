import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { BetikaExecutor } from '../src/betika/executor.js';

const s = { betikaLive: true, betikaMinStake: 10, betikaMaxBetsPerDay: 100, betikaDailyStakeLimit: 100000, dailyLossLimit: 300 };
const today = (h) => { const d = new Date(); d.setHours(h, 0, 0, 0); return d.toISOString(); };

test('daily stop-loss: settled losses today at the limit stop the bot\'s own bets, once told', () => {
  const store = new Store(':memory:', { log: {} });
  const told = [];
  const ex = new BetikaExecutor(s, null, store, { log: { warn() {} }, notify: async (m) => told.push(m), pickFor: () => ({}) });
  const opp = { book: 'betika', sport: 'basketball', home: 'A', away: 'B', market: 'h2h', outcome: 'A' };
  store.data.bets.push({ live: true, at: today(0), status: 'placed', stake: 200, result: 'lost', profit: -200 },
    { live: true, at: today(0), status: 'placed', stake: 40, result: 'won', profit: 30 }, // net -170
    { live: true, at: today(0), status: 'placed', stake: 500, profit: null }); // open: not counted
  assert.equal(store.lossToday(), 170);
  assert.equal(ex.check(opp, 40), null);
  store.data.bets.push({ live: true, at: today(0), status: 'placed', stake: 140, betikaStatus: 'lost', betikaProfit: -140 }); // net -310
  assert.equal(ex.check(opp, 40), 'daily_loss_limit');
  assert.equal(ex.check(opp, 40), 'daily_loss_limit');
  assert.equal(told.length, 1);
  assert.match(told[0], /down KES 310 today/);
  assert.equal(ex.check({ ...opp, dryRunOnly: true }, 40), null); // dry runs aren't real money
  assert.equal(new BetikaExecutor({ ...s, dailyLossLimit: 0 }, null, store, { pickFor: () => ({}) }).check(opp, 40), null); // off
});
