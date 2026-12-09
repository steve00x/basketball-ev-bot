import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sportradar, isNba, playedOf } from '../src/sportradar.js';
import { Store } from '../src/store.js';

const NOW = new Date('2026-12-09T03:00:00Z');
const memphis = { sport: 'basketball', parentMatchId: '555', live: true, home: 'Memphis Grizzlies', away: 'San Antonio Spurs',
  competition: 'NBA', start: new Date('2026-12-09T01:00:00Z'), score: '88:80' };

/** A fake Sportradar: the schedule of 2026-12-08 (US date) has the game; its boxscore is `box`. */
function fake(box = {}) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, key: opts.headers['x-api-key'] });
    const path = url.replace('https://api.sportradar.com/nba/trial/v8/en/', '');
    if (path === 'games/2026/12/08/schedule.json') {
      return { ok: true, json: async () => ({ games: [{ id: 'g1', home: { market: 'Memphis', name: 'Grizzlies' }, away: { market: 'San Antonio', name: 'Spurs' } }] }) };
    }
    if (path.endsWith('schedule.json')) return { ok: true, json: async () => ({ games: [] }) };
    if (path === 'games/g1/boxscore.json') {
      return { ok: true, json: async () => ({ status: 'inprogress', quarter: 3, clock: '04:12', home: { points: 88 }, away: { points: 80 }, ...box }) };
    }
    return { ok: false, status: 404 };
  };
  const store = new Store(':memory:');
  let now = +NOW;
  const sr = new Sportradar({ key: 'KEY123', store, fetchImpl, clock: () => new Date(now), log: { info() {} } });
  return { sr, calls, store, tick: (ms) => { now += ms; } };
}

test('sportradar: NBA only, and minutes played from quarter + clock left', () => {
  assert.equal(isNba(memphis), true);
  for (const c of ['WNBA', 'NBA G League', 'NBA Summer League', 'Euroleague', 'NBL']) assert.equal(isNba({ ...memphis, competition: c }), false, c);
  assert.equal(isNba({ ...memphis, sport: 'tennis' }), false);
  assert.equal(playedOf(3, '04:12'), 24 + 7.8);
  assert.equal(playedOf(5, '02:00'), 51);
  assert.equal(playedOf(0, null), null);
});

test('sportradar: finds the game on the US date, key in a header (never the URL), and confirms the score', async () => {
  const { sr, calls } = fake();
  const c = await sr.confirm(memphis);
  assert.deepEqual({ ok: c.ok, note: c.note }, { ok: true, note: 'Sportradar: 88-80, Q3 04:12 left' });
  assert.ok(calls.every((x) => x.key === 'KEY123' && !x.url.includes('KEY123')));
  // the schedule and the game id are cached; the score is good for a minute
  const n = calls.length;
  await sr.confirm(memphis);
  assert.equal(calls.length, n);
});

test('sportradar: no hedge when the game is over or Betika is behind; goes ahead when Sportradar cannot tell', async () => {
  assert.equal((await fake({ status: 'closed' }).sr.confirm(memphis)).why, 'Sportradar says the game is over');
  const behind = await fake({ home: { points: 95 }, away: { points: 84 } }).sr.confirm(memphis);
  assert.equal(behind.ok, false);
  assert.match(behind.why, /behind Sportradar/);
  assert.deepEqual(await fake().sr.confirm({ ...memphis, home: 'Boston Celtics', away: 'Miami Heat' }), { ok: true, note: null }); // not on the schedule
  assert.deepEqual(await fake().sr.confirm({ ...memphis, competition: 'Euroleague' }), { ok: true, note: null }); // not NBA: no call at all
});

test('sportradar: stops calling at the monthly cap (kept in the bet log), counts again next month', async () => {
  const { sr, calls, store, tick } = fake();
  sr.monthly = 2;
  await sr.confirm(memphis); // schedule of 12-08 + boxscore = 2 calls
  assert.deepEqual(store.data.sportradar, { month: '2026-12', used: 2 });
  tick(120_000);
  const c = await sr.confirm(memphis);
  assert.deepEqual(c, { ok: true, note: null }); // cap reached: hedges go ahead on Betika alone
  assert.equal(calls.length, 2);
  tick(30 * 86400_000); // January
  assert.equal(sr.usage().used, 0);
  assert.equal((await sr.confirm(memphis)).ok, true);
  assert.equal(calls.length, 3);
});
