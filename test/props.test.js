import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findPlayer, gradeProp, onePerPlayer, playerAlreadyBet, plainName, propsDue, settleProps } from '../src/props.js';
import { toEvents } from '../src/oddsPapi.js';
import { parseKey, propMarkets } from '../src/books/betgr8.js';
import { scanEvent } from '../src/scanner.js';
import { makeSettings } from '../src/config.js';
import { Store } from '../src/store.js';

const quiet = { info() {}, warn() {}, error() {} };

test('OddsPapi player props: basketball over/unders kept with the player name and Sportradar id (only when asked)', () => {
  const markets = {
    111682: { marketId: 111682, playerProp: true, sportId: 11, handicap: 17.5, period: 'result', marketType: 'playertotals-points',
      outcomes: [{ outcomeId: 111682, outcomeName: 'Over' }, { outcomeId: 111683, outcomeName: 'Under' }] },
    900: { marketId: 900, playerProp: true, sportId: 11, handicap: 4.5, period: 'p1', marketType: 'playertotals-points', outcomes: [{ outcomeId: 900, outcomeName: 'Over' }] },
  };
  const pl = (price) => ({ players: { 1300846: { active: true, playerName: 'Young, Trae', price } } });
  const fx = [{ fixtureId: 'f1', statusId: 0, sportId: 11, tournamentId: 132, participant1Id: 1, participant2Id: 2, startTime: '2026-12-14T00:00:00Z',
    bookmakerOdds: { 'pinnacle+30': { bookmakerIsActive: true, markets: { 111682: { outcomes: { 111682: pl(1.9), 111683: pl(1.95) } }, 900: { outcomes: { 900: pl(2) } } } } } }];
  const opts = { markets, participants: { 1: 'Atlanta Hawks', 2: 'Boston Celtics' }, tournaments: { 132: { categoryName: 'USA', tournamentName: 'NBA' } }, groupBySportId: { 11: 'basketball' } };
  assert.equal(toEvents(fx, opts).length, 0); // off by default: nothing but props here, so no event
  const [ev] = toEvents(fx, { ...opts, playerProps: true });
  const m = ev.bookmakers[0].markets.find((x) => x.key === 'player_points');
  assert.deepEqual(m.outcomes, [
    { name: 'Over', price: 1.9, point: 17.5, description: 'Young, Trae', playerId: '1300846' },
    { name: 'Under', price: 1.95, point: 17.5, description: 'Young, Trae', playerId: '1300846' },
  ]); // the 1st-half one (p1) is left out
});

test('Betgr8 player props: keys read, named like the sharp book by Sportradar id, priced for the bet slip', () => {
  assert.deepEqual(parseKey('2039_12@sr:player:1300846_19.5'), { market: 2039, sel: 12, playerId: '1300846', line: 19.5 });
  const prices = {
    '2039_12@sr:player:1300846_19.5': { v: 2.1, p: { 'sr:player:1300846': 'Young, Trae' } },
    '2039_13@sr:player:1300846_19.5': { v: 1.7, p: { 'sr:player:1300846': 'Young, Trae' } },
    '2134_12@sr:player:608216_36.5': { v: 1.84, p: { 'sr:player:608216': 'Davis, Anthony' } },
    '2127_973@sr:player:607388_5.5': { v: 4.4, p: { 'sr:player:607388': 'Schroder, Dennis' } }, // combo: not used
    '2039_12@sr:player:999_9.5': { v: -1, p: {} },                                                // suspended
  };
  const m = Object.fromEntries(propMarkets('77', prices, new Map([['1300846', 'Young, Trae']])).map((x) => [x.key, x.outcomes]));
  assert.deepEqual(Object.keys(m).sort(), ['player_points', 'player_pra']);
  assert.deepEqual(m.player_points[0], { name: 'Over', point: 19.5, description: 'Young, Trae', playerId: '1300846', price: 2.1,
    ref: { game: '77', key: '2039_12@sr:player:1300846_19.5', odds: 2.1 } });
  assert.equal(m.player_pra[0].description, 'Davis, Anthony');
});

test('Props in the scanner: need 6%, one per player per game, carry the player id', () => {
  const now = new Date('2026-12-13T20:00:00Z');
  const iso = now.toISOString();
  const pin = (player, id, point, over, under) => [{ name: 'Over', point, price: over, description: player, playerId: id }, { name: 'Under', point, price: under, description: player, playerId: id }];
  const ev = { id: 'g1', sport_key: 'basketball_nba', home_team: 'Boston Celtics', away_team: 'Atlanta Hawks', commence_time: '2026-12-14T00:00:00Z', bookmakers: [
    { key: 'pinnacle', last_update: iso, markets: [
      { key: 'player_points', last_update: iso, outcomes: [...pin('Young, Trae', '1', 19.5, 1.95, 1.95), ...pin('Brown, Jaylen', '2', 22.5, 1.95, 1.95)] },
      { key: 'player_pra', last_update: iso, outcomes: pin('Young, Trae', '1', 35.5, 1.95, 1.95) },
    ] },
    { key: 'betgr8', last_update: iso, markets: [
      { key: 'player_points', last_update: iso, outcomes: [...pin('Young, Trae', '1', 19.5, 2.2, 1.6), ...pin('Brown, Jaylen', '2', 22.5, 2.05, 1.7)] },
      { key: 'player_pra', last_update: iso, outcomes: pin('Young, Trae', '1', 35.5, 2.3, 1.55) },
    ] },
  ] };
  const s = makeSettings({ betikaEnabled: false, ownFeedBooks: ['betgr8'], minEv: 0.02, propsMinEv: 0.06, winningsTax: {}, maxLineAgeSeconds: 300, altTotals: false, teamTotals: false, soccerModel: false });
  const opps = scanEvent(ev, s, now);
  // fair 50%: Young points 2.2 = +10%, Young PRA 2.3 = +15% (same player: only the better one), Brown 2.05 = +2.5% (< 6%)
  assert.deepEqual(opps.map((o) => [o.market, o.description, o.outcome, o.playerId]), [['player_pra', 'Young, Trae', 'Over', '1']]);
  assert.equal(scanEvent(ev, { ...s, propsMinEv: 0.02 }, now).filter((o) => o.description === 'Brown, Jaylen').length, 1);
  assert.equal(onePerPlayer([{ market: 'h2h', eventId: 'g1', ev: 0.1 }, { market: 'h2h', eventId: 'g1', ev: 0.2 }]).length, 2); // game lines untouched
});

test('One prop per player per game across scans: a placed prop blocks the same player, not others', () => {
  const bets = [{ live: true, status: 'placed', grade: { market: 'player_points', eventId: 'g1', playerId: '1', description: 'Young, Trae' } }];
  assert.equal(playerAlreadyBet(bets, { market: 'player_pra', eventId: 'g1', playerId: '1', description: 'Young, Trae' }), true);
  assert.equal(playerAlreadyBet(bets, { market: 'player_pra', eventId: 'g2', playerId: '1', description: 'Young, Trae' }), false);
  assert.equal(playerAlreadyBet(bets, { market: 'player_points', eventId: 'g1', playerId: '2', description: 'Brown, Jaylen' }), false);
  assert.equal(playerAlreadyBet(bets, { market: 'totals', eventId: 'g1' }), false);
  assert.equal(playerAlreadyBet([{ ...bets[0], status: 'rejected' }], { market: 'player_pra', eventId: 'g1', playerId: '1' }), false);
});

test('Grading props from the box score: over/under, exact line is a push, did not play is a push', () => {
  const st = { points: 20, rebounds: 9, assists: 7, three_points_made: 3, steals: 1, blocks: 0 };
  const g = (market, outcome, point) => ({ market, outcome, point });
  assert.equal(gradeProp(g('player_points', 'Over', 19.5), { played: true, statistics: st }), 'won');
  assert.equal(gradeProp(g('player_points', 'Under', 19.5), { played: true, statistics: st }), 'lost');
  assert.equal(gradeProp(g('player_pra', 'Over', 36.5), { played: true, statistics: st }), 'lost'); // 36
  assert.equal(gradeProp(g('player_pr', 'Under', 29.5), { played: true, statistics: st }), 'won');  // 29
  assert.equal(gradeProp(g('player_threes', 'Over', 3), { played: true, statistics: st }), 'push');
  assert.equal(gradeProp(g('player_points', 'Over', 19.5), { played: false, statistics: {} }), 'push');
  assert.equal(gradeProp(g('player_points', 'Over', 19.5), null), 'push');
  assert.equal(plainName('Young, Trae'), 'trae young');
  const summary = { home: { players: [{ full_name: 'Trae Young', sr_id: 'sr:player:1300846', played: true, statistics: st }] }, away: { players: [] } };
  assert.equal(findPlayer(summary, { playerId: '1300846' }).full_name, 'Trae Young');
  assert.equal(findPlayer(summary, { description: 'Young, Trae' }).full_name, 'Trae Young'); // no id: by name
});

test('settleProps: placed props settled from Sportradar, with payout; nothing when Sportradar is off', async () => {
  const store = new Store(':memory:');
  const now = Date.parse('2026-12-14T08:00:00Z');
  store.data.bets.push({ live: true, status: 'placed', stake: 40, odds: 2.2, grade: { sport: 'basketball_nba', eventId: 'g1', commenceTime: '2026-12-14T00:00:00Z',
    homeTeam: 'Boston Celtics', awayTeam: 'Atlanta Hawks', market: 'player_points', outcome: 'Over', point: 19.5, description: 'Young, Trae', playerId: '1300846', winningsTax: 0 } });
  const calls = [];
  const radar = { enabled: true, findGame: async (rec) => { calls.push(rec.home); return 'sr-game'; },
    get: async () => ({ status: 'closed', home: { players: [{ full_name: 'Trae Young', sr_id: 'sr:player:1300846', played: true, statistics: { points: 24 } }] }, away: { players: [] } }) };
  assert.deepEqual(await settleProps(radar, store, quiet, now), { settled: 1 });
  const b = store.data.bets[0];
  assert.equal(b.result, 'won');
  assert.equal(b.profit, 48);
  assert.equal(b.finalScore, 'Young, Trae: 24');
  assert.deepEqual(await settleProps({ enabled: false }, store, quiet, now), { settled: 0 });
});

test('propsDue: an NBA game soon and requests left today', () => {
  const s = makeSettings({ propsWindowMinutes: 120, propsMaxRequestsPerDay: 4 });
  const now = Date.parse('2026-12-13T22:30:00Z');
  const store = new Store(':memory:');
  const nba = [{ sport_key: 'basketball_nba', commence_time: '2026-12-14T00:00:00Z' }];
  assert.equal(propsDue(nba, s, store, now), true);
  assert.equal(propsDue([{ sport_key: 'basketball_euroleague', commence_time: '2026-12-14T00:00:00Z' }], s, store, now), false);
  assert.equal(propsDue([{ sport_key: 'basketball_nba', commence_time: '2026-12-14T03:00:00Z' }], s, store, now), false); // too far off
  store.data.propsRequests = { day: new Date(now).toDateString(), n: 4 };
  assert.equal(propsDue(nba, s, store, now), false);
});
