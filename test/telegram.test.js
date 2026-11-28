import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TelegramChat, dailyReport, reportMinute } from '../src/telegram.js';
import { Notifier } from '../src/notifier.js';
import { makeSettings, validateSettings } from '../src/config.js';
import { Store } from '../src/store.js';

const now = new Date('2026-11-28T23:40:00');
function setup(over = {}) {
  const store = new Store(':memory:');
  store.data.bets = [{ at: '2026-11-28T10:00:00', live: true, status: 'placed', stake: 40, ev: 0.05, odds: 2.1, betId: 'LR3HDC', result: 'won', profit: 44,
    matchup: 'Lakers @ Celtics', selection: 'Lakers +4.5', grade: { sport: 'basketball_nba', market: 'spreads', commenceTime: '2026-11-28T10:00:00' } }];
  const s = makeSettings({ telegramBotToken: 'SECRETTOKEN', telegramChatId: '555', betikaPassword: 'pw123456', ...over });
  const calls = [];
  const fetchImpl = async (url, o) => { calls.push({ url, body: JSON.parse(o.body) }); return { ok: true, status: 200, json: async () => ({ ok: true, result: calls.at(-1).updates ?? [] }) }; };
  const tg = new TelegramChat({ s, accounts: [{ name: 'main', store, s }], state: { mode: {} }, log: {}, fetchImpl, clock: () => now });
  return { tg, calls, s, store };
}

test('telegram: answers only your own chat', async () => {
  const { tg, calls } = setup();
  await tg.handle({ chat: { id: 555 }, text: 'how am I doing today?' });
  assert.equal(calls.length, 1); assert.equal(calls[0].body.chat_id, '555');
  assert.match(calls[0].body.text, /1 real bet: 1 settled \(1 won/); assert.ok(calls[0].body.reply_markup.keyboard.length);
  await tg.handle({ chat: { id: 999 }, text: 'balance' });
  assert.equal(calls.length, 1); // a stranger gets nothing
  for (const c of calls) assert.doesNotMatch(c.body.text, /pw123456|SECRETTOKEN/);
});

test('telegram: with no chat id set it only tells you your chat id', async () => {
  const { tg, calls } = setup({ telegramChatId: '' });
  await tg.handle({ chat: { id: 777 }, text: 'balance' });
  assert.equal(calls.length, 1); assert.match(calls[0].body.text, /Your chat id is 777/); assert.doesNotMatch(calls[0].body.text, /KES/);
});

test('telegram: daily report once a day after the set time; not when started after it', async () => {
  const { tg, calls } = setup();
  assert.equal(await tg.maybeReport(), false); // started 23:40, report time 23:30: first report is tomorrow
  tg.lastReport = null;
  assert.equal(await tg.maybeReport(), true); assert.match(calls[0].body.text, /Daily report[\s\S]*MAIN[\s\S]*\+KES 44/);
  assert.equal(await tg.maybeReport(), false);
  assert.match(dailyReport([{ name: 'main', store: setup().store, s: makeSettings() }], { mode: {} }, now), /No problems|Needs a look/);
  assert.equal(reportMinute('23:30'), 1410); assert.equal(reportMinute('off'), null);
  assert.throws(() => validateSettings(makeSettings({ telegramReportTime: '25:00' })), /TELEGRAM_REPORT_TIME/);
  assert.doesNotThrow(() => validateSettings(makeSettings({ telegramReportTime: 'off' })));
});

test('telegram: polling skips old messages and moves the offset on', async () => {
  const { tg, calls } = setup();
  const updates = [{ update_id: 10, message: { date: now / 1000 - 3600, chat: { id: 555 }, text: 'old' } },
    { update_id: 11, message: { date: now / 1000 - 5, chat: { id: 555 }, text: '/help' } }];
  tg.fetchImpl = async (url, o) => { calls.push({ url, body: JSON.parse(o.body) }); const r = url.endsWith('getUpdates') ? updates : {}; return { ok: true, status: 200, json: async () => ({ ok: true, result: r }) }; };
  await tg.pollOnce(0);
  assert.equal(tg.offset, 12);
  const sent = calls.filter((c) => c.url.endsWith('sendMessage'));
  assert.equal(sent.length, 1); assert.match(sent[0].body.text, /Ask me about the bot/);
});

test('notifier: opportunity lists go to Telegram only when TELEGRAM_OPPORTUNITIES=true; bet messages always', async () => {
  const sent = [];
  const fetchImpl = async (url) => { sent.push(url); return { ok: true }; };
  const s = makeSettings({ telegramBotToken: 'T', telegramChatId: '1' });
  const n = new Notifier(s, { fetchImpl, out: { log() {} }, quiet: true });
  await n.remote(['x'], { opportunities: true }); assert.equal(sent.length, 0);
  await n.sendText('bet placed'); assert.equal(sent.length, 1);
  await new Notifier({ ...s, telegramOpportunities: true }, { fetchImpl, out: { log() {} } }).remote(['x'], { opportunities: true }); assert.equal(sent.length, 2);
});
