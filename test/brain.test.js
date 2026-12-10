import test from 'node:test';
import assert from 'node:assert/strict';
import { brainConfig, think, tidy, forget } from '../src/brain.js';
import { answer, forBrain } from '../src/assistant.js';

const cfg = { url: 'https://llm.test/v1', model: 'm', key: 'k', local: false, timeoutMs: 1000 };
const reply = (content, status = 200) => async (url, opts) => ({ ok: status < 400, status, json: async () => ({ choices: [{ message: { content } }] }), url, opts });

test('brain is off without a provider, and a cloud provider needs a key', () => {
  const keep = { ...process.env };
  try {
    delete process.env.LLM_PROVIDER; delete process.env.LLM_URL; delete process.env.LLM_API_KEY;
    assert.equal(brainConfig(), null);
    process.env.LLM_PROVIDER = 'groq';
    assert.equal(brainConfig(), null);
    process.env.LLM_API_KEY = 'x';
    assert.equal(brainConfig().model, 'openai/gpt-oss-120b');
    process.env.LLM_PROVIDER = 'ollama'; delete process.env.LLM_API_KEY;
    assert.equal(brainConfig().local, true);
  } finally { process.env = keep; }
});

test('think sends the question with the bot state and remembers the chat', async () => {
  forget();
  let sent;
  const f = async (url, opts) => { sent = { url, ...JSON.parse(opts.body), auth: opts.headers.authorization }; return reply('**Paris**, of course.')(); };
  const r = await think('capital of france?', ['Today: 2 bets, +KES 150.'], { cfg, fetchFn: f });
  assert.deepEqual(r.lines, ['Paris, of course.']);
  assert.equal(sent.url, 'https://llm.test/v1/chat/completions');
  assert.equal(sent.auth, 'Bearer k');
  assert.match(sent.messages[0].content, /Today: 2 bets, \+KES 150\./);
  assert.match(sent.messages[0].content, /never invent/);
  await think('and germany?', [], { cfg, fetchFn: f });
  assert.deepEqual(sent.messages.slice(1).map((m) => m.role), ['user', 'assistant', 'user']);
  forget();
});

test('think explains failures instead of throwing', async () => {
  forget();
  assert.match((await think('hi', [], { cfg, fetchFn: reply('', 429) })).lines[0], /limit/);
  assert.match((await think('hi', [], { cfg, fetchFn: reply('', 401) })).lines[0], /LLM_API_KEY/);
  assert.match((await think('hi', [], { cfg, fetchFn: async () => { throw new TypeError('fetch failed'); } })).lines[0], /internet/);
  assert.equal(await think('hi', [], { cfg: null }), null);
});

test('tidy strips markdown for speaking', () => {
  assert.equal(tidy('# Title\n- one\n- **two**'), 'Title one two');
});

test('general questions and real sentences go to the brain; short commands stay with the rules', () => {
  const ctx = { accounts: [{ name: 'main', store: { data: { bets: [] } }, s: {} }], state: {} };
  const routed = (q) => forBrain(q, answer(q, ctx));
  for (const q of ['who won the 2010 world cup', 'what is the capital of france', 'jarvis, explain photosynthesis', 'tell a story',
    'explain what a hedge bet is in simple words', 'should i bet my rent money to win it back?'])
    assert.equal(routed(q), true, q);
  for (const q of ['how am i doing today?', 'what is clv', 'open bets', 'balance', 'how are you', 'brief me', 'help', 'why no bets?'])
    assert.equal(routed(q), false, q);
  assert.equal(forBrain('bet on arsenal', { confirm: 't', title: 'Place this bet?' }), false);
});

test('the rules\' answer goes along as facts', async () => {
  forget();
  let sys;
  const f = async (url, opts) => { sys = JSON.parse(opts.body).messages[0].content; return reply('Up 35 shillings.')(); };
  await think('how have my bets gone overall, honestly?', [], { cfg, fetchFn: f, facts: { title: 'Results, all time', lines: ['Profit +KES 35.2.'] } });
  assert.match(sys, /RULES FOUND[\s\S]*Results, all time: Profit \+KES 35\.2\./);
  forget();
});

test('voice: speech comes back as audio, cached; a refusal rests the voice and says why', async () => {
  const { speak, voiceReset } = await import('../src/brain.js');
  voiceReset();
  const vcfg = { url: 'https://llm.test/v1', key: 'k', model: 'tts', voice: 'troy' };
  let calls = 0, sent;
  const ok = async (url, opts) => { calls++; sent = { url, ...JSON.parse(opts.body) }; return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([82, 73, 70, 70]).buffer }; };
  const a = await speak('Good evening.', { cfg: vcfg, fetchFn: ok });
  assert.equal(a.audio.toString(), 'RIFF');
  assert.equal(sent.url, 'https://llm.test/v1/audio/speech');
  assert.deepEqual([sent.model, sent.voice, sent.input], ['tts', 'troy', 'Good evening.']);
  await speak('Good evening.', { cfg: vcfg, fetchFn: ok });
  assert.equal(calls, 1);
  voiceReset();
  const terms = async () => ({ ok: false, status: 400, text: async () => '{"error":{"message":"requires terms acceptance"}}' });
  assert.match((await speak('Hello.', { cfg: vcfg, fetchFn: terms, now: 0 })).error, /terms/);
  assert.match((await speak('Hello again.', { cfg: vcfg, fetchFn: ok, now: 1000 })).error, /terms/); // resting, no call
  assert.ok((await speak('Hello again.', { cfg: vcfg, fetchFn: ok, now: 11 * 60_000 })).audio);
  assert.equal((await speak('x', { cfg: null })).error, 'off');
  voiceReset();
});

test('at the free per-minute limit the fallback model answers', async () => {
  forget();
  const used = [];
  const f = async (url, opts) => { const m = JSON.parse(opts.body).model; used.push(m);
    return m === 'big' ? { ok: false, status: 429, json: async () => ({}) } : reply('Mercury.')(); };
  const r = await think('closest planet to the sun?', [], { cfg: { ...cfg, model: 'big', fallback: 'small' }, fetchFn: f });
  assert.deepEqual(used, ['big', 'small']);
  assert.deepEqual(r.lines, ['Mercury.']);
  const none = await think('again?', [], { cfg: { ...cfg, model: 'big', fallback: '' }, fetchFn: f });
  assert.match(none.lines[0], /limit/);
  forget();
});

test('the AI\'s tone and sounds are kept for the voice, hidden in the chat', async () => {
  forget();
  const r = await think('we won!', [], { cfg, fetchFn: reply('[cheerful] Splendid news. [chuckle] Well played.') });
  assert.deepEqual(r.lines, ['Splendid news. Well played.']);
  assert.equal(r.say, '[cheerful] Splendid news. [chuckle] Well played.');
  forget();
});

test('the AI gets the short forms a question mentions', async () => {
  forget();
  let sys;
  const f = async (url, opts) => { sys = JSON.parse(opts.body).messages[0].content; return reply('[calm] Both teams to score.')(); };
  await think('is btts a good market for me?', [], { cfg, fetchFn: f });
  assert.match(sys, /DASHBOARD SHORT FORMS AND TERMS:\n- BTTS \(both teams to score\)/);
  assert.doesNotMatch(sys, /WHT \(withholding tax\)/);
  await think('what do all the abbreviations on the dashboard mean?', [], { cfg, fetchFn: f });
  assert.match(sys, /WHT \(withholding tax\)/);
  forget();
});
