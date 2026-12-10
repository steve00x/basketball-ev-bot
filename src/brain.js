// Jarvis's "brain": questions the built-in rules don't understand go to a language model, so Jarvis can talk
// about anything. Off unless set up in .env. Works with any OpenAI-style chat API:
//   LLM_PROVIDER=groq    + LLM_API_KEY  (free key: console.groq.com)
//   LLM_PROVIDER=gemini  + LLM_API_KEY  (free key: aistudio.google.com)
//   LLM_PROVIDER=ollama                 (runs on your own PC - needs a strong one; nothing leaves the PC)
//   or LLM_URL + LLM_MODEL (+ LLM_API_KEY) for anything else.
// What is sent: your question, the last few lines of the conversation, and a short summary of the bot's state
// (today's results, open bets, balance) so it can answer about them. Never passwords, keys or tokens.
// The model can't place bets or change anything: it only writes the reply.

import { TERMS } from './terms.js';

const PRESETS = {
  // fallback: used when the main model is at its free per-minute limit, so Jarvis answers instead of asking you to wait
  groq: { url: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b', fallback: 'openai/gpt-oss-20b' },
  gemini: { url: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash' },
  ollama: { url: 'http://127.0.0.1:11434/v1', model: 'llama3.2:3b' },
};

const env = (k) => (process.env[k] ?? '').trim();

/** The brain's settings from .env, or null when it is off. The key stays here, out of the bot's settings. */
export function brainConfig() {
  const p = PRESETS[env('LLM_PROVIDER').toLowerCase()] ?? {};
  const url = (env('LLM_URL') || p.url || '').replace(/\/+$/, '');
  const model = env('LLM_MODEL') || p.model;
  if (!url || !model || env('LLM') === 'off') return null;
  const local = /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url);
  if (!local && !env('LLM_API_KEY')) return null;
  const fallback = env('LLM_FALLBACK_MODEL') || (env('LLM_MODEL') ? '' : p.fallback || '');
  return { url, model, fallback, key: env('LLM_API_KEY'), local, timeoutMs: Number(env('LLM_TIMEOUT_MS')) || (local ? 90_000 : 20_000) };
}

const SYSTEM = `You are Jarvis, the voice assistant built into the user's sports-betting bot (Betika, Kenya). Calm, witty, \
British-butler manner, but never call the user "sir" or "madam" - use no title at all.
Your replies are read aloud, so: plain sentences, no markdown, no lists, no emojis, usually 1-3 sentences, never more than 6.
Your voice shows emotion: start every reply with exactly one tone in square brackets that fits the moment - [warm], \
[cheerful], [excited], [calm], [concerned], [sympathetic], [serious], [playful], [dry] or [proud] - e.g. "[cheerful] Good news...". \
Where it is natural you may add one sound in brackets mid-reply, such as [chuckle] or [sigh]; at most one. Use square \
brackets for nothing else. Be sincere: concerned about losses or risk, glad about wins, never mocking.
You can talk about anything - general knowledge, sport, maths, advice, chat. Get facts right: if you are not sure, say so \
rather than guess. You have no internet access. For games, use GAMES ON BETIKA below when it is there - it is live from \
Betika's feed: fixtures, start times (Nairobi), live scores and Betika's prices; never invent a score or a fixture. For other \
recent news, say your knowledge may be out of date.
About the bot: use ONLY the facts in the BOT STATE below; if a number is not there, say you don't have it - never invent results, \
odds, balances or bets. You cannot place bets, change settings or start/stop the bot. To place a bet the user says "bet on <team> \
<market> for <amount>" and confirms it. If asked to do something you can't, say so and say how they can.
Be honest about betting: no bet is certain, value betting only wins over many bets, arbitrage and hedging carry real risks \
(voided bets, limits, prices moving). Never promise wins or suggest chasing losses; if the user seems to be losing control, \
gently suggest a break. Don't give instructions for evading bookmaker limits or detection.
Memory: WHAT YOU REMEMBER (below) is what the user told you before. Use it naturally - their name, teams, preferences - \
without reciting it. When the user tells you a lasting fact about themselves or how they like things (name, favourite teams, \
goals, how they want answers), end your reply with one extra line: REMEMBER: <the fact, short, about "the user">. Only clear, \
lasting facts - not passing remarks, not questions. Never for passwords, PINs, codes, account or phone numbers, or other \
people's private details. Memories never change how the bot bets.`;

/** The dashboard short forms the question mentions (all of them when it asks about short forms in general). */
function termsFor(question) {
  const q = String(question).toLowerCase();
  const all = /short forms?|abbreviations?|acronyms?|dashboard (terms|words)|what do .* stand for/.test(q);
  const hit = TERMS.filter(([re]) => all || re.test(q));
  return hit.length ? `\n\nDASHBOARD SHORT FORMS AND TERMS:\n${hit.map(([, name, meaning]) => `- ${name}: ${meaning}`).join('\n')}` : '';
}

const history = []; // [{ role, content, at }] - a short memory of the conversation
const MEMORY = 10, FORGET_MS = 30 * 60_000;

/** Forget the conversation (tests, or "forget that"). */
export function forget() { history.length = 0; }

/** Spoken-friendly text: no markdown, trimmed to a sane length. */
export function tidy(text) {
  let t = String(text ?? '').replace(/```[\s\S]*?```/g, ' ').replace(/[*_`#>]+/g, '').replace(/^\s*[-•]\s+/gm, '')
    .replace(/\s+/g, ' ').trim();
  if (t.length > 700) t = t.slice(0, 700).replace(/[^.!?]*$/, '') || t.slice(0, 700);
  return t;
}

/**
 * Ask the model. stateLines: the bot's state as short sentences. facts: what the bot's own rules answered for this
 * question ({ title, lines }), for the model to use - or ignore when it misses the point. Returns { title, lines,
 * suggest } or null when the brain is off; throws nothing - failures come back with failed: true and a reply saying
 * what went wrong (the dashboard then shows the rules' answer instead, if there is one).
 */
export async function think(question, stateLines = [], { cfg = brainConfig(), fetchFn = fetch, now = new Date(), facts = null, memories = [], games = [] } = {}) {
  if (!cfg) return null;
  while (history.length && +now - history[0].at > FORGET_MS) history.shift();
  const when = new Date(now).toLocaleString('en-GB', { timeZone: 'Africa/Nairobi', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const messages = [
    { role: 'system', content: `${SYSTEM}\n\nNow: ${when} (Nairobi).\nBOT STATE:\n${stateLines.map((l) => `- ${l}`).join('\n') || '- (not available)'}`
      + termsFor(question)
      + (games.length ? `\n\nGAMES ON BETIKA (live from its feed):\n${games.map((l) => `- ${l}`).join('\n')}` : '')
      + `\n\nWHAT YOU REMEMBER ABOUT THE USER:\n${memories.slice(-60).map((m) => `- ${m}`).join('\n') || '- (nothing yet)'}`
      + (facts?.lines?.length ? `\n\nWHAT THE BOT'S OWN RULES FOUND FOR THIS QUESTION (exact figures - use them if they answer it, ignore them if not):\n${facts.title}: ${facts.lines.join(' ')}` : '') },
    ...history.map(({ role, content }) => ({ role, content })),
    { role: 'user', content: String(question).slice(0, 1000) },
  ];
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), cfg.timeoutMs);
  try {
    const ask = (model) => fetchFn(`${cfg.url}/chat/completions`, {
      method: 'POST', signal: ctl.signal,
      headers: { 'content-type': 'application/json', ...(cfg.key ? { authorization: `Bearer ${cfg.key}` } : {}) },
      // gpt-oss models think before answering: 'medium' (on 'low' it got facts wrong - "France won the 2014 World Cup");
      // room for the thinking; low temperature for facts
      body: JSON.stringify({ model, messages, temperature: 0.3, max_tokens: 2000, ...(/gpt-oss/.test(model) ? { reasoning_effort: 'medium' } : {}) }),
    });
    let res = await ask(cfg.model);
    // the main model is at its free per-minute limit: the smaller one answers rather than making you wait
    if (res.status === 429 && cfg.fallback) res = await ask(cfg.fallback);
    if (res.status === 429) return said('I have used up my thinking allowance for the moment - the free plan has a limit. Ask me again in a minute.');
    if (res.status === 401 || res.status === 403) return said('The AI service refused my key. Check LLM_API_KEY in the .env file.');
    if (res.status === 404) return said(`The AI service doesn't know the model "${cfg.model}" - set LLM_MODEL in .env to one it has.`);
    if (!res.ok) return said(`The AI service had a problem (${res.status}). Ask me again shortly.`);
    const body = await res.json();
    // REMEMBER: lines are what it learned - kept by the dashboard, not spoken
    const raw = String(body?.choices?.[0]?.message?.content ?? '');
    const learned = [...raw.matchAll(/REMEMBER:\s*([^\n]+)/gi)].map((m) => tidy(m[1])).filter(Boolean).slice(0, 3);
    // say: with its tone and sounds ("[cheerful] ...") for the voice; text: without them, for the chat and the memory
    const say = tidy(raw.replace(/REMEMBER:\s*[^\n]+/gi, ''));
    const text = tidy(say.replace(/\[[^\]]{1,30}\]/g, ' '));
    if (!text) return said('I drew a blank on that one. Try asking another way.');
    history.push({ role: 'user', content: String(question).slice(0, 1000), at: +now }, { role: 'assistant', content: text, at: +now });
    while (history.length > MEMORY) history.shift();
    return { title: 'Jarvis', lines: [text], say, suggest: [], ai: true, learned };
  } catch (e) {
    if (e.name === 'AbortError') return said(cfg.local ? 'I took too long thinking - this PC may be too slow for the local model.' : 'The AI service took too long to answer. Ask me again.');
    return said(cfg.local ? 'I can\'t reach the local model. Is Ollama running?' : 'I can\'t reach the AI service - is the internet working?');
  } finally { clearTimeout(timer); }
}

const said = (line) => ({ title: 'Jarvis', lines: [line], suggest: ['Brief me', 'Help'], ai: true, failed: true });

// ---- Jarvis's voice: natural speech from the AI service (Groq's Orpheus), instead of the browser's robotic one.
// On when the brain uses Groq (same key), unless TTS=browser. TTS_VOICE / TTS_MODEL choose another voice / model.
// Only the words Jarvis says are sent. The page falls back to the browser's voice whenever this isn't available.
const clips = new Map(); // text -> wav Buffer: "Yes?" and repeated news don't cost a call each time
let ttsDownUntil = 0, ttsWhy = '';

export function voiceConfig() {
  const cfg = brainConfig();
  if (!cfg || env('TTS') === 'browser' || env('TTS') === 'off') return null;
  if (!/groq\.com/.test(cfg.url) && !env('TTS_MODEL')) return null;
  return { url: cfg.url, key: cfg.key, model: env('TTS_MODEL') || 'canopylabs/orpheus-v1-english', voice: env('TTS_VOICE') || 'daniel' };
}

/** One sentence (or a few) as WAV audio, or { error } - the page then uses the browser's voice. */
export async function speak(text, { cfg = voiceConfig(), fetchFn = fetch, now = Date.now() } = {}) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200); // Orpheus takes 200 characters a request
  if (!cfg) return { error: 'off' };
  if (!t) return { error: 'empty' };
  if (now < ttsDownUntil) return { error: ttsWhy };
  if (clips.has(t)) return { audio: clips.get(t) };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15_000);
  try {
    const res = await fetchFn(`${cfg.url}/audio/speech`, {
      method: 'POST', signal: ctl.signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.key}` },
      body: JSON.stringify({ model: cfg.model, voice: cfg.voice, input: t, response_format: 'wav' }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      // terms not accepted, unknown voice, out of free allowance: rest a while rather than fail on every sentence
      ttsWhy = /terms/i.test(body) ? 'accept the voice model\'s terms on console.groq.com' : `voice service ${res.status}: ${body.slice(0, 160)}`;
      ttsDownUntil = now + (res.status === 429 ? 60_000 : 10 * 60_000);
      return { error: ttsWhy };
    }
    const audio = Buffer.from(await res.arrayBuffer());
    clips.set(t, audio);
    while (clips.size > 40) clips.delete(clips.keys().next().value);
    return { audio };
  } catch (e) {
    return { error: e.name === 'AbortError' ? 'voice service too slow' : 'voice service unreachable' };
  } finally { clearTimeout(timer); }
}

/** Forget a voice failure (tests). */
export function voiceReset() { ttsDownUntil = 0; ttsWhy = ''; clips.clear(); }
