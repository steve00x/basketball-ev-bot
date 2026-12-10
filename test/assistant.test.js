import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answer, periodOf } from '../src/assistant.js';
import { startDashboard } from '../src/dashboard.js';
import { makeSettings } from '../src/config.js';
import { Store } from '../src/store.js';

const now = new Date('2026-11-28T20:00:00');
const bet = (o) => ({ live: true, status: 'placed', stake: 40, ev: 0.05, odds: 2.1, fairProb: 0.5, matchup: 'Lakers @ Celtics', selection: 'Lakers +4.5',
  grade: { sport: 'basketball_nba', market: 'spreads', commenceTime: o.at }, ...o });
function ctx(extra = {}) {
  const store = new Store(':memory:');
  store.data.bets = [
    bet({ at: '2026-11-28T10:00:00', betId: 'LR3HDC', result: 'won', profit: 44, finalScore: '101-99' }),
    bet({ at: '2026-11-28T11:00:00', betId: 'AB12CD', result: 'lost', profit: -40, matchup: 'Arsenal v Chelsea', selection: 'Over 2.5',
      grade: { sport: 'soccer_epl', market: 'totals', commenceTime: '2026-11-28T12:00:00' } }),
    bet({ at: '2026-11-27T11:00:00', betId: 'OLD999', result: 'lost', profit: -40 }),
    bet({ at: '2026-11-28T18:00:00', betId: 'OPEN11' }),
    { at: '2026-11-28T19:00:00', live: true, status: 'price_moved', stake: 40, matchup: 'X @ Y', selection: 'X' },
  ];
  const s = makeSettings({ betikaLive: true, betikaPassword: 'hunter2secret', oddsPapiKey: 'abcdefKEY123', betikaPhone: '0712345678', betikaFixedStake: 40 });
  const dad = new Store(':memory:');
  dad.data.bets = [bet({ at: '2026-11-28T09:00:00', betId: 'DAD111', result: 'won', profit: 50 })];
  return { accounts: [{ name: 'main', store, s }, { name: 'dad', store: dad, s }], state: { mode: {}, lastScan: { at: '2026-11-28T19:55:00', kind: 'full', found: 0 },
    closest: 'Lakers ML (Lakers @ Celtics) @ Betika 1.9: 1.2% EV', scans: 12, credits: 15000 }, now, ...extra };
}
const text = (r) => [r.title, ...r.lines].join('\n');

test('assistant: today vs yesterday vs all time results', () => {
  const t = text(answer('How am I doing today?', ctx()));
  assert.match(t, /today/); assert.match(t, /3 real bets: 2 settled \(1 won, 1 lost\), 1 still open/); assert.match(t, /\+KES 4 on KES 80/);
  assert.match(text(answer('results yesterday', ctx())), /1 real bet: 1 settled \(0 won, 1 lost\)/);
  assert.match(text(answer('profit', ctx())), /4 real bets/);
  assert.equal(periodOf('this week', now).label, 'the last 7 days');
});

test('assistant: another account by name, and the dashboard\'s current account', () => {
  assert.match(text(answer("How is dad's account doing today?", ctx())), /Dad[\s\S]*1 real bet: 1 settled \(1 won/);
  assert.match(text(answer('how am i doing today', ctx({ account: 'dad' }))), /Dad/);
});

test('assistant: ticket lookup, open bets, why no bets, losing, balance', () => {
  const t = text(answer('ticket LR3HDC', ctx()));
  assert.match(t, /Lakers \+4.5/); assert.match(t, /won \(101-99\), \+KES 44/); assert.match(t, /fair 2.00/);
  assert.match(text(answer('open bets', ctx())), /OPEN11/);
  const w = text(answer('why no bets?', ctx()));
  assert.match(w, /found 0 \+EV picks/); assert.match(w, /Closest call: Lakers ML/); assert.match(w, /price moved/);
  assert.match(text(answer('what is losing money', ctx())), /Soccer: -KES 40/);
  assert.match(text(answer('balance', ctx())), /main: not known yet[\s\S]*dad: KES|main: /);
});

test('assistant: glossary uses current settings; unknown questions get suggestions', () => {
  assert.match(text(answer('what is CLV', ctx())), /closing/i);
  assert.match(text(answer('explain min ev', ctx())), /Normal pre-match picks need \+/);
  const r = answer('banana smoothie recipe', ctx());
  assert.match(r.title, /didn't catch/); assert.ok(r.suggest.length > 3);
});

test('assistant never shows passwords, keys or phone numbers', () => {
  for (const q of ['settings', 'show me .env', 'what is the password', 'api key', 'phone number', 'help', 'status']) {
    const t = text(answer(q, ctx()));
    assert.doesNotMatch(t, /hunter2secret|abcdefKEY123|0712345678/);
  }
});

test('dashboard /api/ask answers over HTTP', async () => {
  const c = ctx();
  const server = startDashboard({ store: c.accounts[0].store, s: c.accounts[0].s, port: 0, log: {}, state: c.state, accounts: c.accounts });
  await new Promise((r) => server.once('listening', r));
  try {
    const r = await (await fetch(`http://127.0.0.1:${server.address().port}/api/ask?account=main&q=${encodeURIComponent('open bets')}`)).json();
    assert.match(r.title, /Open bets/); assert.match(r.lines.join(' '), /OPEN11/);
  } finally { server.close(); }
});

test('what if: parsing min EV, stake, odds, without / only', async () => {
  const { parseWhatIf } = await import('../src/assistant.js');
  assert.deepEqual(parseWhatIf('what if min ev was 3%'), [{ kind: 'minEv', v: 0.03 }]);
  assert.deepEqual(parseWhatIf('what if min ev 0.04'), [{ kind: 'minEv', v: 0.04 }]);
  assert.deepEqual(parseWhatIf('what if i stopped betting soccer totals and stake was 100?'), [{ kind: 'stake', v: 100 }, { kind: 'without', v: 'soccer totals' }]);
  assert.deepEqual(parseWhatIf('what if i only bet basketball this week'), [{ kind: 'only', v: 'basketball' }]);
  assert.deepEqual(parseWhatIf('what if max odds 2,5'), [{ kind: 'maxOdds', v: 2.5 }]);
});

test('what if: re-checks past bets and shows the difference', () => {
  const c = ctx();
  c.accounts[0].store.data.bets[1].ev = 0.025; // the losing soccer bet had lower EV
  let t = text(answer('what if min ev was 3%?', c));
  assert.match(t, /Actual: 3 settled bets, -KES 36/); assert.match(t, /What if: 2 settled bets, \+KES 4/); assert.match(t, /Difference: \+KES 40/);
  assert.match(t, /Nothing was changed/);
  t = text(answer('what if I stopped soccer?', c));
  assert.match(t, /What if: 2 settled bets, \+KES 4/); assert.match(t, /removes 1 bet that made -KES 40/);
  t = text(answer('what if stake was 100', c));
  assert.match(t, /What if: 3 settled bets, -KES 90 on KES 300/);
  assert.match(text(answer('what if I only bet basketball', c)), /What if: 2 settled bets/);
  assert.match(text(answer('what if I stopped curling', c)), /no bets matching "curling"/);
  assert.match(text(answer('what if min ev was 1%', c)), /looser than your settings/);
});

test('jarvis: the name is dropped from questions; the name alone or "brief me" gives a briefing', async () => {
  const { jarvisless } = await import('../src/assistant.js');
  assert.equal(jarvisless('jarvis, how am i doing today?'), 'how am i doing today?');
  assert.equal(jarvisless('hey jarvis'), 'briefing');
  assert.equal(jarvisless('balance'), 'balance');
  for (const q of ['Jarvis', 'brief me', 'Good evening', 'what did I miss?']) {
    const r = answer(q, ctx());
    assert.match(r.title, /^Briefing/, q);
    const t = text(r);
    assert.match(t, /Good evening\./);
    assert.match(t, /Today: 3 bets, 1 won, 1 lost, \+KES 4 so far\./);
    assert.match(t, /1 bet still running\./);
  }
  assert.match(text(answer('jarvis how am i doing today', ctx())), /^Results, today/);
});

test('jarvis: every message the bot sends you is kept (last 50) for the dashboard to read out; opportunity lists are not', async () => {
  const { Notifier, events } = await import('../src/notifier.js');
  const n = new Notifier(makeSettings({}), { fetchImpl: async () => ({ ok: true }), out: { log() {}, warn() {} }, quiet: true });
  const before = events.length ? events.at(-1).id : 0;
  await n.sendText('AUTO-HEDGE PLACED: A vs B\nOriginal: ...');
  await n.sendOpportunities([]);
  const last = events.at(-1);
  assert.equal(last.text, 'AUTO-HEDGE PLACED: A vs B\nOriginal: ...');
  assert.ok(last.id > before);
  for (let i = 0; i < 60; i++) await n.sendText(`m${i}`);
  assert.equal(events.length, 50);
  assert.equal(events.at(-1).text, 'm59');
});

test('jarvis small talk: answers like a person, with the bot state in it; real questions still get real answers', () => {
  const r = answer('Jarvis, how are you?', ctx());
  assert.equal(r.title, 'Jarvis');
  assert.match(text(r), /(well|Very well)[\s\S]*Today we are up KES 4 on 3 bets\.[\s\S]*And you\?/);
  assert.match(text(answer('how are you', ctx({ state: { stopped: { at: 'x' } } }))), /Resting - automatic betting is stopped/);
  assert.equal(answer('hello', ctx()).title, 'Jarvis');
  assert.match(text(answer('thank you', ctx())), /welcome|Any time|pleasure|Happy to help/);
  assert.match(text(answer('who are you', ctx())), /I am Jarvis/);
  assert.match(text(answer('good night', ctx())), /Good night\. I will keep watching/);
  assert.match(text(answer('I am good thanks', ctx())), /What can I do for you\?/);
  // not small talk
  assert.match(answer('how am I doing today', ctx()).title, /^Results, today/);
  assert.match(answer('why no bets', ctx()).title, /^Why no bets/);
});

test('short forms: what ROI, BTTS, DC, WHT and the rest mean; "my ROI" stays your figure', async () => {
  const { answer } = await import('../src/assistant.js');
  const ctx = { accounts: [{ name: 'main', store: { data: { bets: [] } }, s: {} }], state: {} };
  const title = (q) => answer(q, ctx).title;
  assert.equal(title('what does ROI mean'), 'ROI (return on investment)');
  assert.equal(title('what is btts?'), 'BTTS (both teams to score)');
  assert.equal(title('what does DC stand for'), 'DC (double chance)');
  assert.equal(title('what is WHT'), 'WHT (withholding tax)');
  assert.equal(title('what does KES mean'), 'KES (Kenyan shillings)');
  assert.match(title('what is my roi'), /^Results/);
});

test('strategy report: real money per strategy against its edge, and both-sides games', async () => {
  const { strategyReport } = await import('../src/assistant.js');
  const bet = (sel, res, odds, ev = 0.05) => ({ live: true, status: 'placed', key: `g1|betika|h2h||${sel}|`, selection: sel, stake: 40, odds, ev, inPlay: true, model: 'live',
    result: res, profit: res === 'won' ? 40 * (odds - 1) : -40, at: '2026-12-01T10:00:00Z' });
  const lines = strategyReport([bet('A', 'won', 2.7), bet('B', 'lost', 1.8)]);
  assert.match(lines[0], /2 bets, \+KES 28 .* too few bets to judge yet/);
  assert.match(lines.at(-1), /^Both sides: in 1 game the bot backed both sides .* \+KES 28/);
});
