import test from 'node:test';
import assert from 'node:assert/strict';
import { SportsDesk, aboutGames, gameLine } from '../src/sportsDesk.js';
import { ManualBets } from '../src/manualBet.js';
import { events } from '../src/notifier.js';
import { forBrain, answer } from '../src/assistant.js';

const now = new Date('2026-12-10T15:00:00Z');
const feed = {
  calls: 0,
  async matches(sp) { this.calls++; return sp === 'soccer'
    ? [{ parentMatchId: '1', home: 'Arsenal', away: 'Chelsea', start: new Date('2026-12-10T17:30:00Z'), competition: 'Premier League', category: 'England', winner: [1.9, 4.1], draw: 3.6 },
      { parentMatchId: '2', home: 'Gor Mahia', away: 'AFC Leopards', start: new Date('2026-12-11T12:00:00Z'), competition: 'FKF Premier League', winner: [2.1, 3.4], draw: 3 }]
    : [{ parentMatchId: '3', home: 'Los Angeles Lakers', away: 'Boston Celtics', start: new Date('2026-12-11T03:00:00Z'), competition: 'NBA', winner: [1.8, 2.05] }]; },
  async liveMatches(sp) { return sp === 'basketball' ? [{ parentMatchId: '9', home: 'Real Madrid', away: 'Olympiacos', score: '61:58', period: 'Q3', clock: '04:12', competition: 'Euroleague', live: true }] : []; },
};

test('Jarvis gets the games a question names, live or upcoming, with Betika prices', async () => {
  const desk = new SportsDesk({ feed, sports: ['soccer', 'basketball'], clock: () => now });
  const lakers = await desk.brief('when do the lakers play?');
  assert.match(lakers[0], /1 live games and 3 starting/);
  assert.match(lakers[1], /NBA: Los Angeles Lakers v Boston Celtics - Betika 1\.80\/2\.05/);
  const live = await desk.brief("what's the real madrid score");
  assert.equal(live[1], 'LIVE Euroleague: Real Madrid 61-58 Olympiacos (Q3 04:12)');
  const tonight = await desk.brief("who's playing tonight?");
  assert.ok(tonight.some((l) => /Arsenal v Chelsea - Betika 1\.90\/3\.60\/4\.10/.test(l)));
  assert.ok(tonight.every((l) => !/Gor Mahia/.test(l))); // tomorrow, past the 12-hour general list
  assert.deepEqual(await desk.brief('explain photosynthesis'), []);
  const before = feed.calls; await desk.brief('arsenal'); assert.equal(feed.calls, before); // cached
});

test('game questions go to the brain; questions about your bets stay', () => {
  const ctx = { accounts: [{ name: 'main', store: { data: { bets: [] } }, s: {} }], state: {} };
  assert.equal(aboutGames("who's playing tonight"), true);
  assert.equal(forBrain("who's playing tonight", answer("who's playing tonight", ctx)), true);
  assert.equal(forBrain('arsenal score', answer('arsenal score', ctx)), true);
  assert.equal(forBrain('my live bets', answer('my live bets', ctx)), false);
  assert.equal(gameLine({ live: true, home: 'A', away: 'B', score: '1:0' }), 'LIVE A 1-0 B');
});

test('live commentary: speaks on a change, not on first sight; no chatter within 3 minutes', async () => {
  let t = +now;
  const mb = new ManualBets({ s: {}, store: { data: { bets: [] } }, client: null, feed: {}, clock: () => new Date(t), log: {} });
  const board = (tone, text, score) => [{ id: 'g1', home: 'Lakers', away: 'Celtics', score, period: 'Q3', clock: '05:00',
    bets: [{ selection: 'Lakers', kind: 'yours', hedged: false, standing: { tone, text } }] }];
  mb.liveBoard = async () => board('good', 'winning now', '80:70');
  assert.deepEqual(await mb.commentary(), []); // first sight
  t += 60_000; mb.liveBoard = async () => board('bad', 'losing now', '80:84');
  const n = events.length;
  assert.deepEqual(await mb.commentary(), []); // within 3 minutes of the last word on it
  t += 3 * 60_000;
  const said = await mb.commentary();
  assert.deepEqual(said, ['Heads up: your bet on Lakers is losing now - Lakers 80-84 Celtics, Q3 05:00.']);
  assert.equal(events.length, n + 1);
  t += 4 * 60_000; mb.liveBoard = async () => board('good', 'winning now', '90:88');
  assert.match((await mb.commentary())[0], /^Good news: your bet on Lakers is winning now again/);
  mb.liveBoard = async () => [];
  await mb.commentary(); assert.equal(mb.standings.size, 0); // game over: forgotten
});

test('a competition named gets its games', async () => {
  const desk = new SportsDesk({ feed, sports: ['soccer', 'basketball'], clock: () => now });
  const pl = await desk.brief('is there any premier league football today?');
  assert.ok(pl.some((l) => /England Premier League: Arsenal v Chelsea/.test(l)), pl.join('\n'));
  const nba = await desk.brief('any nba games tonight?');
  assert.ok(nba.some((l) => /NBA: Los Angeles Lakers/.test(l)), nba.join('\n'));
  assert.equal(aboutGames('is there any premier league football today?'), true);
});

test('simulated games are left out', async () => {
  const fake = { async matches() { return [{ parentMatchId: 'v', home: 'Rennes SRL', away: 'Zagreb SRL', start: new Date('2026-12-10T16:00:00Z'), competition: 'UEFA Europa League', category: 'Simulated Reality League', winner: [2, 3] }]; }, async liveMatches() { return []; } };
  const desk = new SportsDesk({ feed: fake, sports: ['soccer'], clock: () => now });
  assert.equal((await desk.all()).upcoming.length, 0);
});
