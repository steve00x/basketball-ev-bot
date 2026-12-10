import test from 'node:test';
import assert from 'node:assert/strict';
import { openBets, quickCheck, resultLine } from '../src/betika/unconfirmed.js';

const now = new Date('2026-12-10T18:00:00Z');
const ago = (min) => new Date(+now - min * 60_000).toISOString();
const ticket = (id, text, possibleWin) => ({ short_bet_id: id, bet_id: `77${id}`, bet_amount: '50', possible_win: String(possibleWin), created: '2026-12-10 20:00:00', total_odd: '2.0', betStatus: { text } });

test('open bets: placed, with a ticket, unsettled, 20 minutes to 3 days old', () => {
  const bets = [
    { live: true, status: 'placed', betId: 'A1', at: ago(30) },
    { live: true, status: 'placed', betId: 'A2', at: ago(5) },                         // too new
    { live: true, status: 'placed', betId: 'A3', at: ago(60), betikaStatus: 'won' },   // already settled
    { live: true, status: 'unknown', at: ago(60) },                                    // no ticket
    { live: true, status: 'placed', betId: 'A4', at: ago(5 * 24 * 60) },              // too old
    { live: false, status: 'placed', betId: 'A5', at: ago(60) },                       // dry run
  ];
  assert.deepEqual(openBets(bets, { now }).map((b) => b.betId), ['A1']);
});

test('quick check records Betika results and lists only the newly settled bets', () => {
  const bets = [
    { live: true, status: 'placed', betId: 'W1', stake: 50, odds: 2, selection: 'Lakers', matchup: 'Lakers vs Celtics', at: ago(120) },
    { live: true, status: 'placed', betId: 'L1', stake: 50, odds: 2, selection: 'Heat', matchup: 'Heat vs Bulls', at: ago(120) },
    { live: true, status: 'placed', betId: 'P1', stake: 50, odds: 2, selection: 'Nets', matchup: 'Nets vs Knicks', at: ago(30) },
  ];
  const bodies = [{ data: [ticket('W1', 'Won', 100), ticket('L1', 'Lost', 100), ticket('P1', 'Pending', 100)] }];
  const r = quickCheck(bets, bodies, { now });
  assert.deepEqual(r.settled.map((b) => b.betId), ['W1', 'L1']);
  assert.equal(bets[0].betikaStatus, 'won');
  assert.equal(bets[1].betikaProfit, -50);
  assert.equal(bets[2].betikaStatus, undefined);
  assert.equal(resultLine(bets[1]), 'Result: Heat (Heat vs Bulls) lost - -KES 50');
  assert.match(resultLine(bets[0]), /^Result: Lakers \(Lakers vs Celtics\) won - \+KES \d+$/);
  // a second look announces nothing new
  assert.deepEqual(quickCheck(bets, bodies, { now }).settled, []);
});

test('void bets read as stake back', () => {
  assert.equal(resultLine({ selection: 'Nets', betikaStatus: 'void', betikaProfit: 0 }), 'Result: Nets void - stake back');
});
