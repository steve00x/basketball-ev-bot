// Local dashboard: http://localhost:3000 while the bot runs. Listens on 127.0.0.1 only.
import { answer, forBrain } from './assistant.js';
import crypto from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import { dedupeKey, matchup, selection } from './scanner.js';
import { breakdown, clv, warnings } from './insights.js';
import { profitCurve, resultsSummary } from './settle.js';
import { hedgeRows } from './hedge.js';
import { arbBoard, marketName } from './arbs.js';
import { events } from './notifier.js';
import { brainConfig, speak, think } from './brain.js';
import { Memory, memoryCommand } from './memory.js';
import { SportsDesk } from './sportsDesk.js';

/** Live status the scan loop updates; the dashboard reads it. */
export const botState = {
  startedAt: new Date().toISOString(),
  mode: {}, lastScan: null, nextScan: null, credits: null, oddsPapi: null, opportunities: [], closest: null, scans: 0,
};

const LIVE_STATUSES = new Set(['placed', 'unknown']);

/** Everything the page shows, computed from the bet log and the latest scan. */
export function dashboardData(store, s, state = botState, now = new Date()) {
  const midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
  const bets = store.data.bets ?? [];
  const today = bets.filter((b) => new Date(b.at) >= midnight);
  const placedToday = today.filter((b) => b.live && LIVE_STATUSES.has(b.status));
  const count = (st) => today.filter((b) => b.status === st).length;
  // the newer of: the balance Betika returned with the last confirmed bet, or the one read from its page
  const lastBet = [...bets].reverse().find((b) => b.balanceAfter != null);
  const read = store.data.balance;
  const balance = read?.amount != null && (!lastBet || new Date(read.at) >= new Date(lastBet.at))
    ? { amount: read.amount, at: read.at, source: 'read' }
    : lastBet ? { amount: lastBet.balanceAfter, at: lastBet.at, source: 'bet' } : null;
  const placedAll = bets.filter((b) => b.live && b.status === 'placed');
  return {
    now: now.toISOString(),
    mode: state.mode,
    startedAt: state.startedAt,
    scans: state.scans,
    lastScan: state.lastScan,
    nextScan: state.nextScan,
    credits: state.credits,
    oddsPapi: state.oddsPapi,
    stopped: state.stopped ?? null,
    // hedges (automatic and yours): original, hedge, and what each way the game can go now pays
    hedges: hedgeRows(bets, s.winningsTax?.betika ?? 0),
    autoHedge: s.autoHedge ? { minLoseChance: s.autoHedgeMinLoseChance, minSave: s.autoHedgeMinSave } : null,
    sportradar: typeof state.sportradar === 'function' ? state.sportradar() : null,
    // arbitrage between your bookmakers from the last scan (only games not started; nothing older than 30 min)
    arbs: s.arbs === false ? null : {
      at: arbBoard.at,
      list: arbBoard.at && now - new Date(arbBoard.at) < 30 * 60_000
        ? arbBoard.list.filter((a) => !a.start || new Date(a.start) > now).map((a) => ({ ...a, marketName: marketName(a.market) })) : [],
    },
    today: {
      placed: placedToday.length,
      staked: placedToday.reduce((t, b) => t + (b.stake ?? 0), 0),
      stakeLimit: s.betikaDailyStakeLimit,
      betLimit: s.betikaMaxBetsPerDay,
      dryRuns: count('dry_run'),
      rejected: count('rejected'),
      priceMoved: count('price_moved'),
      unknown: count('unknown'),
      expectedProfit: placedToday.reduce((t, b) => t + (b.stake ?? 0) * (b.ev ?? 0), 0),
    },
    allTime: {
      placed: placedAll.length,
      staked: placedAll.reduce((t, b) => t + (b.stake ?? 0), 0),
      expectedProfit: placedAll.reduce((t, b) => t + (b.stake ?? 0) * (b.ev ?? 0), 0),
    },
    balance: balance?.amount ?? null,
    balanceAt: balance?.at ?? null,
    balanceSource: balance?.source ?? null,
    results: resultsSummary(bets),
    curve: profitCurve(bets),
    breakdown: breakdown(bets),
    warnings: warnings({ bets, state, s, balance, now }),
    opportunities: state.opportunities,
    closest: state.closest,
    bets: [...bets].reverse().slice(0, 100).map((b) => ({
      at: b.at, matchup: b.matchup, selection: b.selection, odds: b.odds ?? b.expectedOdds, stake: b.stake, ev: b.ev,
      status: b.status, ticket: b.betId ?? null, live: !!b.live, inPlay: !!b.inPlay, message: b.status === 'placed' ? '' : (b.message ?? ''),
      result: b.result ?? null, profit: b.betikaProfit ?? b.profit ?? null, finalScore: b.finalScore ?? null,
      betika: b.betikaStatus ?? null, mismatch: !!b.mismatch, clv: clv(b),
    })),
  };
}

/** Compact copy of scan opportunities for the page. */
export function summarizeOpps(opps) {
  return opps.slice(0, 40).map((o) => ({
    key: dedupeKey(o), sport: o.sport, matchup: matchup(o), selection: selection(o), market: o.market,
    odds: o.decimal, fair: (1 - (o.pushProb ?? 0)) / o.fairProb, ev: o.ev, start: o.commenceTime, inPlay: !!o.inPlay, model: o.model?.kind ?? null, steam: o.steam?.move ?? null,
  }));
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const sameKey = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());
const cookieKey = (req) => (req.headers.cookie ?? '').split(';').map((c) => c.trim().split('=')).find(([k]) => k === 'evbot_key')?.[1];

/**
 * Serve the dashboard. On this PC only (127.0.0.1) unless DASHBOARD_HOST opens it to the network,
 * which needs DASHBOARD_KEY: the phone opens /?key=... once, gets a cookie, and is let in after that.
 * reload: re-read the bet log on each request (for the standalone dashboard next to a scan in another window).
 */
/**
 * Dashboard data for one account (accounts: [{ name, store, s }], first = main). Each account has
 * its own bet log, balance and real-money switch; scan details are shared.
 */
export function accountData(accounts, name, state = botState, now = new Date()) {
  const a = accounts.find((x) => x.name === name) ?? accounts[0];
  // pauses and halts belong to each account's own executor
  const own = a === accounts[0] ? state : { ...state, ...(state.accountState?.[a.name] ?? { pausedUntil: null, halted: null }) };
  const st = { ...own, mode: { ...state.mode, betikaLive: a.s.betikaLive, liveBetsLive: a.s.liveBetsLive } };
  return { ...dashboardData(a.store, a.s, st, now), account: a.name, accounts: accounts.map((x) => x.name) };
}

export function startDashboard({ store, s, port = 3000, log = console, state = botState, reload = false,
  host = s?.dashboardHost || '127.0.0.1', key = s?.dashboardKey || '', accounts = null, bets = null, memory = new Memory() }) {
  const accts = accounts?.length ? accounts : [{ name: 'main', store, s }];
  // Betika's fixtures and live scores for Jarvis (the bet commands' feed)
  const desk = bets?.feed ? new SportsDesk({ feed: bets.feed, sports: bets.sports ?? ['soccer', 'basketball'], log }) : null;
  if (desk && brainConfig()) desk.warm();
  if (!LOCAL_HOSTS.has(host) && String(key).length < 16) {
    log.error?.('dashboard: DASHBOARD_HOST opens it to other devices, so DASHBOARD_KEY must be set (16+ random characters) - showing it on this PC only');
    host = '127.0.0.1';
  }
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (key) {
      const given = url.searchParams.get('key');
      if (given != null) {
        if (!sameKey(given, key)) { res.writeHead(401, { 'content-type': 'text/plain' }); return setTimeout(() => res.end('wrong key'), 1000); }
        res.writeHead(303, { location: '/', 'set-cookie': `evbot_key=${encodeURIComponent(key)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000` });
        return res.end();
      }
      const c = cookieKey(req);
      if (!c || !sameKey(decodeURIComponent(c), key)) {
        res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' });
        return res.end('EV Bot dashboard: open this address with ?key=<your DASHBOARD_KEY> at the end, once.');
      }
    }
    if (url.pathname === '/api/state') {
      if (reload) for (const a of accts) a.store.reload();
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      // a hedge alert waiting for your tap (main account), shown at the top of the page
      // live bets: the games in play this account has money on (Betika live feed, cached 15 s)
      const acct = accts.find((x) => x.name === url.searchParams.get('account')) ?? accts[0];
      const liveBets = bets?.liveBoard ? await bets.liveBoard(acct.store).catch(() => []) : [];
      // events: what the bot last told you (Telegram), for Jarvis to show and read out
      return res.end(JSON.stringify({ ...accountData(accts, url.searchParams.get('account'), state), hedgeAlert: bets?.currentAlert?.() ?? null, liveBets, events: events.slice(-20) }));
    }
    // Jarvis's natural voice: ?t=<a sentence> -> WAV; 204 + x-voice-off: <why> when only the browser's voice is available
    if (url.pathname === '/api/speak') {
      const r = await speak(url.searchParams.get('t'));
      if (r.audio) { res.writeHead(200, { 'content-type': 'audio/wav', 'cache-control': 'no-store' }); return res.end(r.audio); }
      res.writeHead(204, { 'x-voice-off': encodeURIComponent(r.error ?? 'off'), 'cache-control': 'no-store' });
      return res.end();
    }
    if (url.pathname === '/api/ask') {
      if (reload) for (const a of accts) a.store.reload();
      let out;
      // a bet command ("bet on arsenal over 1.5") is looked up and shown for confirming; anything else is a question
      const q = url.searchParams.get('q'), ctx = { accounts: accts, state, account: url.searchParams.get('account') };
      try {
        // "remember that ...", "what do you remember?", "forget ..." first; then a bet command; then a question
        out = memoryCommand(q, memory, { brainOn: !!brainConfig() }) ?? (bets && await bets.preview(q)) ?? answer(q, ctx);
        // a question the rules don't know: the AI brain answers, with a briefing of the bot's state to go on
        if (brainConfig() && forBrain(q, out)) {
          // what it knows about the bot: the briefing, plus results this week and all time
          const known = [...answer('briefing', ctx).lines, ...['how am i doing this week', 'how am i doing overall']
            .map((x) => answer(x, ctx)).filter((r) => /^Results/.test(r.title)).map((r) => `${r.title.replace(/ - .*/, '')}: ${r.lines.join(' ')}`),
            ...answer('strategies', ctx).lines.slice(0, 12).map((l) => `Strategies: ${l}`)];
          const games = desk ? await desk.brief(q).catch(() => []) : [];
          const smart = await think(q, known, { facts: out.unknown ? null : out, memories: memory.list(), games });
          // what it picked up about you ("REMEMBER: the user supports Arsenal") is kept, and shown under the reply
          const noted = (smart?.learned ?? []).map((t) => memory.add(t, { by: 'jarvis' }).note).filter(Boolean);
          if (smart && noted.length) smart.noted = noted;
          // the AI service failed (limit, no internet): the rules' own answer is better than an error
          if (smart && !(smart.failed && !out.unknown)) out = { ...smart, suggest: out.unknown ? smart.suggest : out.suggest };
        }
        else if (out.unknown) out.lines = [...out.lines.slice(0, -1), 'To let me answer anything, give me an AI brain: LLM_PROVIDER in .env (see .env.example).', 'Or try one of these:'];
      }
      catch (e) { log.warn?.(`assistant: ${e.message}`); out = { title: 'Sorry', lines: ['Something went wrong answering that - try another question.'], suggest: [] }; }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(JSON.stringify(out));
    }
    // place a bet shown by /api/ask: POST {"confirm": "<token>"}. The token is single-use, lasts 2 minutes and is
    // only ever sent to this page, so another website can't place a bet through your browser.
    if (url.pathname === '/api/bet') {
      const send = (code, out) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(out)); };
      if (req.method !== 'POST' || !/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return send(405, { title: 'Not allowed', lines: [] });
      if (!bets) return send(404, { title: 'Bet commands are off', lines: ['Start the bot in scan mode with Betika on.'] });
      let body = '';
      try {
        for await (const chunk of req) { body += chunk; if (body.length > 2000) throw new Error('too long'); }
        const out = await bets.confirm(JSON.parse(body).confirm);
        return send(200, out);
      } catch (e) {
        log.warn?.(`bet command: ${e.message}`);
        return send(400, { title: 'Bet not placed', lines: ['Something went wrong - check My Bets on Betika before trying again.'] });
      }
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(PAGE);
    }
    if (url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
    res.writeHead(404); res.end('not found');
  });
  server.on('error', (e) => log.warn?.(`dashboard: ${e.code === 'EADDRINUSE' ? `port ${port} is busy - set DASHBOARD_PORT` : e.message}`));
  server.listen(port, host, () => {
    const keyNote = key ? '/?key=<DASHBOARD_KEY>' : '';
    log.info?.(`dashboard: http://localhost:${port}${keyNote}`);
    if (!LOCAL_HOSTS.has(host)) {
      const ips = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
      for (const ip of ips) log.info?.(`dashboard on your phone (same Wi-Fi): http://${ip}:${port}${keyNote}`);
    }
  });
  return server;
}

// One self-contained page: no external scripts or fonts; all text inserted with textContent.
const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>EV Bot Dashboard</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;600;700&family=Space+Grotesk:wght@600;700&display=swap" rel="stylesheet">
<script>try{document.documentElement.dataset.theme=localStorage.getItem('evbot-theme')==='light'?'light':'dark'}catch{document.documentElement.dataset.theme='dark'}</script>
<style>
:root,:root[data-theme=dark]{--s1:#e6c987;--s2:#5b9cf0;--grid:#1c2c25;--bg:#070908;--card:#0f1613;--ink:#f7f5ef;--mut:#a7b4ad;--line:#233a30;--ok:#2fd38a;--okbg:rgba(47,211,138,.12);--onok:#07130d;--warn:#f0b44c;--warnbg:rgba(240,180,76,.12);--bad:#ff5a6e;--badbg:rgba(255,90,110,.12);--acc:#e6c987;--accbg:rgba(230,201,135,.12);--onacc:#15110a;--accbtn:linear-gradient(135deg,#f3dfa6 0%,#d6b46a 45%,#a8823a 100%);--hair:rgba(214,180,106,.22);--head:linear-gradient(160deg,#0d3a28 0%,#0a1f17 55%,#08110d 100%);color-scheme:dark}
:root[data-theme=light]{--s1:#a8823a;--s2:#2f6fd1;--grid:#ece8f3;--bg:#f6f4fa;--card:#fff;--ink:#1a1526;--mut:#645b78;--line:#e3ddee;--ok:#0e7a49;--okbg:#e7f6ee;--onok:#fff;--warn:#b86e00;--warnbg:#fff4e0;--bad:#d92d50;--badbg:#fdecef;--acc:#075b3c;--accbg:rgba(7,91,60,.1);--onacc:#fff;--accbtn:linear-gradient(160deg,#0b5c3d 0%,#075b3c 60%,#063f2a 100%);--hair:rgba(168,130,58,.3);--head:linear-gradient(160deg,#0b5c3d 0%,#075b3c 60%,#063f2a 100%);color-scheme:light}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 Manrope,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}
header{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;justify-content:space-between;padding:16px;border-bottom:1px solid var(--line);background:var(--card)}
h1{font-size:18px;margin:0}main{padding:16px;max-width:1200px;margin:0 auto;display:grid;grid-template-columns:minmax(0,1fr);gap:16px}
.ctl{font:inherit;font-size:12px;font-weight:700;padding:4px 12px;border-radius:999px;border:1px solid currentColor;background:transparent;cursor:pointer}.ctl.stop{color:var(--bad)}.ctl.go{color:var(--ok)}
.pills{display:flex;flex-wrap:wrap;gap:6px}.pill{padding:3px 10px;border-radius:999px;font-size:12px;font-weight:600;background:var(--accbg);color:var(--acc)}
.pill.ok{background:var(--okbg);color:var(--ok)}.pill.warn{background:var(--warnbg);color:var(--warn)}.pill.bad{background:var(--badbg);color:var(--bad)}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}
.tile,.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px;min-width:0}
.tile .k{color:var(--mut);font-size:12px}.tile .v{font-size:22px;font-weight:700;margin-top:2px;font-variant-numeric:tabular-nums}.tile .s{color:var(--mut);font-size:12px}
.bar{height:6px;border-radius:3px;background:var(--line);margin-top:8px;overflow:hidden}.bar i{display:block;height:100%;background:var(--acc)}
h2{font-size:15px;margin:0 0 10px}.scroll{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:7px 8px;border-bottom:1px solid var(--line);white-space:nowrap}
th{color:var(--mut);font-weight:600;font-size:12px}td.num,th.num{text-align:right}.muted{color:var(--mut)}.empty{color:var(--mut);padding:12px 0}
.pos{color:var(--ok);font-weight:600}.neg{color:var(--bad)}
.chart-head{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;justify-content:space-between;margin-bottom:6px}
.seg{display:inline-flex;border:1px solid var(--line);border-radius:8px;overflow:hidden}
.seg button{font:inherit;font-size:12px;padding:5px 12px;border:0;background:transparent;color:var(--mut);cursor:pointer}
.seg button[aria-pressed=true]{background:var(--accbg);color:var(--acc);font-weight:600}
.legend{display:flex;gap:16px;font-size:12px;color:var(--mut)}.legend span{display:inline-flex;align-items:center;gap:6px}
.key{display:inline-block;width:14px;height:2px;border-radius:1px}
.chart{position:relative;width:100%;height:260px}.chart svg{display:block;width:100%;height:100%;overflow:visible}
.chart svg:focus{outline:2px solid var(--acc);outline-offset:4px;border-radius:4px}
.tip{position:absolute;pointer-events:none;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:8px 10px;font-size:12px;
  box-shadow:0 4px 16px rgba(0,0,0,.12);min-width:180px;max-width:260px;display:none;z-index:2}
.tip .t{color:var(--mut);margin-bottom:4px}.tip .r{display:flex;justify-content:space-between;gap:12px;font-variant-numeric:tabular-nums}
.tip .sw{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px}
details.tv{margin-top:8px}details.tv summary{cursor:pointer;color:var(--mut);font-size:12px}
.alerts{display:grid;gap:8px}.alerts:empty{display:none}
.alert{display:flex;gap:10px;align-items:flex-start;border:1px solid var(--line);border-left-width:4px;border-radius:10px;padding:10px 12px;background:var(--card)}
.alert.critical{border-left-color:var(--bad);background:var(--badbg)}.alert.warning{border-left-color:var(--warn);background:var(--warnbg)}
.alert .ic{font-weight:700;line-height:1.3}.alert.critical .ic,.alert.critical .lv{color:var(--bad)}.alert.warning .ic,.alert.warning .lv{color:var(--warn)}
.alert .lv{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;margin-right:6px}.alert .tt{font-weight:600}.alert .dt{color:var(--mut)}
.split{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:16px}.split h3{font-size:13px;margin:4px 0 6px;color:var(--mut);font-weight:600}
.note{color:var(--mut);font-size:12px;margin-top:8px}
.chart-empty{display:flex;align-items:center;justify-content:center;height:100%;color:var(--mut);text-align:center;padding:0 16px}
.chat-log{display:grid;gap:10px;max-height:360px;overflow-y:auto;margin-bottom:10px}.chat-log:empty{display:none}
.msg{padding:9px 12px;border-radius:10px;max-width:min(100%,640px);overflow-wrap:anywhere}.msg.me{justify-self:end;background:var(--accbg);color:var(--acc);font-weight:600}
.msg.bot{background:var(--bg);border:1px solid var(--line)}.msg.bot .tt{font-weight:600;margin-bottom:4px}.msg.bot p{margin:3px 0}
.chat-form{display:flex;gap:8px}.chat-form input{flex:1;min-width:0;font:inherit;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--ink)}
.chat-form button,.chips button{font:inherit;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--ink);cursor:pointer}
.chat-form button{padding:8px 14px;background:var(--accbtn);color:var(--onacc);border-color:transparent;font-weight:700}
@keyframes flash{0%{box-shadow:0 0 0 3px var(--acc)}100%{box-shadow:0 0 0 0 transparent}}section.flash{animation:flash 2.2s ease-out}
.jarvis{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:10px}.jarvis button{font:inherit;padding:7px 14px;border-radius:999px;border:1px solid var(--line);background:var(--card);color:var(--ink);cursor:pointer}
.jarvis button.on{background:var(--accbtn);border-color:transparent;color:var(--onacc);font-weight:700}.jarvis label{display:flex;align-items:center;gap:6px;cursor:pointer}.jarvis .muted{font-size:12px}
.msg.jv{border-left:3px solid var(--acc)}.msg.jv .tt{color:var(--acc)}
.bet-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}.bet-actions button{font:inherit;padding:7px 14px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--ink);cursor:pointer}
.bet-actions button.go{background:var(--ok);border-color:var(--ok);color:var(--onok);font-weight:700}.bet-actions button:disabled{opacity:.6;cursor:default}
.hedges{display:grid;gap:10px;margin-top:8px}.hrow{border:1px solid var(--line);border-radius:10px;padding:10px 12px}.hrow .top{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:baseline;justify-content:space-between}.hrow .game{font-weight:600}.hrow .tag{font-size:11px;font-weight:700;padding:1px 8px;border-radius:999px;background:var(--accbg);color:var(--acc)}.hrow .tag.auto{background:var(--warnbg);color:var(--warn)}
.hgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px;margin-top:8px}.hgrid>div{background:var(--bg);border-radius:8px;padding:8px 10px}.hgrid .k{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:var(--mut)}.hgrid .v{font-weight:600;font-variant-numeric:tabular-nums}.hgrid .s{font-size:12px;color:var(--mut)}
.hedge-alert{border:2px solid var(--warn);background:var(--warnbg);border-radius:12px;padding:12px 14px;margin-bottom:12px}.hedge-alert .tt{font-weight:700;font-size:15px}.hedge-alert p{margin:4px 0;white-space:pre-wrap}.hedge-alert .muted{font-size:12px}
.bet-result{margin-top:8px;padding-top:8px;border-top:1px solid var(--line)}
.lives{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:10px;margin-top:8px}.live{border:1px solid var(--line);border-radius:10px;padding:10px 12px}
.live .meta{display:flex;flex-wrap:wrap;gap:4px 10px;font-size:12px;color:var(--mut)}.live .meta .now{font-weight:700;color:var(--bad)}
.live .sb{display:grid;grid-template-columns:1fr auto;gap:2px 10px;margin:6px 0;font-size:15px}.live .sb .n{font-weight:600}.live .sb .p{font-weight:700;font-variant-numeric:tabular-nums;text-align:right}
.live .per{font-size:12px;color:var(--mut);font-variant-numeric:tabular-nums}
.live table.st{width:100%;font-size:12px;margin:6px 0;border-collapse:collapse}.live table.st td{padding:2px 4px;border-top:1px solid var(--line);font-variant-numeric:tabular-nums}.live table.st{table-layout:fixed}.live table.st td:not(:first-child){text-align:center;width:30%}.live table.st td.tn{overflow:hidden;text-overflow:ellipsis;color:var(--mut)}
.live .lb{border-top:1px solid var(--line);padding-top:6px;margin-top:6px;font-size:13px}.live .lb+.lb{margin-top:4px}.live .lb .h{display:flex;gap:6px;align-items:baseline;flex-wrap:wrap}.live .lb .sel{font-weight:600}
.live .lb .tag{font-size:10px;font-weight:700;padding:0 6px;border-radius:999px;background:var(--accbg);color:var(--acc)}.live .lb .tag.w{background:var(--warnbg);color:var(--warn)}
.live .lb .x{color:var(--mut);font-size:12px;font-variant-numeric:tabular-nums}.live .lb .good{color:var(--ok);font-weight:600}.live .lb .bad{color:var(--bad);font-weight:600}.live .lb .even{color:var(--warn);font-weight:600}
.live .meta .arbm{color:var(--ok)}.live .arbg{font-weight:600;margin:6px 0 2px}.live .arbp{color:var(--ok);font-weight:600;font-size:13px;border-top:1px solid var(--line);padding-top:6px;margin-top:6px}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}.chips button{font-size:12px;padding:4px 10px;border-radius:999px;color:var(--acc)}
/* EchoStake look */
h1,h2,.tile .v,.live .sb .p{font-family:'Space Grotesk',Manrope,system-ui,sans-serif;letter-spacing:-.015em}
:root:not([data-theme=light]) body{background:radial-gradient(1200px 520px at 50% -180px,rgba(13,90,60,.32),transparent 70%),radial-gradient(900px 400px at 100% 0%,rgba(214,180,106,.05),transparent 70%),var(--bg);background-attachment:fixed}
header{background:var(--head);border-bottom:1px solid var(--hair);color:#f7f5ef}header .muted{color:rgba(247,245,239,.72)}
header .pill{background:rgba(230,201,135,.16);color:#f3dfa6}header .pill.ok{background:rgba(47,211,138,.18);color:#8af0c0}header .pill.warn{background:rgba(240,180,76,.2);color:#ffd28a}header .pill.bad{background:rgba(255,90,110,.2);color:#ffb3bd}header .ctl.stop{color:#ff9aa6}header .ctl.go{color:#8af0c0}header .seg{border-color:rgba(247,245,239,.25)}header .seg button{color:rgba(247,245,239,.75)}header .seg button[aria-pressed=true]{background:rgba(230,201,135,.18);color:#f3dfa6}
.brand{display:flex;align-items:center;gap:10px}.brand .mark{width:34px;height:34px;border-radius:10px;display:grid;place-items:center;background:linear-gradient(135deg,#f3dfa6 0%,#d6b46a 45%,#a8823a 100%);color:#15110a;box-shadow:0 6px 18px rgba(214,180,106,.25)}
.brand .mark svg{width:20px;height:20px}.brand small{display:block;font-size:11px;font-weight:600;color:rgba(247,245,239,.65);letter-spacing:.04em;text-transform:uppercase}
.thm{font:inherit;width:34px;height:34px;border-radius:999px;border:1px solid rgba(247,245,239,.25);background:transparent;color:#f7f5ef;cursor:pointer;display:grid;place-items:center}.thm svg{width:17px;height:17px}.thm:hover{background:rgba(247,245,239,.08)}
.tile,.card{border-radius:14px}
:root:not([data-theme=light]) .tile,:root:not([data-theme=light]) .card{background:linear-gradient(180deg,color-mix(in srgb,var(--card) 88%,#0f3d2b) 0%,var(--card) 140px);border-color:color-mix(in srgb,var(--line) 85%,#d6b46a);box-shadow:inset 0 1px 0 rgba(255,255,255,.035),0 10px 30px rgba(0,0,0,.35)}
.bar i{background:var(--accbtn)}
@keyframes up{0%{box-shadow:inset 0 0 0 2px var(--ok);background:color-mix(in srgb,var(--ok) 22%,transparent)}100%{box-shadow:inset 0 0 0 0 transparent}}
@keyframes down{0%{box-shadow:inset 0 0 0 2px var(--bad);background:color-mix(in srgb,var(--bad) 22%,transparent)}100%{box-shadow:inset 0 0 0 0 transparent}}
@keyframes chg{0%{color:var(--acc);text-shadow:0 0 12px var(--acc)}100%{text-shadow:none}}
.f-up{animation:up 1.6s ease-out;border-radius:6px}.f-down{animation:down 1.6s ease-out;border-radius:6px}.f-chg{animation:chg 2s ease-out}
.f-up::after{content:' ▲';color:var(--ok);font-size:10px}.f-down::after{content:' ▼';color:var(--bad);font-size:10px}
@media (prefers-reduced-motion:reduce){.f-up,.f-down,.f-chg{animation:none}}
</style></head><body>
<header><div class="brand"><span class="mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9M12 3C9.5 5.6 8.2 8.6 8.2 12s1.3 6.4 3.8 9"/></svg></span><div><h1>EV Bot</h1><small>EchoStake</small></div></div><div class="seg" id="accts" role="group" aria-label="Betika account" hidden></div><div class="pills" id="pills"></div><button type="button" class="ctl" id="ctl" hidden></button><div class="muted" id="updated"></div><button type="button" class="thm" id="thm" aria-label="Light or dark"></button></header>
<main>
<section class="hedge-alert" id="hedgealert" aria-live="assertive" hidden></section>
<section class="alerts" id="alerts" aria-live="polite"></section>
<section class="tiles" id="tiles"></section>
<section class="card" aria-label="Live bets"><h2>Live bets</h2><div class="muted" id="livenote"></div><div class="lives" id="lives" aria-live="polite"></div></section>
<section class="card" aria-label="Arbitrage" id="arbcard"><h2>Arbitrage</h2><div class="muted" id="arbnote"></div><div class="lives" id="arbs"></div></section>
<section class="card" aria-label="Ask the bot">
  <h2>Jarvis - ask the bot</h2>
  <div class="jarvis"><button type="button" id="jmic" aria-pressed="false">Talk</button><button type="button" id="jbrief">Brief me</button>
    <label><input type="checkbox" id="jvoice"> Speak replies and news</label><label><input type="checkbox" id="jwake"> Always listen for "Jarvis"</label><span class="muted" id="jstat"></span></div>
  <div class="chat-log" id="chatlog" aria-live="polite"></div>
  <form class="chat-form" id="chatform" autocomplete="off"><input id="chatq" maxlength="300" placeholder="e.g. Why no bets? or: bet on arsenal over 1.5 for 100" aria-label="Your question"><button type="submit">Ask</button></form>
  <div class="chips" id="chips"></div>
  <div class="note">Answers about the bot come from your bet log, settings and the bot's live state, worked out on this PC. Anything else is answered by an AI model only if you set one up in .env (LLM_PROVIDER): that question, the last few lines of the chat and a short summary of the bot (today's results, open bets, balance) and what Jarvis remembers about you are then sent to that service - with Ollama they stay on this PC. Jarvis remembers what you tell it (&quot;remember that ...&quot;) and facts it picks up in conversation, in jarvis-memory.json on this PC; ask &quot;what do you remember?&quot;, or say &quot;forget ...&quot;. It won't keep passwords, PINs or account numbers. The voice: with Groq set up, what Jarvis says (only that) is sent to Groq to be spoken in a natural voice; otherwise it is your browser's own (TTS=browser in .env keeps it that way). Talk and Always listen use your browser's speech recognition, which sends what the microphone hears to Google (Chrome) or Microsoft (Edge) to turn it into text - with Always listen on, that is everything said near this PC while the page is open. It can't change settings. A command starting with &quot;bet&quot; (e.g. bet on arsenal over 1.5 for 100) is looked up on Betika and placed on your main account only after you press Place bet, within your daily limits; the scan carries on as normal.</div>
</section>
<section class="card">
  <div class="chart-head">
    <h2 style="margin:0">Profit over settled bets</h2>
    <div class="seg" role="group" aria-label="Which bets"><button id="cv-real" aria-pressed="true">Real bets</button><button id="cv-dry" aria-pressed="false">Dry runs</button></div>
  </div>
  <div class="legend"><span><i class="key" style="background:var(--s1)"></i>Actual profit</span><span><i class="key" style="background:var(--s2)"></i>Expected (stake × EV)</span></div>
  <div class="chart" id="chart"><div class="tip" id="tip" role="status"></div></div>
  <details class="tv"><summary>Show as table</summary><div class="scroll"><table id="cvtable"></table></div></details>
</section>
<section class="card">
  <div class="chart-head">
    <h2 style="margin:0">Profit by strategy, sport and market</h2>
    <div class="seg" role="group" aria-label="Which bets"><button id="bd-real" aria-pressed="true">Real bets</button><button id="bd-dry" aria-pressed="false">Dry runs</button></div>
  </div>
  <h3>By strategy</h3><div class="scroll"><table id="bystrategy"></table></div>
  <div class="split">
    <div><h3>By sport</h3><div class="scroll"><table id="bysport"></table></div></div>
    <div><h3>By market</h3><div class="scroll"><table id="bymarket"></table></div></div>
  </div>
  <div class="note">CLV (closing line value): your odds against Pinnacle's last fair price before the start. Above 0 means you beat the close, the clearest early sign of a real edge. Profit needs hundreds of bets to settle down; CLV is meaningful after about 50.</div>
</section>
<section class="card"><h2>Current +EV opportunities</h2><div class="scroll"><table id="opps"></table></div><div class="muted" id="closest"></div></section>
<section class="card"><h2>Hedges</h2><div class="muted" id="hedgenote"></div><div class="hedges" id="hedges"></div></section>
<section class="card"><h2>Recent bets</h2><div class="scroll"><table id="bets"></table></div></section>
</main>
<script>
const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
// light or dark (dark by default, as on EchoStake), remembered on this PC; the chart follows by itself
const SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
function themeButton() {
  const light = document.documentElement.dataset.theme === 'light';
  $('thm').innerHTML = light ? MOON : SUN;
  $('thm').title = light ? 'Switch to dark' : 'Switch to light';
}
$('thm').addEventListener('click', () => {
  const t = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('evbot-theme', t); } catch {}
  themeButton();
});
themeButton();
// EchoStake's change effects: a price that moved flashes green (up) or red (down); a new score glows gold
const seen = new Map();
function flash(node, key, value, numeric) {
  const was = seen.get(key); seen.set(key, value);
  if (was !== undefined && was !== value) node.classList.add(numeric ? (Number(value) > Number(was) ? 'f-up' : 'f-down') : 'f-chg');
  return node;
}
const kes = (n) => 'KES ' + Math.round(n ?? 0).toLocaleString();
const pct = (x) => (x == null ? '' : (x >= 0 ? '+' : '') + (x * 100).toFixed(1) + '%');
const time = (t) => t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
const ago = (t) => { if (!t) return 'never'; const s = Math.round((Date.now() - new Date(t)) / 1000); return s < 90 ? s + 's ago' : s < 5400 ? Math.round(s / 60) + ' min ago' : s < 172800 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' days ago'; };
function table(t, cols, rows, empty) {
  t.replaceChildren();
  if (!rows.length) { const tr = el('tr'); const td = el('td', empty, 'empty'); td.colSpan = cols.length; tr.append(td); t.append(tr); return; }
  const h = el('tr'); for (const c of cols) h.append(el('th', c.h, c.num ? 'num' : '')); t.append(h);
  for (const r of rows) { const tr = el('tr'); for (const c of cols) { const v = c.f(r); const td = el('td', v.t ?? v, (c.num ? 'num ' : '') + (v.c ?? '')); tr.append(td); } t.append(tr); }
}
function tile(k, v, s, ratio) {
  const d = el('div', null, 'tile'); d.append(el('div', k, 'k'), el('div', v, 'v')); if (s) d.append(el('div', s, 's'));
  if (ratio != null) { const b = el('div', null, 'bar'); const i = el('i'); i.style.width = Math.min(100, ratio * 100) + '%'; b.append(i); d.append(b); }
  return d;
}
function resultTile(k, r) {
  const d = tile(k, (r.profit >= 0 ? '+' : '') + kes(r.profit),
    r.won + 'W ' + r.lost + 'L ' + r.push + 'P · ROI ' + (r.roi == null ? '–' : pct(r.roi)) + ' · expected ' + kes(r.expected) + ' · ' + r.pending + ' unsettled');
  d.querySelector('.v').className = 'v ' + (r.profit > 0 ? 'pos' : r.profit < 0 ? 'neg' : '');
  return d;
}
const statusClass = (s) => s === 'placed' ? 'pos' : (s === 'rejected' || s === 'error' || s === 'unknown') ? 'neg' : 'muted';
let account = (() => { try { return localStorage.getItem('evbot-account') || 'main'; } catch { return 'main'; } })();
function chips(list) { const c = $('chips'); c.replaceChildren(); for (const q of list) { const b = el('button', q); b.type = 'button'; b.onclick = () => ask(q); c.append(b); } }
// ---- Jarvis moves the page: "show me the hedges", "go to recent bets", "I want to see arbitrage", "scroll down",
// "back to the top". The section is scrolled to and lit up for a moment; nothing is asked of the bot.
const PLACES = [
  [/hedg/, 'Hedges', 'the hedges'],
  [/arb/, 'Arbitrage', 'arbitrage'],
  [/live/, 'Live bets', 'your live bets'],
  [/^bets$|(recent|last|latest|all|my|placed|past) bets|bets? (list|history|table)|history/, 'Recent bets', 'your recent bets'],
  [/opportunit|\\+ ?ev|\\bev\\b|value bets|edges?\\b|picks/, 'Current +EV opportunities', 'the current opportunities'],
  [/strateg|by sport|by market|breakdown/, 'Profit by strategy', 'profit by strategy, sport and market'],
  [/profit|chart|graph|curve/, 'Profit over settled bets', 'the profit chart'],
  [/jarvis|chat/, 'Jarvis', 'the chat'],
  [/^(the )?(top|start|beginning|summary|tiles|overview|dashboard)$/, null, 'the top'],
  [/^(the )?(bottom|end)$/, 'Recent bets', 'the bottom'],
];
const NAV = /^(?:please |can you |could you |now )?(?:show(?: me)?|take me to|go(?: back)? to|scroll(?: down| up| back)?(?: to)?|move to|open|jump to|where (?:is|are)|let me see|i want to see|i'd like to see|bring up|back to)\\s+(?:the |my )?(.+?)[.!?]*$/i;
function sectionOf(label) {
  if (!label) return null;
  const h = [...document.querySelectorAll('section h2')].find((x) => x.textContent.trim().startsWith(label));
  return h ? h.closest('section') : null;
}
function goTo(q) {
  const s = q.toLowerCase().trim().replace(/[.!?]+$/, '');
  if (/^(scroll )?(down|lower)( a bit| more)?$/.test(s) || /^scroll down$/.test(s)) { window.scrollBy({ top: innerHeight * 0.8, behavior: 'smooth' }); return 'Scrolling down.'; }
  if (/^(scroll )?up( a bit| more)?$/.test(s)) { window.scrollBy({ top: -innerHeight * 0.8, behavior: 'smooth' }); return 'Scrolling up.'; }
  const m = NAV.exec(s);
  if (!m) return null;
  const want = m[1].trim();
  const p = PLACES.find(([re]) => re.test(want));
  if (!p) return null;
  if (p[2] === 'the top') { window.scrollTo({ top: 0, behavior: 'smooth' }); return 'Back to the top.'; }
  const sec = sectionOf(p[1]);
  if (!sec) return null;
  if (p[2] === 'the bottom') { window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }); return 'Down to the bottom.'; }
  sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
  sec.classList.remove('flash'); void sec.offsetWidth; sec.classList.add('flash');
  setTimeout(() => sec.classList.remove('flash'), 2200);
  return 'Here ' + (/s$/.test(p[2]) && !/^(the profit|profit)/.test(p[2]) ? 'are ' : 'is ') + p[2] + '.';
}
async function ask(q) {
  q = String(q || '').trim(); if (!q) return;
  const gen = ++askGen; jHushUntil = 0; // a newer question (or calling Jarvis) silences this one's answer
  const log = $('chatlog'); log.append(el('div', q, 'msg me')); $('chatq').value = '';
  // "Jarvis, bet on ..." works like "bet on ..."; the name alone asks for a briefing
  const asked = q.replace(/^(hey |hi |ok |okay )?jarvis[ ,.!?:-]*/i, '') || 'briefing';
  const went = goTo(asked);
  if (went) { const m = el('div', null, 'msg bot'); m.append(el('p', went)); log.append(m); log.scrollTop = log.scrollHeight; jsay(went); return; }
  const wait = el('div', 'Thinking...', 'msg bot muted'); log.append(wait); log.scrollTop = log.scrollHeight;
  let r; try { r = await (await fetch('/api/ask?account=' + encodeURIComponent(account) + '&q=' + encodeURIComponent(asked), { cache: 'no-store' })).json(); }
  catch { r = { title: 'Bot not reachable', lines: ['Is the bot running?'], suggest: [] }; }
  wait.remove();
  const m = el('div', null, 'msg bot'); m.append(el('div', r.title, 'tt'));
  for (const line of r.lines || []) m.append(el('p', line));
  for (const n of r.noted || []) m.append(el('p', 'Remembered: ' + n, 'muted'));
  if (r.confirm) m.append(betButtons(r));
  log.append(m); while (log.children.length > 40) log.firstChild.remove();
  log.scrollTop = log.scrollHeight;
  if (r.suggest && r.suggest.length) chips(r.suggest);
  if (gen !== askGen) return;
  // r.say: the AI's reply with its tone ("[cheerful] ..."); otherwise the tone is guessed from the words
  jsay((r.say || (r.title === 'Jarvis' ? [] : [r.title]).concat((r.lines || []).slice(0, 6)).join('. ')) + (r.confirm ? '. Say confirm to place it, or cancel.' : ''));
}
// a bet command's preview: Place bet / Cancel. Each preview can be placed once; the buttons go away after a click.
function betButtons(r) {
  const row = el('div', null, 'bet-actions');
  const go = el('button', r.button || ((r.real ? 'Place bet - ' : 'Dry run - ') + kes(r.stake) + ' @ ' + r.odds), 'go'); go.type = 'button';
  const no = el('button', 'Cancel'); no.type = 'button';
  pendingBet = { go, no }; pendingAt = Date.now(); // for a spoken "confirm" / "cancel"
  no.onclick = () => { row.replaceChildren(el('p', 'Cancelled - nothing placed.', 'muted')); jsay('Cancelled. Nothing placed.'); };
  go.onclick = async () => {
    go.disabled = no.disabled = true; go.textContent = 'Placing...';
    let out;
    try {
      const res = await fetch('/api/bet', { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify({ confirm: r.confirm }) });
      out = await res.json();
    } catch { out = { title: 'Bot not reachable', lines: ['Check My Bets on Betika before trying again.'] }; }
    const done = el('div', null, 'bet-result ' + (out.status === 'placed' ? 'pos' : ['dry_run', 'started', 'stopped'].includes(out.status) ? '' : 'neg'));
    done.append(el('div', out.title, 'tt'));
    for (const line of out.lines || []) done.append(el('p', line));
    row.replaceWith(done);
    jsay([out.title].concat((out.lines || []).slice(0, 2)).join('. '));
    refresh();
  };
  row.append(go, no);
  return row;
}
$('chatform').addEventListener('submit', (e) => { e.preventDefault(); ask($('chatq').value); });

// ---- Jarvis: speaks replies and the bot's news (bets, hedges, arbs, halts) and takes spoken questions and commands.
// Free and in the browser: the voice is the computer's own; listening uses the browser's speech recognition
// (Chrome / Edge send the audio to Google / Microsoft to turn it into text). Bets still need "confirm" or the button.
// The voice: natural speech from the AI service when it has one (only the words Jarvis says are sent), else the
// browser's best voice.
let pendingBet = null, pendingAt = 0, jSpokeAt = 0, jHushUntil = 0, askGen = 0, jSaid = '', lastEvent = null, voiceOn = false, voiceReady = false;
try { voiceOn = localStorage.getItem('evbot-voice') === '1'; } catch {}
$('jvoice').checked = voiceOn;
function sayable(t) {
  return String(t).replace(/[+]KES ([0-9][0-9.,]*)/g, 'plus $1 shillings').replace(/-KES ([0-9][0-9.,]*)/g, 'minus $1 shillings')
    .replace(/KES ([0-9][0-9.,]*)/g, '$1 shillings').replace(/ @ /g, ' at ').replace(/[+]([0-9])/g, 'plus $1')
    .replace(/([0-9])%/g, '$1 percent').replace(/\\bEV\\b/g, 'E V').replace(/\\bCLV\\b/g, 'C L V').replace(/\\bROI\\b/g, 'R O I')
    .replace(/\\bvs\\.? /gi, 'versus ').replace(/ - /g, ', ')
    .replace(/[\\u{1F300}-\\u{1FAFF}\\u{2600}-\\u{27BF}]/gu, '').replace(/[_*#]/g, ' ').replace(/\\s+/g, ' ').trim();
}
// short pieces, a sentence or two each: the first starts playing quickly and the voice pauses where a person would
// Jarvis's mood for words the AI didn't write (built-in answers, the bot's news): Orpheus reads "[concerned]" etc.
// as how to say what follows. Nothing matched: its natural voice.
const TAG = /\\[[^\\]]{1,30}\\]/g;
function moodOf(t) {
  if (/\\b(stopped|halted|failed|error|rejected|critical|lost|losing|minus|could not|can't reach|not reachable|limit reached|warning|heads up|stop-loss|behind)\\b/i.test(t)) return '[concerned]';
  if (/\\b(heard the odds|why did|joke)\\b/i.test(t)) return '[playful]';
  if (/\\b(won|profit locked|locked in|plus [0-9]|excellent|glad|placed|well done|good news|winning now)\\b/i.test(t)) return '[cheerful]';
  if (/\\b(good (morning|afternoon|evening|night)|hello|welcome|online|thank|my pleasure|any time|right here|at your service)\\b/i.test(t)) return '[warm]';
  return '';
}
// pieces of at most 170 characters: the voice service takes 200 a request, and the tone goes in front of each
function sentences(t) {
  const MAX = 170, out = [];
  for (let s of t.split(/(?<=[.!?])\\s+/)) {
    if (out.length > 1 && (out[out.length - 1] + ' ' + s).length <= MAX) { out[out.length - 1] += ' ' + s; continue; }
    while (s.length > MAX) {
      let cut = s.lastIndexOf(', ', MAX); if (cut < 40) cut = s.lastIndexOf(' ', MAX); if (cut < 20) cut = MAX - 1;
      out.push(s.slice(0, cut + 1).trim()); s = s.slice(cut + 1).trim();
    }
    if (s) out.push(s);
  }
  // the first piece short, so the voice starts sooner: a long first sentence is cut at its first comma
  const first = out[0] || '', cut = first.indexOf(', ', 20);
  if (first.length > 70 && cut > 0 && cut < 70) out.splice(0, 1, first.slice(0, cut + 1), first.slice(cut + 2));
  return out.filter(Boolean);
}
// the browser's own voice, when the natural one isn't available: the best-sounding one it has (Edge's "Natural"
// voices are by far the best; then Google UK English Male), a sentence at a time, a touch slower and deeper
function pickVoice() {
  const vs = window.speechSynthesis ? speechSynthesis.getVoices() : [];
  const en = vs.filter((v) => /^en/i.test(v.lang));
  const male = (v) => /(ryan|thomas|george|daniel|arthur|oliver|guy|christopher|eric|andrew|brian|william|male)/i.test(v.name) && !/female/i.test(v.name);
  const natural = (v) => /natural|online|neural/i.test(v.name);
  const gb = (v) => /en-GB/i.test(v.lang);
  return en.find((v) => natural(v) && gb(v) && male(v)) || en.find((v) => natural(v) && gb(v)) || en.find((v) => natural(v) && male(v))
    || en.find((v) => /Google UK English Male/i.test(v.name)) || en.find((v) => gb(v) && male(v)) || en.find(gb) || en[0] || null;
}
function browserSay(text) {
  if (!window.speechSynthesis) return;
  const v = pickVoice(), parts = sentences(String(text).replace(TAG, ' ').replace(/\\s+/g, ' ').trim());
  parts.forEach((p, i) => {
    const u = new SpeechSynthesisUtterance(p); if (v) { u.voice = v; u.lang = v.lang; }
    u.rate = v && /natural|online|neural/i.test(v.name) ? 1 : 0.96; u.pitch = 0.92;
    if (i === parts.length - 1) u.onend = () => { jSpokeAt = Date.now(); };
    speechSynthesis.speak(u);
  });
}
// the natural voice: the bot turns each piece into speech (Groq's Orpheus) while the previous one plays
let natural = true, naturalRetry = 0, jAudio = null, jBusy = false, jGen = 0;
function jSpeaking() { return jBusy || !!(window.speechSynthesis && speechSynthesis.speaking); }
function jstop() { jGen++; jBusy = false; jSaid = ''; if (jAudio) { jAudio.pause(); jAudio = null; } if (window.speechSynthesis) speechSynthesis.cancel(); }
async function clip(t) {
  try {
    const r = await fetch('/api/speak?t=' + encodeURIComponent(t), { cache: 'no-store' });
    if (r.status === 200) return URL.createObjectURL(await r.blob());
    natural = false; naturalRetry = Date.now() + 600000;
    const why = decodeURIComponent(r.headers.get('x-voice-off') || '');
    if (why && why !== 'off') console.info('Jarvis: natural voice unavailable (' + why + ') - using the browser voice');
  } catch {}
  return null;
}
async function jsay(text) {
  if (!voiceOn || !text || Date.now() < jHushUntil) return;
  jstop(); const gen = jGen;
  // the tone: the AI's own ("[cheerful] ..."), else guessed from the words; it goes in front of every piece, since
  // each piece is spoken separately
  let said = sayable(text).slice(0, 700);
  const lead = /^(\\[[^\\]]{1,30}\\])\\s*/.exec(said);
  if (lead) said = said.slice(lead[0].length);
  const tone = lead ? lead[1] : moodOf(said);
  const parts = sentences(said);
  if (!parts.length) return;
  jSaid = said.toLowerCase();
  if (!natural && Date.now() > naturalRetry) natural = true;
  if (!natural) return browserSay(parts.join(' '));
  jBusy = true;
  // all pieces are made at once (the first is shortest, so it is ready first); each plays as soon as the one before ends
  const clips = parts.map((p) => clip(tone ? tone + ' ' + p : p));
  const drop = (from) => clips.slice(from).forEach((c) => c.then((u) => { if (u) URL.revokeObjectURL(u); }));
  for (let i = 0; i < parts.length; i++) {
    const url = await clips[i];
    if (gen !== jGen) { if (url) URL.revokeObjectURL(url); drop(i + 1); return; }
    if (!url) { jBusy = false; drop(i + 1); return browserSay(parts.slice(i).join(' ')); }
    await new Promise((done) => { jAudio = new Audio(url); jAudio.onended = done; jAudio.onerror = done; jAudio.play().catch(done); });
    URL.revokeObjectURL(url);
    if (gen !== jGen) { drop(i + 1); return; }
  }
  jAudio = null; jBusy = false; jSpokeAt = Date.now(); jSaid = '';
}
// browsers only let a page speak after a click on it: the first click wakes the voice
document.addEventListener('click', () => { if (voiceOn && !voiceReady && window.speechSynthesis) { voiceReady = true; speechSynthesis.cancel(); } }, { once: false });
$('jvoice').addEventListener('change', () => {
  voiceOn = $('jvoice').checked; voiceReady = true;
  try { localStorage.setItem('evbot-voice', voiceOn ? '1' : '0'); } catch {}
  if (voiceOn) jsay('Jarvis online. I will read out replies and anything the bot reports.'); else jstop();
  warmVoice();
});
// "Yes?" is made ahead, so Jarvis answers its name at once
function warmVoice() { if (voiceOn) clip('Yes?').then((u) => { if (u) URL.revokeObjectURL(u); }); }
warmVoice();
$('jbrief').addEventListener('click', () => ask('briefing'));
// the bot's news: every message it sends you (Telegram) since the page opened, shown here and read out
function jarvisEvents(list) {
  if (!list.length) { if (lastEvent == null) lastEvent = 0; return; }
  const top = list[list.length - 1].id;
  if (lastEvent == null || top < lastEvent) { lastEvent = top; return; } // page just opened (or the bot restarted): only newer news
  const fresh = list.filter((e) => e.id > lastEvent); lastEvent = top;
  const log = $('chatlog');
  const spoken = [];
  for (const e of fresh) {
    const lines = String(e.text).split('\\n').filter(Boolean);
    const m = el('div', null, 'msg bot jv'); m.append(el('div', 'Jarvis: ' + lines[0], 'tt'));
    for (const line of lines.slice(1, 8)) m.append(el('p', line));
    log.append(m);
    spoken.push(lines.slice(0, 2).join('. '));
  }
  // all fresh news in one go: one by one, each would cut the one before off
  if (spoken.length) jsay(spoken.slice(-4).join(' ... '));
  while (log.children.length > 40) log.firstChild.remove();
  log.scrollTop = log.scrollHeight;
}
(() => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const mic = $('jmic');
  if (!SR) { mic.disabled = true; $('jstat').textContent = 'Talking needs Chrome or Edge; typing works everywhere.'; return; }
  // Two ways to listen: Talk (one question, then stops) or "Always listen" (keeps listening; acts only on what
  // follows the word "Jarvis", or on the next sentence after "Jarvis" alone / a press of Talk)
  let rec = null, mode = null, wake = false, awaitUntil = 0, retry = 1000;
  try { wake = localStorage.getItem('evbot-wake') === '1'; } catch {}
  $('jwake').checked = wake;
  const NAME = /(?:^|[^a-z])(?:hey |hi |ok |okay )?(?:jarvis|jervis|javis|jarvi)[ ,.!?:-]*(.*)$/;
  const status = (t) => { $('jstat').textContent = t; };
  const idle = () => status(wake ? 'Listening for "Jarvis"...' : '');
  function handle(said, needName) {
    said = String(said || '').trim(); if (!said) return;
    // never react to its own voice
    if (jSpeaking() || Date.now() - jSpokeAt < 800) return;
    const lower = said.toLowerCase();
    const m = NAME.exec(lower);
    const live = pendingBet && pendingBet.go.isConnected && !pendingBet.go.disabled;
    const recentBet = live && Date.now() - pendingAt < 30000;
    const yes = /^(yes|confirm|place it|do it|go ahead)/, no = /^(no|cancel|stop that|forget it)/;
    let cmd;
    if (m) cmd = m[1].trim();
    else if (!needName || Date.now() < awaitUntil || (recentBet && (yes.test(lower) || no.test(lower)))) cmd = lower;
    else return; // talk not meant for Jarvis
    if (!cmd) { awaitUntil = Date.now() + 8000; status('Yes? Listening for your question...'); jsay('Yes?'); return; }
    awaitUntil = 0; idle();
    if (live && yes.test(cmd)) { $('chatlog').append(el('div', said, 'msg me')); pendingBet.go.click(); return; }
    if (live && no.test(cmd)) { $('chatlog').append(el('div', said, 'msg me')); pendingBet.no.click(); return; }
    if (/^(stop|quiet|be quiet|shut up|hush|silence|enough|that'?s enough|never ?mind|nothing)\\b[ .!]*$/.test(cmd)) { jstop(); jHushUntil = 0; status('Stopped.'); setTimeout(idle, 2000); return; }
    ask(cmd);
  }
  // calling Jarvis while it talks (or thinks): it goes quiet at once, drops the answer it was about to read, and
  // listens - news is held back for a few seconds so it doesn't talk over you
  function bargeIn() {
    jstop(); askGen++; jSpokeAt = 0;
    jHushUntil = awaitUntil = Date.now() + 8000;
    status('Yes? Listening for your question...');
  }
  const busy = () => jSpeaking() || Date.now() - jSpokeAt < 800 || !!document.querySelector('#chatlog .msg.bot.muted');
  function listen(how) {
    if (rec) return;
    mode = how;
    rec = new SR(); rec.lang = 'en-GB'; rec.continuous = how === 'wake'; rec.interimResults = true; rec.maxAlternatives = 1;
    if (how === 'once') { mic.classList.add('on'); mic.setAttribute('aria-pressed', 'true'); mic.textContent = 'Listening...'; status(''); }
    else idle();
    // the browser takes a second or so after you stop to call the words final: if they haven't changed for 0.7 s
    // and hold a real question (not just the name), Jarvis acts on them then, and skips the same words when they
    // arrive as final
    // early: the result already acted on - the browser keeps sending its words (more guesses, then the final
    // version) and they must neither ask again nor count as calling Jarvis over its own answer
    let early = -1, earlyTimer = null, barged = -1;
    rec.onresult = (e) => {
      clearTimeout(earlyTimer);
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (i === early) { if (e.results[i].isFinal) early = -1; continue; }
        // a new call while it talks or thinks; its own voice saying its name doesn't count
        if (i !== barged && busy() && NAME.test(t.toLowerCase()) && !/jarvis|jervis|javis/.test(jSaid)) { barged = i; bargeIn(); }
        if (e.results[i].isFinal) { handle(t, mode === 'wake'); continue; }
        const m = NAME.exec(t.toLowerCase()), words = (m ? m[1] : t).trim().split(/\s+/).filter(Boolean).length;
        const meant = m || mode === 'once' || Date.now() < awaitUntil;
        if (meant && words >= 2) earlyTimer = setTimeout(() => { early = i; handle(t, mode === 'wake'); if (mode === 'once' && rec) rec.stop(); }, 700);
      }
      retry = 1000;
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { status('Allow the microphone for this page (the icon in the address bar), then click anywhere.'); blocked = true; }
      else if (e.error === 'no-speech' || e.error === 'aborted') { if (mode === 'once') status('Did not hear anything.'); }
      else { status('Could not listen: ' + e.error + ' - trying again...'); retry = Math.min(retry * 2, 30000); }
    };
    rec.onend = () => {
      rec = null; mic.classList.remove('on'); mic.setAttribute('aria-pressed', 'false'); mic.textContent = 'Talk';
      // the browser stops listening now and then (silence, network): start again while "Always listen" is on
      if (wake && !blocked) setTimeout(() => { if (wake && !rec) listen('wake'); }, mode === 'wake' ? retry : 300);
    };
    try { rec.start(); } catch { rec = null; }
  }
  let blocked = false;
  mic.addEventListener('click', () => {
    if (wake && rec) { awaitUntil = Date.now() + 8000; status('Yes? Listening for your question...'); jsay('Yes?'); return; }
    if (rec) { rec.stop(); return; }
    jstop();
    listen('once');
  });
  $('jwake').addEventListener('change', () => {
    wake = $('jwake').checked; blocked = false;
    try { localStorage.setItem('evbot-wake', wake ? '1' : '0'); } catch {}
    if (wake) { if (rec) rec.stop(); else listen('wake'); jsay('Listening. Say Jarvis when you need me.'); }
    else { if (rec) rec.stop(); status(''); }
  });
  // a click on the page lets the browser use the microphone again (after a reload or a refusal)
  document.addEventListener('click', () => { if (wake && !rec) { blocked = false; listen('wake'); } });
  if (wake) listen('wake');
})();
// Stop / Start in the header: asks in a pop-up right there (the same preview and one-time confirm as typing "stop" / "start")
$('ctl').addEventListener('click', async () => {
  const btn = $('ctl'), action = btn.classList.contains('go') ? 'start' : 'stop', label = btn.textContent;
  btn.disabled = true; btn.textContent = 'Checking...';
  try {
    const r = await (await fetch('/api/ask?q=' + action, { cache: 'no-store' })).json();
    if (!r.confirm) { alert(r.title + '\\n\\n' + (r.lines || []).join('\\n')); return; }
    if (!confirm(r.title + '\\n\\n' + (r.lines || []).join('\\n\\n'))) return;
    btn.textContent = action === 'stop' ? 'Stopping...' : 'Starting...';
    const out = await (await fetch('/api/bet', { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify({ confirm: r.confirm }) })).json();
    if (!['stopped', 'started'].includes(out.status)) alert(out.title + '\\n\\n' + (out.lines || []).join('\\n'));
  } catch { alert('Bot not reachable - is it running?'); }
  finally { btn.disabled = false; btn.textContent = label; await refresh(); }
});
chips(['How am I doing today?', 'Why no bets?', 'Any problems?', 'What is losing money?', 'Balance', 'Open bets', 'What is CLV?', 'Help']);
async function refresh() {
  let d; try { d = await (await fetch('/api/state?account=' + encodeURIComponent(account), { cache: 'no-store' })).json(); } catch { $('updated').textContent = 'bot not reachable'; return; }
  jarvisEvents(d.events || []);
  // account switch, shown only with more than one Betika account
  const names = d.accounts ?? [];
  $('accts').hidden = names.length < 2;
  if (names.length > 1 && $('accts').dataset.names !== names.join(',')) {
    $('accts').dataset.names = names.join(',');
    $('accts').replaceChildren(...names.map((n) => { const b = el('button', n); b.addEventListener('click', () => { account = n; try { localStorage.setItem('evbot-account', n); } catch {} refresh(); }); return b; }));
  }
  for (const b of $('accts').children) b.setAttribute('aria-pressed', String(b.textContent === d.account));
  const m = d.mode ?? {};
  // Stop / Start: asks first (same preview and confirm as a typed "stop" / "start"); hidden in dashboard-only mode
  $('ctl').hidden = !m.scanning;
  $('ctl').textContent = d.stopped ? '▶ Start auto-betting' : '■ Stop auto-betting';
  $('ctl').className = 'ctl ' + (d.stopped ? 'go' : 'stop');
  const pills = $('pills'); pills.replaceChildren(
    ...(d.stopped ? [el('span', '■ AUTO-BETTING STOPPED', 'pill bad')] : []),
    el('span', m.betikaLive ? 'LIVE BETTING' : 'DRY RUN', 'pill ' + (m.betikaLive ? 'ok' : 'warn')),
    el('span', m.liveBetting ? (m.liveBetsLive && m.betikaLive ? 'in-play: real' : 'in-play: dry run') : 'in-play: off', 'pill'),
    el('span', 'min EV ' + pct(m.minEv), 'pill'),
    el('span', 'tax ' + Math.round((m.tax ?? 0) * 100) + '%', 'pill'),
    (() => { const w = d.warnings ?? [], c = w.filter((x) => x.level === 'critical').length;
      return el('span', w.length ? (c ? '⛔ ' : '⚠ ') + w.length + (w.length > 1 ? ' problems' : ' problem') : '✓ all clear', 'pill ' + (c ? 'bad' : w.length ? 'warn' : 'ok')); })());
  // hedge alert: drawn once per alert (refreshes don't reset its button), gone when used or expired
  const ha = d.hedgeAlert, box = $('hedgealert');
  // after a tap the result stays in the box until the next alert
  if ((ha?.confirm ?? '') !== (box.dataset.token ?? '') && (ha || !box.querySelector('.bet-result'))) {
    box.dataset.token = ha?.confirm ?? '';
    box.hidden = !ha;
    box.replaceChildren();
    if (ha) {
      box.append(el('div', '⚡ ' + ha.title, 'tt'));
      for (const line of ha.lines || []) box.append(el('p', line));
      box.append(el('p', 'Offer ends ' + new Date(ha.expires).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ' - also on Telegram (reply YES).', 'muted'));
      box.append(betButtons(ha));
      document.title = '⚡ Hedge - EV Bot Dashboard';
    } else document.title = 'EV Bot Dashboard';
  }
  $('alerts').replaceChildren(...(d.warnings ?? []).map((w) => {
    const box = el('div', null, 'alert ' + w.level), body = el('div');
    body.append(el('span', w.level === 'critical' ? 'Critical' : 'Warning', 'lv'), el('span', w.title, 'tt'), el('div', w.detail, 'dt'));
    box.append(el('span', w.level === 'critical' ? '⛔' : '⚠', 'ic'), body); return box;
  }));
  $('updated').textContent = 'last scan ' + ago(d.lastScan?.at) + (d.nextScan ? ' · next ' + d.nextScan.kind + ' ' + time(d.nextScan.at) : '');
  const t = d.today;
  $('tiles').replaceChildren(
    tile('Bets today', t.placed + ' / ' + t.betLimit, t.dryRuns + ' dry runs · ' + t.rejected + ' rejected · ' + t.priceMoved + ' price moved', t.placed / (t.betLimit || 1)),
    tile('Staked today', kes(t.staked), 'limit ' + kes(t.stakeLimit), t.staked / (t.stakeLimit || 1)),
    tile('Expected profit today', kes(t.expectedProfit), 'stake × EV of placed bets'),
    tile('Betika balance', d.balance != null ? kes(d.balance) : '–',
      d.balance == null ? 'not read yet' : (d.balanceSource === 'read' ? 'read from Betika ' : 'after the last bet, ') + ago(d.balanceAt)),
    tile('Odds API credits', d.credits ?? '–', 'remaining'),
    clvTile(d.breakdown),
    tile('All time', d.allTime.placed + ' bets', kes(d.allTime.staked) + ' staked · ' + kes(d.allTime.expectedProfit) + ' expected'),
    resultTile('Actual profit (real bets)', d.results.real),
    resultTile('Dry-run profit (paper)', d.results.dryRun));
  table($('opps'), [
    { h: 'Game', f: (o) => o.matchup }, { h: 'Pick', f: (o) => o.selection + (o.inPlay ? '  · LIVE' : '') + (o.model ? '  · model' : '') + (o.steam ? '  · steam ↑' : '') },
    { h: 'Betika', num: 1, f: (o) => o.odds.toFixed(2) }, { h: 'Fair', num: 1, f: (o) => o.fair.toFixed(2) },
    { h: 'EV', num: 1, f: (o) => ({ t: pct(o.ev), c: 'pos' }) }, { h: 'Starts', f: (o) => o.inPlay ? 'in play' : time(o.start) }],
    d.opportunities ?? [], 'No +EV prices in the last scan.');
  $('closest').textContent = d.closest ? 'Closest last scan: ' + d.closest : '';
  bdData = d.breakdown ?? null; drawBreakdown();
  const nextCurve = d.curve ?? { real: [], dryRun: [] };
  if (JSON.stringify(nextCurve) !== JSON.stringify(curveData)) { curveData = nextCurve; if (focusIdx == null) { drawChart(); drawCurveTable(); } }
  drawHedges(d);
  drawLive(d);
  drawArbs(d);
  table($('bets'), [
    { h: 'Time', f: (b) => time(b.at) }, { h: 'Game', f: (b) => b.matchup }, { h: 'Pick', f: (b) => b.selection + (b.inPlay ? '  · LIVE' : '') },
    { h: 'Odds', num: 1, f: (b) => b.odds ? Number(b.odds).toFixed(2) : '' }, { h: 'Stake', num: 1, f: (b) => b.stake ?? '' },
    { h: 'EV', num: 1, f: (b) => pct(b.ev) },
    { h: 'CLV', num: 1, f: (b) => b.clv == null ? '' : ({ t: pct(b.clv), c: b.clv > 0 ? 'pos' : b.clv < 0 ? 'neg' : '' }) }, { h: 'Status', f: (b) => ({ t: (b.live || b.status === 'dry_run' ? '' : 'dry: ') + String(b.status).replace(/_/g, ' '), c: statusClass(b.status) }) },
    { h: 'Result', f: (b) => b.result ? ({ t: b.result + (b.finalScore ? ' (' + b.finalScore + ')' : ''), c: b.result === 'won' ? 'pos' : b.result === 'lost' ? 'neg' : 'muted' }) : '' },
    { h: 'Betika says', f: (b) => b.betika ? ({ t: b.betika + (b.mismatch ? '  ⚠ check' : ''), c: b.mismatch ? 'neg' : b.betika === 'won' ? 'pos' : 'muted' }) : '' },
    { h: 'Profit', num: 1, f: (b) => b.profit == null ? '' : ({ t: (b.profit > 0 ? '+' : '') + Math.round(b.profit), c: b.profit > 0 ? 'pos' : b.profit < 0 ? 'neg' : '' }) },
    { h: 'Ticket', f: (b) => b.ticket ?? '' }, { h: 'Note', f: (b) => ({ t: b.message ?? '', c: 'muted' }) }],
    d.bets ?? [], 'No bets yet.');
}
// ---------------------------------------------------------------- hedges
const sgn = (x) => (x >= 0 ? '+' : '−') + kes(Math.abs(x));
function drawLive(d) {
  const games = d.liveBets ?? [], box = $('lives');
  $('livenote').textContent = games.length
    ? 'Games in play you have money on. Score, minute and stats from the Betika live feed, updated every 15 seconds.'
    : 'No running bets on games in play right now. When a game you have bet on starts, it shows here with the minute, score and stats.';
  const kes = (n) => 'KES ' + Math.round(n).toLocaleString('en-US');
  box.replaceChildren(...games.map((g) => {
    const c = el('div', null, 'live');
    const meta = el('div', null, 'meta');
    meta.append(el('span', 'LIVE' + (g.clock ? ' ' + g.clock : ''), 'now'));
    if (g.period) meta.append(el('span', g.period));
    if (g.competition) meta.append(el('span', g.competition));
    c.append(meta);
    const sc = /^(\\d+):(\\d+)$/.exec(g.score || '');
    const sb = el('div', null, 'sb');
    const gk = 'sc|' + g.home + '|' + g.away + '|';
    sb.append(el('span', g.home, 'n'), flash(el('span', sc ? sc[1] : '-', 'p'), gk + 'h', sc ? sc[1] : null), el('span', g.away, 'n'), flash(el('span', sc ? sc[2] : '-', 'p'), gk + 'a', sc ? sc[2] : null));
    c.append(sb);
    const per = [];
    if (g.htScore) per.push('HT ' + g.htScore.replace(':', '-'));
    if (g.sport !== 'soccer' && (g.periods || []).length) {
      const name = g.sport === 'basketball' ? 'Q' : g.sport === 'tennis' ? 'Set ' : 'P';
      for (const p of g.periods) per.push(name + p.n + ' ' + p.score.replace(':', '-'));
    }
    if (per.length) c.append(el('div', per.join('  ·  '), 'per'));
    if (g.stats) {
      const t = el('table', null, 'st');
      const hr = el('tr'); hr.append(el('td', ''), el('td', g.home, 'tn'), el('td', g.away, 'tn')); t.append(hr);
      for (const [k, v] of [['Corners', g.stats.corners], ['Yellow cards', g.stats.yellow], ['Red cards', g.stats.red]]) {
        const r = el('tr'); r.append(el('td', k), el('td', String(v[0])), el('td', String(v[1]))); t.append(r);
      }
      c.append(t);
    }
    for (const b of g.bets) {
      const r = el('div', null, 'lb');
      const h = el('div', null, 'h');
      h.append(el('span', b.selection, 'sel'));
      const tag = { bot: 'BOT', yours: 'YOURS', hedge: 'HEDGE', 'auto-hedge': 'AUTO-HEDGE' }[b.kind];
      h.append(el('span', tag, 'tag' + (b.kind.includes('hedge') ? ' w' : '')));
      if (b.hedged) h.append(el('span', 'HEDGED', 'tag w'));
      if (b.unconfirmed) h.append(el('span', 'UNCONFIRMED', 'tag w'));
      r.append(h);
      r.append(el('div', kes(b.stake) + ' @ ' + b.odds + '  ·  to win ' + kes(b.toWin), 'x'));
      if (b.standing) r.append(el('div', ({ good: '✓ ', bad: '✗ ', even: '• ' })[b.standing.tone] + b.standing.text, b.standing.tone));
      if (b.pace) r.append(el('div', b.pace, 'x'));
      c.append(r);
    }
    return c;
  }));
}

function drawArbs(d) {
  const a = d.arbs;
  $('arbcard').hidden = !a;
  if (!a) return;
  const list = a.list ?? [];
  const when = a.at ? ' Last checked ' + new Date(a.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '.' : ' Waiting for the first scan.';
  $('arbnote').textContent = (list.length
    ? 'Games where backing every outcome, each at the bookmaker paying most, wins whichever way it ends (after tax). The bot never places these: check every price is still there, then place all legs quickly.'
    : 'No arbitrage between your bookmakers right now. Prices are compared on every scan.') + when;
  const fmt = (t) => new Date(t).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  $('arbs').replaceChildren(...list.map((x) => {
    const c = el('div', null, 'live');
    const meta = el('div', null, 'meta');
    meta.append(el('span', '+' + (x.margin * 100).toFixed(1) + '%', 'now arbm'));
    meta.append(el('span', (x.market === 'h2h' && x.legs.length === 3 ? '1X2' : x.marketName) + (x.description ? ' - ' + x.description : '')));
    if (x.start) meta.append(el('span', fmt(x.start)));
    c.append(meta);
    c.append(el('div', x.home + ' vs ' + x.away, 'sel arbg'));
    for (const l of x.legs) {
      const r = el('div', null, 'lb');
      const h = el('div', null, 'h');
      h.append(el('span', l.name + (l.point != null ? ' ' + l.point : ''), 'sel'), el('span', l.title, 'tag'));
      const px = el('div', null, 'x');
      px.append('KES ' + l.stake + ' @ ', flash(el('span', String(l.price)), 'arb|' + x.home + '|' + x.away + '|' + x.market + '|' + l.name + '|' + l.point + '|' + l.title, l.price, true), '  ·  returns KES ' + l.returns);
      r.append(h, px);
      c.append(r);
    }
    c.append(el('div', 'Total KES ' + x.total + '  ·  about +KES ' + x.profit + ' whichever wins', 'good arbp'));
    return c;
  }));
}

function drawHedges(d) {
  const a = d.autoHedge;
  $('hedgenote').textContent = a
    ? 'Auto-hedge is on: the bot hedges its own live bets that the live prices give ' + Math.round((1 - a.minLoseChance) * 100) + '% or less to win, when that saves at least ' + Math.round(a.minSave * 100) + '% of the stake. Your typed bets are only hedged when you say so.'
    : 'Auto-hedge is off (AUTO_HEDGE=false). Hedges you place yourself show here.';
  const sr = d.sportradar;
  if (sr) $('hedgenote').textContent += ' NBA hedges are checked against Sportradar first (' + sr.used + ' of ' + sr.limit + ' calls used this month).';
  const rows = d.hedges ?? [], box = $('hedges');
  const key = JSON.stringify(rows);
  if (box.dataset.key === key) return; // unchanged: leave it be
  box.dataset.key = key;
  box.replaceChildren(...(rows.length ? [] : [el('div', 'No hedges yet.', 'muted')]));
  for (const h of rows) {
    const r = el('div', null, 'hrow'), top = el('div', null, 'top');
    const left = el('div'); left.append(el('span', h.matchup, 'game'), document.createTextNode('  '), el('span', h.auto ? (h.lock ? 'AUTO - PROFIT LOCKED' : 'AUTO - LOSS CUT') : 'YOU', 'tag' + (h.auto ? ' auto' : '')));
    top.append(left, el('span', time(h.at) + (h.status === 'unknown' ? ' · not confirmed by Betika - check My Bets' : ''), 'muted'));
    const g = el('div', null, 'hgrid');
    const cell = (k, v, s, c) => { const x = el('div'); x.append(el('div', k, 'k'), el('div', v, 'v' + (c ? ' ' + c : ''))); if (s) x.append(el('div', s, 's')); return x; };
    g.append(cell(h.original.length > 1 ? 'Original bets' : 'Original bet', h.original.map((o) => kes(o.stake) + ' @ ' + Number(o.odds).toFixed(2)).join(' + '), h.original.map((o) => o.selection).join('; ')));
    g.append(cell('Hedge', kes(h.hedge.stake) + ' @ ' + Number(h.hedge.odds).toFixed(2), h.hedge.selection));
    g.append(cell(h.locked >= 0 ? 'Profit after hedging' : 'Loss after hedging', sgn(h.locked) + (h.locked >= 0 ? ' locked' : ' at worst'),
      h.outcomes.map((o) => sgn(o.profit) + ' if ' + o.name).join(' · '), h.locked >= 0 ? 'pos' : 'neg'));
    if (h.unhedged) g.append(cell('Without the hedge', sgn(h.unhedged.win) + ' or ' + sgn(h.unhedged.lose), 'if it won / lost'));
    if (h.actual != null) g.append(cell('Settled', sgn(h.actual), 'Betika result', h.actual >= 0 ? 'pos' : 'neg'));
    r.append(top, g); box.append(r);
  }
}
// ---------------------------------------------------------------- CLV + breakdown
function clvTile(bd) {
  const r = bd?.real?.clv, dr = bd?.dryRun?.clv;
  const c = r?.n ? r : dr?.n ? dr : null, which = r?.n ? 'real bets' : 'dry runs';
  if (!c) return tile('Beat the close (CLV)', '–', 'appears once games you bet on start');
  const t = tile('Beat the close (CLV)', pct(c.avg), Math.round(c.beat * 100) + '% of ' + c.n + ' ' + which + " beat Pinnacle's close");
  t.querySelector('.v').classList.add(c.avg > 0 ? 'pos' : 'neg');
  return t;
}
let bdData = null, bdKey = 'real';
const signedKes = (n) => ({ t: (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(Math.round(n)).toLocaleString(), c: n > 0 ? 'pos' : n < 0 ? 'neg' : '' });
const signedPct = (x) => x == null ? '' : ({ t: pct(x), c: x > 0 ? 'pos' : x < 0 ? 'neg' : '' });
function drawBreakdown() {
  const b = bdData?.[bdKey] ?? { bySport: [], byMarket: [] };
  const cols = (h) => [
    { h, f: (r) => r.name }, { h: 'Bets', num: 1, f: (r) => r.bets },
    { h: 'W–L', num: 1, f: (r) => r.settled ? r.won + '–' + r.lost : ({ t: 'open', c: 'muted' }) },
    { h: 'Profit (KES)', num: 1, f: (r) => r.settled ? signedKes(r.profit) : '' },
    { h: 'ROI', num: 1, f: (r) => signedPct(r.roi) }, { h: 'Avg EV', num: 1, f: (r) => pct(r.avgEv) },
    { h: 'CLV', num: 1, f: (r) => r.clv == null ? '' : ({ t: pct(r.clv) + ' (' + r.clvN + ')', c: r.clv > 0 ? 'pos' : 'neg' }) }];
  const none = bdKey === 'real' ? 'No real bets yet.' : 'No dry runs yet.';
  table($('bystrategy'), cols('Strategy'), b.byStrategy ?? [], none);
  table($('bysport'), cols('Sport'), b.bySport, none);
  table($('bymarket'), cols('Market'), b.byMarket, none);
}
for (const [id, key] of [['bd-real', 'real'], ['bd-dry', 'dryRun']]) {
  $(id).addEventListener('click', () => {
    bdKey = key;
    $('bd-real').setAttribute('aria-pressed', String(key === 'real')); $('bd-dry').setAttribute('aria-pressed', String(key === 'dryRun'));
    drawBreakdown();
  });
}

// ---------------------------------------------------------------- profit chart
let curveData = { real: [], dryRun: [] }, curveKey = 'real', focusIdx = null;
const NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
const kesShort = (n) => (n < 0 ? '−' : n > 0 ? '+' : '') + 'KES ' + Math.abs(Math.round(n)).toLocaleString();
function niceTicks(lo, hi, count) {
  const span = hi - lo || 1, step0 = span / count, mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((x) => x >= step0);
  const ticks = []; for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) ticks.push(Math.round(v * 100) / 100);
  return ticks;
}
function drawChart() {
  const box = $('chart'), tip = $('tip');
  [...box.children].forEach((c) => { if (c !== tip) c.remove(); });
  tip.style.display = 'none';
  const pts = curveData[curveKey] ?? [];
  if (pts.length < 2) {
    const e = el('div', pts.length ? 'One settled bet so far - the line appears from the second.' : 'No settled bets yet. Results appear here as games finish.', 'chart-empty');
    box.prepend(e); return;
  }
  const W = box.clientWidth, H = box.clientHeight, m = { l: 64, r: 112, t: 12, b: 28 };
  const iw = Math.max(40, W - m.l - m.r), ih = H - m.t - m.b;
  const vals = pts.flatMap((p) => [p.actual, p.expected]).concat(0);
  let lo = Math.min(...vals), hi = Math.max(...vals); const pad = (hi - lo || 40) * 0.1; lo -= pad; hi += pad;
  const ticks = niceTicks(lo, hi, 4); lo = Math.min(lo, ticks[0]); hi = Math.max(hi, ticks.at(-1));
  const x = (n) => m.l + (pts.length === 1 ? iw / 2 : ((n - 1) / (pts.length - 1)) * iw);
  const y = (v) => m.t + ih - ((v - lo) / (hi - lo)) * ih;
  const svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', tabindex: '0',
    'aria-label': 'Cumulative profit over ' + pts.length + ' settled ' + (curveKey === 'real' ? 'real bets' : 'dry runs') + ': actual ' + kesShort(pts.at(-1).actual) + ', expected ' + kesShort(pts.at(-1).expected) + '. Use left and right arrow keys to step through bets.' });
  // gridlines + y labels (recessive), zero baseline a step stronger
  for (const t of ticks) {
    svg.append(svgEl('line', { x1: m.l, x2: m.l + iw, y1: y(t), y2: y(t), stroke: t === 0 ? 'var(--mut)' : 'var(--grid)', 'stroke-width': 1, 'stroke-opacity': t === 0 ? 0.5 : 1 }));
    const lab = svgEl('text', { x: m.l - 8, y: y(t) + 4, 'text-anchor': 'end', fill: 'var(--mut)', 'font-size': 11 }); lab.textContent = kesShort(t); svg.append(lab);
  }
  // x labels: first, middle, last bet number
  for (const n of [...new Set([1, Math.round((pts.length + 1) / 2), pts.length])]) {
    const lab = svgEl('text', { x: x(n), y: H - 8, 'text-anchor': 'middle', fill: 'var(--mut)', 'font-size': 11 });
    lab.textContent = n === 1 ? 'bet 1' : 'bet ' + n; svg.append(lab);
  }
  // lines: 2px, round joins/caps; expected first so actual sits on top
  for (const [key, color] of [['expected', 'var(--s2)'], ['actual', 'var(--s1)']]) {
    const d = pts.map((p, i) => (i ? 'L' : 'M') + x(p.n).toFixed(1) + ' ' + y(p[key]).toFixed(1)).join(' ');
    svg.append(svgEl('path', { d, fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  }
  // end dots (r=4, surface ring) + direct labels at line ends, nudged apart if they would collide
  const last = pts.at(-1);
  const ends = [['actual', 'var(--s1)', 'Actual'], ['expected', 'var(--s2)', 'Expected']].map(([k, c, name]) => ({ k, c, name, y: y(last[k]) }));
  if (Math.abs(ends[0].y - ends[1].y) < 28) { const mid = (ends[0].y + ends[1].y) / 2, up = ends[0].y <= ends[1].y ? 0 : 1; ends[up].ly = mid - 14; ends[1 - up].ly = mid + 14; }
  for (const e of ends) {
    svg.append(svgEl('circle', { cx: x(last.n), cy: e.y, r: 4, fill: e.c, stroke: 'var(--card)', 'stroke-width': 2 }));
    const ly = e.ly ?? e.y;
    const t1 = svgEl('text', { x: x(last.n) + 10, y: ly - 1, fill: 'var(--ink)', 'font-size': 12, 'font-weight': 600 }); t1.textContent = kesShort(last[e.k]);
    const t2 = svgEl('text', { x: x(last.n) + 10, y: ly + 13, fill: 'var(--mut)', 'font-size': 11 }); t2.textContent = e.name;
    svg.append(t1, t2);
  }
  // crosshair + hover dots, snapping to the nearest bet
  const cross = svgEl('line', { y1: m.t, y2: m.t + ih, stroke: 'var(--mut)', 'stroke-width': 1, 'stroke-opacity': 0.6, visibility: 'hidden' });
  const hd = ['var(--s1)', 'var(--s2)'].map((c) => svgEl('circle', { r: 4, fill: c, stroke: 'var(--card)', 'stroke-width': 2, visibility: 'hidden' }));
  svg.append(cross, ...hd);
  const show = (i) => {
    focusIdx = i; const p = pts[i], px = x(p.n);
    cross.setAttribute('x1', px); cross.setAttribute('x2', px); cross.setAttribute('visibility', 'visible');
    hd[0].setAttribute('cx', px); hd[0].setAttribute('cy', y(p.actual)); hd[1].setAttribute('cx', px); hd[1].setAttribute('cy', y(p.expected));
    hd.forEach((h) => h.setAttribute('visibility', 'visible'));
    tip.replaceChildren();
    tip.append(el('div', 'Bet ' + p.n + ' · ' + time(p.at), 't'), el('div', p.pick, ''), el('div', p.game, 't'));
    const res = el('div', null, 'r'); res.append(el('span', p.result[0].toUpperCase() + p.result.slice(1)), el('span', kesShort(p.profit), p.profit > 0 ? 'pos' : p.profit < 0 ? 'neg' : '')); tip.append(res);
    for (const [name, v, c] of [['Actual total', p.actual, 'var(--s1)'], ['Expected total', p.expected, 'var(--s2)']]) {
      const r = el('div', null, 'r'); const l = el('span'); const sw = el('i', null, 'sw'); sw.style.background = c; l.append(sw, document.createTextNode(name)); r.append(l, el('span', kesShort(v))); tip.append(r);
    }
    tip.style.display = 'block';
    const tw = tip.offsetWidth, left = px + 14 + tw > W ? px - 14 - tw : px + 14;
    tip.style.left = Math.max(0, left) + 'px'; tip.style.top = m.t + 'px';
  };
  const hide = () => { focusIdx = null; tip.style.display = 'none'; cross.setAttribute('visibility', 'hidden'); hd.forEach((h) => h.setAttribute('visibility', 'hidden')); };
  const nearest = (clientX) => { const r = svg.getBoundingClientRect(); const fx = (clientX - r.left) * (W / r.width); return Math.max(0, Math.min(pts.length - 1, Math.round(((fx - m.l) / iw) * (pts.length - 1)))); };
  svg.addEventListener('pointermove', (e) => show(nearest(e.clientX)));
  svg.addEventListener('pointerleave', hide);
  svg.addEventListener('blur', hide);
  svg.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault(); show(Math.max(0, Math.min(pts.length - 1, (focusIdx ?? pts.length) + (e.key === 'ArrowLeft' ? -1 : 1))));
  });
  box.prepend(svg);
}
function drawCurveTable() {
  const pts = curveData[curveKey] ?? [];
  table($('cvtable'), [
    { h: 'Bet', num: 1, f: (p) => p.n }, { h: 'Game day', f: (p) => time(p.at) }, { h: 'Pick', f: (p) => p.pick },
    { h: 'Result', f: (p) => p.result }, { h: 'Profit', num: 1, f: (p) => kesShort(p.profit) },
    { h: 'Actual total', num: 1, f: (p) => kesShort(p.actual) }, { h: 'Expected total', num: 1, f: (p) => kesShort(p.expected) }],
    pts, 'No settled bets yet.');
}
for (const [id, key] of [['cv-real', 'real'], ['cv-dry', 'dryRun']]) {
  $(id).addEventListener('click', () => {
    curveKey = key;
    $('cv-real').setAttribute('aria-pressed', String(key === 'real')); $('cv-dry').setAttribute('aria-pressed', String(key === 'dryRun'));
    drawChart(); drawCurveTable();
  });
}
new ResizeObserver(() => drawChart()).observe($('chart'));
refresh(); setInterval(refresh, 10000);
</script></body></html>`;
