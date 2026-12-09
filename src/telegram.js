// Telegram chat: ask the bot questions from your phone (same answers as the dashboard's "Ask the bot")
// and get a short report every night. Only your own chat (TELEGRAM_CHAT_ID) is answered; messages from
// anyone else are ignored. Read-only like the dashboard assistant: it never places bets or changes settings.
import { answer } from './assistant.js';
import { accountData } from './dashboard.js';

const API = 'https://api.telegram.org';

/** "23:30" -> minutes after midnight, or null when off / not a time. */
export function reportMinute(v) {
  const m = String(v ?? '').trim().match(/^(\d{1,2})[:.](\d{2})$/);
  if (!m || +m[1] > 23 || +m[2] > 59) return null;
  return +m[1] * 60 + +m[2];
}

const dayKey = (d) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

/** Plain-text message for one assistant answer. */
export function formatAnswer(r) {
  return [r.title, '', ...(r.lines ?? [])].join('\n').slice(0, 3900);
}

/** The nightly report: today's results per account, balances, and anything that needs a look. */
export function dailyReport(accounts, state, now = new Date()) {
  const out = [`Daily report - ${now.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}`];
  for (const a of accounts) {
    const r = answer('how am i doing today', { accounts, state, account: a.name, now });
    out.push('', `${a.name.toUpperCase()}`, ...r.lines);
    const d = accountData(accounts, a.name, state, now);
    if (d.balance != null) out.push(`Balance KES ${Math.round(d.balance * 100) / 100}.`);
  }
  const w = accounts.flatMap((a) => accountData(accounts, a.name, state, now).warnings.map((x) => ({ ...x, who: a.name })));
  const seen = new Set();
  const uniq = w.filter((x) => { const k = x.title; if (seen.has(k)) return false; seen.add(k); return true; });
  out.push('', uniq.length ? 'Needs a look:' : 'No problems.');
  for (const x of uniq.slice(0, 8)) out.push(`${x.level === 'critical' ? 'URGENT' : 'Check'} (${x.who}): ${x.title} - ${x.detail}`);
  return out.join('\n').slice(0, 3900);
}

export class TelegramChat {
  /** accounts: [{ name, store, s }] (first = main); state: the bot's live state. */
  constructor({ s, accounts, state, log = console, fetchImpl = globalThis.fetch, clock = () => new Date(), bets = null }) {
    Object.assign(this, { s, accounts, state, log, fetchImpl, clock, bets });
    this.betToken = null; // the last bet command shown, until you answer YES or NO
    this.offset = 0;
    this.stopped = false;
    this.abort = new AbortController();
    this.warned = new Set();
    this.reportAt = reportMinute(s.telegramReportTime);
    const now = clock();
    // started after today's report time: the first report is tomorrow's
    this.lastReport = this.reportAt != null && now.getHours() * 60 + now.getMinutes() >= this.reportAt ? dayKey(now) : null;
  }

  async api(method, body, timeoutMs = 15000) {
    let r, j;
    try {
      r = await this.fetchImpl(`${API}/bot${this.s.telegramBotToken}/${method}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.any ? AbortSignal.any([AbortSignal.timeout(timeoutMs), this.abort.signal]) : AbortSignal.timeout(timeoutMs) });
      j = await r.json().catch(() => ({}));
    } catch (e) {
      throw new Error(String(e.message ?? e).split(this.s.telegramBotToken).join('<token>'));
    }
    if (!r.ok || !j.ok) {
      const e = new Error(j.description ?? `HTTP ${r.status}`);
      e.status = r.status;
      throw e;
    }
    return j.result;
  }

  warnOnce(k, msg) { if (!this.warned.has(k)) { this.warned.add(k); this.log.warn?.(msg); } }

  async send(text, suggest = []) {
    const body = { chat_id: this.s.telegramChatId, text };
    if (suggest.length) {
      const rows = [];
      for (let i = 0; i < suggest.length && i < 6; i += 2) rows.push(suggest.slice(i, i + 2).map((t) => ({ text: t })));
      body.reply_markup = { keyboard: rows, resize_keyboard: true };
    }
    await this.api('sendMessage', body);
  }

  /** One incoming message: answer it if it comes from your own chat. */
  async handle(msg) {
    const text = String(msg?.text ?? '').trim();
    const chat = String(msg?.chat?.id ?? '');
    if (!text || !chat) return;
    if (!this.s.telegramChatId) {
      // first-time set-up: tell the owner their chat id (nothing else is answered until it is set)
      this.log.info?.(`telegram: a message came from chat ${chat} - put TELEGRAM_CHAT_ID=${chat} in .env and restart if that is you`);
      await this.api('sendMessage', { chat_id: chat, text: `Your chat id is ${chat}. Put TELEGRAM_CHAT_ID=${chat} in the bot's .env file and restart the bot. Until then I won't answer questions.` });
      return;
    }
    if (chat !== String(this.s.telegramChatId)) {
      this.warnOnce(`chat-${chat}`, `telegram: ignored a message from another chat (${chat}) - only TELEGRAM_CHAT_ID is answered`);
      return;
    }
    if (this.bets && (await this.betCommand(text.replace(/^\//, '')))) return;
    const q = /^\/(start|help)\b/i.test(text) ? 'help' : /^\/report\b/i.test(text) ? null : text.replace(/^\//, '');
    if (q == null) return this.send(dailyReport(this.accounts, this.state, this.clock()));
    const r = answer(q, { accounts: this.accounts, state: this.state, account: this.accounts[0]?.name, now: this.clock() });
    await this.send(formatAnswer(r), r.suggest ?? []);
  }

  /**
   * "bet on arsenal over 1.5 for 100": shows the bet and waits for YES (places it) or NO. True if the
   * message was a bet command or an answer to one; false for anything else (then it is a question).
   */
  async betCommand(text) {
    if (this.betToken && /^(yes|y|ok|place it|confirm)\b/i.test(text)) {
      const token = this.betToken;
      this.betToken = null;
      await this.send('Placing...');
      const r = await this.bets.confirm(token);
      await this.send(formatAnswer(r));
      return true;
    }
    if (this.betToken && /^(no|n|cancel|stop)\b/i.test(text)) {
      this.betToken = null;
      await this.send('Cancelled - nothing placed.');
      return true;
    }
    const r = await this.bets.preview(text);
    if (!r) return false;
    this.betToken = r.confirm ?? null;
    await this.send(formatAnswer(r) + (r.confirm ? `\n\nReply YES to ${/auto-betting/.test(r.button ?? '') ? 'confirm' : 'place it'} or NO to cancel.` : ''), r.confirm ? ['YES', 'NO'] : []);
    return true;
  }

  /** A hedge alert: sent with YES / NO; YES places it (the alert replaces any bet preview still waiting). */
  async offer(alert) {
    if (!this.s.telegramChatId) return;
    this.betToken = alert.confirm;
    const mins = Math.round((new Date(alert.expires) - this.clock()) / 60_000);
    await this.send(`${formatAnswer(alert)}\n\nReply YES within ${mins} min to place it, or NO to skip.`, ['YES', 'NO']);
  }

  /** Send the nightly report once a day, at TELEGRAM_REPORT_TIME. */
  async maybeReport() {
    if (this.reportAt == null || !this.s.telegramChatId) return false;
    const now = this.clock();
    if (now.getHours() * 60 + now.getMinutes() < this.reportAt || this.lastReport === dayKey(now)) return false;
    this.lastReport = dayKey(now);
    await this.send(dailyReport(this.accounts, this.state, now));
    this.log.info?.('telegram: daily report sent');
    return true;
  }

  /** Fetch new messages (waits up to `wait` seconds for one) and answer them. */
  async pollOnce(wait = 50) {
    const updates = await this.api('getUpdates', { offset: this.offset, timeout: wait, allowed_updates: ['message'] }, (wait + 15) * 1000);
    for (const u of updates) {
      this.offset = Math.max(this.offset, u.update_id + 1);
      const m = u.message;
      // skip questions older than 10 minutes (sent while the bot was off)
      if (!m || (m.date && this.clock() / 1000 - m.date > 600)) continue;
      try { await this.handle(m); } catch (e) { this.log.warn?.(`telegram: reply failed - ${e.message}`); }
    }
    return updates.length;
  }

  start() {
    const loop = async () => {
      if (this.s.telegramChat) this.log.info?.(`telegram: answering questions from your chat${this.reportAt != null ? ` | daily report at ${this.s.telegramReportTime}` : ''}`);
      while (!this.stopped) {
        try {
          await this.maybeReport();
          if (this.s.telegramChat) await this.pollOnce(this.stopped ? 0 : 50);
          else await this.sleep(60_000);
        } catch (e) {
          if (this.stopped) break;
          if (e.status === 409) this.warnOnce('409', 'telegram: another copy of the bot is reading this Telegram bot (is it running on the other laptop too?) - only one should run');
          else if (e.status === 401 || e.status === 404) { this.log.warn?.('telegram: TELEGRAM_BOT_TOKEN was refused - check it in .env (chat and report stopped)'); return; }
          else this.warnOnce(`err-${e.message}`, `telegram: ${e.message} - retrying`);
          if (!this.stopped) await this.sleep(30_000);
        }
      }
    };
    this.done = loop();
    return this;
  }

  sleep(ms) { return new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); this.wake = () => { clearTimeout(t); r(); }; }); }

  stop() { this.stopped = true; this.abort.abort(); this.wake?.(); }
}
