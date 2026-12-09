import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ManualBets, parseControlCommand } from '../src/manualBet.js';
import { BetikaExecutor } from '../src/betika/executor.js';
import { dashboardData } from '../src/dashboard.js';
import { makeSettings } from '../src/config.js';
import { Store } from '../src/store.js';

const quiet = { info() {}, warn() {}, error() {} };

test('stop / start commands', () => {
  for (const t of ['stop', 'stop the bot', 'pause betting', 'stop auto betting', 'stop auto-betting', 'halt', 'please stop']) assert.equal(parseControlCommand(t), 'stop', t);
  for (const t of ['start', 'resume', 'start the bot', 'resume betting', 'unpause']) assert.equal(parseControlCommand(t), 'start', t);
  for (const t of ['stop arsenal', 'bet on arsenal', 'start time', 'restart']) assert.equal(parseControlCommand(t), null, t);
});

test('stop asks first, then stops automatic bets on every account until start; kept across a restart', async () => {
  const s = makeSettings({ betikaLive: true });
  const store = new Store(':memory:');
  const state = { stopped: null };
  const bets = new ManualBets({ s, store, client: {}, feed: null, log: quiet, state, clock: () => new Date('2026-12-09T09:00:00Z') });

  const p = await bets.preview('Stop the bot!');
  assert.equal(p.title, 'Stop automatic betting?');
  assert.equal(p.button, 'Stop auto-betting');
  assert.equal(state.stopped, null); // nothing until confirmed
  assert.equal((await bets.preview('start')).title, 'Already running');

  const r = await bets.confirm(p.confirm);
  assert.equal(r.status, 'stopped');
  assert.deepEqual(state.stopped, { at: '2026-12-09T09:00:00.000Z' });
  assert.deepEqual(store.data.stopped, state.stopped);
  assert.equal((await bets.confirm(p.confirm)).status, 'expired'); // once only
  assert.equal(dashboardData(store, s, state).stopped.at, '2026-12-09T09:00:00.000Z');

  // the executors skip every automatic bet while stopped
  const ex = new BetikaExecutor(s, { async placeBet() { throw new Error('must not bet'); } }, new Store(':memory:'), { log: quiet });
  ex.isStopped = () => !!state.stopped;
  assert.equal(ex.check({ book: 'betika' }, 50), 'stopped_by_you');

  // a restart reads it back from the bet log
  const state2 = { stopped: null };
  new ManualBets({ s, store, client: {}, feed: null, log: quiet, state: state2 });
  assert.ok(state2.stopped);

  assert.equal((await bets.preview('stop')).title, 'Already stopped');
  const go = await bets.preview('start');
  assert.equal(go.button, 'Start auto-betting');
  assert.equal((await bets.confirm(go.confirm)).status, 'started');
  assert.equal(state.stopped, null);
  assert.equal(store.data.stopped, null);
  assert.notEqual(ex.check({ book: 'betika' }, 50), 'stopped_by_you');
});

test('stop is not offered in dashboard-only mode', async () => {
  const bets = new ManualBets({ s: makeSettings({}), store: new Store(':memory:'), client: null, feed: null, log: quiet, state: {} });
  const r = await bets.preview('stop');
  assert.equal(r.title, 'Not available');
  assert.equal(r.confirm, undefined);
});
