import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchLiveEvents } from '../src/bot.js';
import { makeSettings } from '../src/config.js';

test('LIVE_LEAGUES: live credits only on the leagues chosen', async () => {
  const now = Date.now();
  const asked = [];
  const api = {
    getSports: async () => ['basketball_nba', 'basketball_ncaab', 'basketball_euroleague'].map((key) => ({ key, active: true, group: 'Basketball' })),
    getEvents: async (key) => [{ id: key, sport_key: key, commence_time: new Date(now - 30 * 60_000).toISOString() }],
    getOdds: async (key) => { asked.push(key); return [{ id: key, sport_key: key, commence_time: new Date(now - 30 * 60_000).toISOString(), bookmakers: [] }]; },
  };
  const quiet = { info() {}, warn() {}, error() {} };
  const s = makeSettings({ sports: ['basketball_nba', 'basketball_ncaab', 'basketball_euroleague'], liveSports: ['basketball'], liveLeagues: ['basketball_nba', 'basketball_ncaab'] });
  await fetchLiveEvents(api, s, quiet);
  assert.deepEqual(asked.sort(), ['basketball_nba', 'basketball_ncaab']);
  asked.length = 0;
  await fetchLiveEvents(api, { ...s, liveLeagues: [] }, quiet); // none chosen: every league, as before
  assert.equal(asked.length, 3);
});
