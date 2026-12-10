import test from 'node:test';
import assert from 'node:assert/strict';
import { historyBets, timesOf, teamsNamed, findUnconfirmed, settleUnconfirmed, covers } from '../src/betika/unconfirmed.js';

const hist = (id, stake, created, odds, teams = '') => ({ short_bet_id: id, bet_id: `9${id.length}${stake}`, bet_amount: String(stake), created, total_odd: String(odds), status: '1', betStatus: { text: 'Won' }, matches: [{ home_team: teams.split('|')[0] ?? '', away_team: teams.split('|')[1] ?? '' }] });

test('history bets are found in nested replies, once each', () => {
  const items = historyBets([{ bets: [hist('AAA111', 40, '2026-11-29 21:20:40', 2.7)] }, { data: { bets: [hist('AAA111', 40, 'x', 1), hist('BBB222', 40, 'y', 2)] } }]);
  assert.deepEqual(items.map((o) => o.short_bet_id), ['AAA111', 'BBB222']);
});

test('times without a zone are read as Kenyan time and as UTC', () => {
  const [eat, utc] = timesOf({ created: '2026-11-29 21:20:40' });
  assert.equal(eat.toISOString(), '2026-11-29T18:20:40.000Z');
  assert.equal(utc.toISOString(), '2026-11-29T21:20:40.000Z');
  assert.equal(timesOf({ created: '2026-11-29T18:20:40Z' }).length, 1);
});

test('team names: distinctive words count, filler words do not', () => {
  assert.equal(teamsNamed('Loyola (Chi) Ramblers @ Massachusetts Minutemen', 'massachusetts v loyola chicago'), 2);
  assert.equal(teamsNamed('Kennesaw St Owls @ Georgia St Panthers', 'state university georgia'), 1);
  assert.equal(teamsNamed('Miami Heat @ Cleveland Cavaliers', 'boston celtics'), 0);
});

test('an unconfirmed bet is matched by stake, time and odds; a near twin is left alone', () => {
  const b1 = { at: '2026-11-29T18:20:35Z', matchup: 'Loyola (Chi) Ramblers @ Massachusetts Minutemen', stake: 40, odds: 2.7, live: true, status: 'unknown' };
  const b2 = { at: '2026-11-29T19:20:01Z', matchup: 'Dartmouth Big Green @ Appalachian St Mountaineers', stake: 40, odds: 1.32, live: true, status: 'unknown' };
  const items = [hist('AAA111', 40, '2026-11-29 21:20:50', 2.7, 'Massachusetts|Loyola Chicago'), // EAT time
    hist('CCC333', 40, '2026-11-29 22:20:30', 1.32), hist('DDD444', 40, '2026-11-29 22:21:00', 1.33)]; // two equal fits for b2
  const found = findUnconfirmed(items, [b1, b2]);
  assert.equal(found.get(b1).short_bet_id, 'AAA111');
  assert.equal(found.has(b2), false);
});

test('settle: found bets get the ticket; missing ones are "not placed" only when the stake field is proven', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  const known = [{ betId: 'K1', stake: 40, live: true, status: 'placed', at: '2026-11-20T10:00:00Z' }, { betId: 'K2', stake: 40, live: true, status: 'placed', at: '2026-11-21T10:00:00Z' }];
  const hit = { at: '2026-11-29T18:20:35Z', matchup: 'Rice Owls @ Arkansas St Red Wolves', stake: 40, odds: 2, live: true, status: 'unknown' };
  const miss = { at: '2026-11-29T20:46:13Z', matchup: 'Miami Heat @ Cleveland Cavaliers', stake: 40, odds: 1.9, live: true, status: 'unknown' };
  const items = [hist('K1', 40, '2026-11-20 13:00:00', 1.9), hist('K2', 40, '2026-11-21 13:00:00', 2.1), hist('NEW1', 40, '2026-11-29 21:20:45', 2.0, 'Arkansas State|Rice')];
  assert.equal(covers(items, hit.at), true);
  const bets = [...known, hit, miss];
  const r = settleUnconfirmed(bets, items, { now });
  assert.deepEqual([r.confirmed, r.notPlaced, r.stakeTrusted], [1, 1, true]);
  assert.equal(hit.status, 'placed'); assert.equal(hit.betId, 'NEW1');
  assert.equal(miss.status, 'not_placed'); assert.equal(miss.statusWas, 'unknown');
  // the stake field disagrees with known tickets (e.g. stake after tax): nothing is called "not placed"
  const miss2 = { ...miss, status: 'unknown' };
  const r2 = settleUnconfirmed([...known.map((b) => ({ ...b })), miss2], items.map((o) => ({ ...o, bet_amount: '35' })), { now });
  assert.equal(r2.notPlaced, 0); assert.equal(miss2.status, 'unknown');
});

test('recentHistory asks Betika straight from Node with My Bets\' own request; a refused login drops it', async () => {
  const { BetikaClient } = await import('../src/betika/client.js');
  const sent = [];
  const fetchImpl = async (url, opts) => { sent.push({ url, h: opts.headers, b: JSON.parse(opts.body) }); return { ok: true, status: 200, json: async () => ({ bets: [] }) }; };
  const c = new BetikaClient({ fetchImpl, log: {} });
  assert.equal(await c.recentHistory(), null); // My Bets not opened yet
  c.lastHistoryRequest = { url: 'https://api.betika.com/v1/uo/bethistory', body: JSON.stringify({ token: 't', period: 'ACTIVE', page: '1' }), headers: { authorization: 'Bearer x', cookie: 'no' } };
  assert.equal((await c.recentHistory()).length, 2);
  assert.deepEqual(sent.map((x) => x.b.period), ['ACTIVE', 'WEEK']);
  assert.equal(sent[0].h.authorization, 'Bearer x'); assert.equal(sent[0].h.cookie, undefined);
  c.fetchImpl = async () => ({ ok: false, status: 401 });
  assert.equal(await c.recentHistory(), null);
  assert.equal(c.lastHistoryRequest, null);
});

test('the quick check confirms found bets but never calls one "not placed"', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  const known = [{ betId: 'K1', stake: 40, live: true, status: 'placed', at: '2026-12-10T05:00:00Z' }, { betId: 'K2', stake: 40, live: true, status: 'placed', at: '2026-12-10T05:10:00Z' }];
  const old = { at: '2026-12-10T06:00:00Z', matchup: 'A @ B', stake: 40, odds: 2, live: true, status: 'unknown' };
  const items = [{ short_bet_id: 'K1', bet_amount: '40', created: '2026-12-10 08:00:00', total_odd: '2' }, { short_bet_id: 'K2', bet_amount: '40', created: '2026-12-10 08:10:00', total_odd: '2' },
    { short_bet_id: 'Z', bet_amount: '10', created: '2026-12-10 07:00:00', total_odd: '3' }];
  const r = settleUnconfirmed([...known, old], items, { now, markMissing: false });
  assert.equal(r.notPlaced, 0); assert.equal(old.status, 'unknown');
});
