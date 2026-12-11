import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveBoard, runningBets, standing } from '../src/hedge.js';
import { liveStats } from '../src/betika/api.js';

const NOW = new Date('2026-12-09T20:00:00Z');
const game = { sport: 'soccer', parentMatchId: '77', liveMatchId: '5', live: true, home: 'Arsenal', away: 'Real Madrid', competition: 'UEFA Champions League',
  clock: '67:12', period: '2nd half', score: '1:0', htScore: '1:0', periodScores: [{ n: '1', score: '1:0' }, { n: '2', score: '0:0' }],
  stats: { corners: [5, 3], yellow: [1, 2], red: [0, 0] } };
const bet = (market, label, o = {}) => ({ key: `k${market}${label}`, at: '2026-12-09T18:30:00Z', live: true, status: 'placed', stake: 100, odds: 2,
  matchup: 'Arsenal vs Real Madrid', selection: `${label} (${market})`, betika: { sport: 'soccer', parentMatchId: '77', market, label },
  grade: { sport: 'soccer_manual', commenceTime: '2026-12-09T19:00:00Z', homeTeam: 'Arsenal', awayTeam: 'Real Madrid', winningsTax: 0 }, ...o });

test('live bets: how each bet stands from the score', () => {
  const s = (m, l, sc = '1:0') => standing(bet(m, l), { ...game, score: sc })?.text ?? null;
  assert.equal(s('1X2', '1'), 'winning now');
  assert.equal(s('1X2', '2'), 'losing now');
  assert.equal(s('1X2', 'X', '1:1'), 'level - a draw wins it');
  assert.equal(s('1X2', '1', '1:1'), 'level');
  assert.equal(s('DOUBLE CHANCE', 'X/2', '0:1'), 'winning now');
  assert.equal(s('DRAW NO BET', '1', '0:0'), 'level - stake back if it ends so');
  assert.equal(s('TOTAL', 'OVER 2.5'), 'needs 2 goals more (1 so far)');
  assert.equal(s('TOTAL', 'OVER 0.5'), 'won already (1)');
  assert.equal(s('TOTAL', 'UNDER 2.5'), '1 goal more allowed (1 so far)');
  assert.equal(s('TOTAL', 'UNDER 1.5'), 'no more allowed (1 so far)');
  assert.equal(s('TOTAL', 'UNDER 0.5'), 'lost (1, over the line)');
  assert.equal(s('1ST HALF - TOTAL', 'OVER 0.5'), null); // a half market: the full score can't tell
  assert.equal(standing(bet('1X2', '1'), { ...game, score: null }), null);
});

test('live bets: games in play with stats and every running bet on them (hedges marked); settled and not-live left out', () => {
  const own = bet('1X2', '1', { hedgedBy: 'h1' });
  const hedge = bet('1X2', '2', { key: 'h1', hedgeOf: [own.key], autoHedge: true, manual: true, stake: 50, odds: 4 });
  const typed = bet('TOTAL', 'OVER 2.5', { manual: true });
  const settled = bet('TOTAL', 'UNDER 3.5', { profit: 90, result: 'won' });
  const other = bet('1X2', '1', { key: 'o', betika: { sport: 'soccer', parentMatchId: '99', market: '1X2', label: '1' }, matchup: 'Chelsea vs Spurs',
    grade: { sport: 'soccer_manual', commenceTime: '2026-12-09T21:00:00Z', homeTeam: 'Chelsea', awayTeam: 'Spurs' } });
  const all = [own, hedge, typed, settled, other];
  assert.equal(runningBets(all, NOW).includes(hedge), true);
  const [g, ...rest] = liveBoard(all, [game, { ...game, parentMatchId: '99', home: 'Chelsea', away: 'Spurs', live: false }], NOW);
  assert.equal(rest.length, 0); // Chelsea vs Spurs not in play yet
  assert.deepEqual([g.home, g.away, g.clock, g.period, g.score, g.htScore], ['Arsenal', 'Real Madrid', '67:12', '2nd half', '1:0', '1:0']);
  assert.deepEqual(g.stats.corners, [5, 3]);
  assert.deepEqual(g.bets.map((b) => [b.kind, b.hedged, b.toWin, b.standing?.tone]), [
    ['bot', true, 100, 'good'], ['auto-hedge', false, 150, 'bad'], ['yours', false, 100, 'even']]);
});

test('betika live feed: half-time and period scores; corners and cards for soccer only', () => {
  const m = { ht_score: '1:0', set_score: [{ set: '1', score: '1:0' }, { set: '2', score: '-:-' }], home_corners: 5, away_corners: '3',
    home_yellow_card: 1, away_yellow_card: 2, home_red_card: 0, away_red_card: 1 };
  assert.deepEqual(liveStats(m, 'soccer'), { htScore: '1:0', periodScores: [{ n: '1', score: '1:0' }], stats: { corners: [5, 3], yellow: [1, 2], red: [0, 1] } });
  assert.deepEqual(liveStats({ ht_score: '-:-', set_score: null }, 'basketball'), { htScore: null, periodScores: [], stats: null });
});

test('live score extras never replace the 1st half / quarter markets (attach must not crash)', async () => {
  const { attachBetikaOdds } = await import('../src/betika/odds.js');
  const start = new Date(Date.now() - 3600_000);
  const rec = { sport: 'basketball', competition: 'NCAA', home: 'Weber State', away: 'Washington St', start, parentMatchId: '1',
    winner: [1.8, 2.0], live: true, periods: { q1: { totals: [], teamTotals: { home: [], away: [] } } },
    ...liveStats({ set_score: [{ set: 1, score: '20:18' }] }, 'basketball') };
  const ev = { id: 'e', sport_key: 'basketball_ncaab', commence_time: start.toISOString(), home_team: 'Weber State Wildcats', away_team: 'Washington St Cougars', bookmakers: [] };
  assert.equal(attachBetikaOdds([ev], [rec], new Date(), { live: true }).matched, 1);
  assert.deepEqual(rec.periodScores, [{ n: '1', score: '20:18' }]);
});

test('live bets: soccer goals-model bets (both teams to score, team totals, combos) show how they stand', () => {
  const prop = (market, label, rule, homeTeam = 'Arsenal', awayTeam = 'Real Madrid') => bet(market, label,
    { grade: { sport: 'soccer_epl', market: 'soccer_props', rule, commenceTime: '2026-12-09T19:00:00Z', homeTeam, awayTeam } });
  const s = (b, sc = '1:0') => standing(b, { ...game, score: sc })?.text ?? null;
  const gg = prop('BOTH TEAMS TO SCORE (GG/NG)', 'YES', { btts: true });
  assert.equal(s(gg), 'needs 1 away goal more');
  assert.equal(s(gg, '1:1'), 'won already');
  assert.equal(s(prop('BOTH TEAMS TO SCORE (GG/NG)', 'NO', { btts: false }), '0:0'), 'winning now');
  assert.equal(s(prop('BOTH TEAMS TO SCORE (GG/NG)', 'NO', { btts: false }), '2:1'), 'lost');
  assert.equal(s(prop('REAL MADRID TOTAL', 'OVER 1.5', { team: { side: 'A', line: 1.5, over: true } })), 'needs 2 away goals more');
  assert.equal(s(prop('1X2 & TOTAL', 'X & OVER 2.5', { res: ['D'], total: { line: 2.5, over: true } })), 'needs 3 goals more');
  assert.equal(s(prop('MULTIGOALS', '2-3', { range: [2, 3] }), '4:0'), 'lost');
  // the sharp book lists the teams the other way round: the rule's home side is Betika's away side
  const swapped = prop('REAL MADRID CLEAN SHEET', 'YES', { zero: 'A' }, 'Real Madrid', 'Arsenal');
  assert.equal(s(swapped, '0:0'), 'winning now');
  assert.equal(s(swapped, '1:0'), 'lost');
  // typed on Betika, no saved rule: both teams to score still shows
  assert.equal(s(bet('BOTH TEAMS TO SCORE (GG/NG)', 'YES')), 'needs 1 away goal more');
});
