// Dashboard assistant: answers plain-English questions about the bot from its own data (bet logs,
// settings, live state). Rule-based - no AI, nothing leaves this PC, free. Read-only: it explains
// and looks things up, it never places bets (bet commands are src/manualBet.js) or changes settings, and it never shows passwords,
// keys or phone numbers (only the settings listed in SAFE_SETTINGS are ever read).
import { clv, clvSummary, sportLabel, marketLabel, strategyOf, warnings, taxCheck } from './insights.js';
import { finalOutcome, firstDryRuns } from './settle.js';
import { accountData } from './dashboard.js';
import { aboutGames } from './sportsDesk.js';
import { TERMS } from './terms.js';

const pct = (x, d = 1) => (x == null || !Number.isFinite(x) ? '-' : `${x > 0 ? '+' : ''}${(x * 100).toFixed(d)}%`);
const kes = (x) => (x == null || !Number.isFinite(Number(x)) ? '-' : `KES ${Math.round(Number(x) * 100) / 100}`);
const signedKes = (x) => `${x > 0 ? '+' : x < 0 ? '-' : ''}KES ${Math.abs(Math.round(x * 100) / 100)}`;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const ago = (t, now) => {
  const m = Math.round((now - new Date(t)) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

const realBets = (bets) => bets.filter((b) => b.live && b.status === 'placed');
const profitOf = (b) => b.betikaProfit ?? b.profit ?? 0;
const isSettled = (b) => ['won', 'lost', 'push'].includes(finalOutcome(b));

/** Which time window a question means: today, yesterday, this week, this month, or all time. */
export function periodOf(q, now = new Date()) {
  const day = new Date(now); day.setHours(0, 0, 0, 0);
  if (/yesterday/.test(q)) return { label: 'yesterday', from: new Date(day - 86_400_000), to: day };
  if (/today|tonight|this morning/.test(q)) return { label: 'today', from: day, to: null };
  if (/week|7 days/.test(q)) return { label: 'the last 7 days', from: new Date(now - 7 * 86_400_000), to: null };
  if (/month|30 days/.test(q)) return { label: 'the last 30 days', from: new Date(now - 30 * 86_400_000), to: null };
  return { label: 'all time', from: null, to: null };
}
const inPeriod = (p) => (b) => {
  const t = new Date(b.at);
  return (!p.from || t >= p.from) && (!p.to || t < p.to);
};

function totals(list) {
  const settled = list.filter(isSettled);
  const staked = settled.reduce((t, b) => t + (b.stake ?? 0), 0);
  const profit = settled.reduce((t, b) => t + profitOf(b), 0);
  return {
    n: list.length, settled: settled.length, staked, profit, roi: staked ? profit / staked : null,
    won: settled.filter((b) => finalOutcome(b) === 'won').length, lost: settled.filter((b) => finalOutcome(b) === 'lost').length,
    push: settled.filter((b) => finalOutcome(b) === 'push').length,
    expected: settled.reduce((t, b) => t + (b.stake ?? 0) * (b.ev ?? 0), 0), open: list.filter((b) => !finalOutcome(b)).length,
    clv: clvSummary(list),
  };
}

function summaryLines(t) {
  if (!t.n) return ['No real bets in this period.'];
  const out = [`${plural(t.n, 'real bet')}: ${t.settled} settled (${t.won} won, ${t.lost} lost${t.push ? `, ${t.push} void` : ''}), ${t.open} still open.`];
  if (t.settled) {
    out.push(`Profit ${signedKes(t.profit)} on ${kes(t.staked)} staked (ROI ${pct(t.roi)}).`);
    out.push(`Expected from the edge: ${signedKes(t.expected)}. ${luck(t)}`);
  }
  if (t.clv.n) out.push(`CLV ${pct(t.clv.avg)} average, ${Math.round(t.clv.beat * 100)}% beat the closing price (${t.clv.n} bets with a close).`);
  return out;
}

function luck(t) {
  if (t.settled < 30) return `Only ${t.settled} settled - too few to judge; results swing a lot until a few hundred.`;
  const diff = t.profit - t.expected;
  if (Math.abs(diff) < t.staked * 0.03) return 'Results are close to what the edge predicts.';
  return diff > 0 ? 'Running above expectation (good luck so far).' : 'Running below expectation - CLV tells you whether the bets are still good.';
}

/** Group settled real bets by a label and rank them by profit. */
function ranked(list, labelOf) {
  const by = new Map();
  for (const b of list.filter(isSettled)) {
    const k = labelOf(b);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(b);
  }
  return [...by].map(([k, l]) => ({ k, ...totals(l) })).sort((a, b) => a.profit - b.profit);
}
const rankLine = (r) => `${r.k}: ${signedKes(r.profit)} from ${plural(r.settled, 'bet')} (ROI ${pct(r.roi)}${r.clv.n ? `, CLV ${pct(r.clv.avg)}` : ''})`;

// Only these settings are ever read, so passwords, keys and phone numbers can't be shown.
const SAFE_SETTINGS = ['betikaLive', 'liveBetting', 'liveBetsLive', 'soccer', 'sports', 'minEv', 'altTotals', 'altTotalsMinEv', 'teamTotals',
  'teamTotalsMinEv', 'liveMinEv', 'liveMaxEv', 'soccerModelMinEv', 'betikaFixedStake', 'betikaMinStake', 'betikaMaxStake', 'kellyFraction',
  'betikaMaxBetsPerDay', 'betikaDailyStakeLimit', 'winningsTax', 'strategyGuard', 'guardMinClv', 'guardMinBets', 'guardWindow', 'steam', 'openers',
  'fastScanMinutes', 'fastScanSports', 'pollSeconds', 'livePollSeconds', 'maxHoursToStart', 'minDecimalOdds', 'maxDecimalOdds', 'periodMarkets'];
const safe = (s = {}) => Object.fromEntries(SAFE_SETTINGS.filter((k) => k in s).map((k) => [k, s[k]]));

function glossary(s) {
  return [
    [/\bclv\b|closing line|closing price/, 'CLV (closing line value)', [
      'How much better your odds were than the sharp (Pinnacle) fair price just before the game started.',
      'Positive CLV over many bets is the best early sign the bot has a real edge - it shows up long before profit does.',
      `The strategy guard pauses a strategy whose average CLV falls below ${pct(s.guardMinClv)} over its last ${s.guardWindow ?? '-'} picks.`]],
    [/min.?ev|minimum/, 'Minimum EV', [
      `Normal pre-match picks need ${pct(s.minEv)}; alternative totals ${pct(Math.max(s.altTotalsMinEv ?? 0, s.minEv ?? 0))}; team totals ${pct(Math.max(s.teamTotalsMinEv ?? 0, s.minEv ?? 0))};`
        + ` soccer goals-model ${pct(Math.max(s.soccerModelMinEv ?? 0, s.minEv ?? 0))}; in-play ${pct(Math.max(s.liveMinEv ?? 0, s.minEv ?? 0))}.`,
      'Model-priced picks need more because the model is less certain than a direct sharp price.']],
    [/\bev\b|expected value|edge/, 'EV (expected value)', [
      'The average profit per shilling staked if the bet were made many times: Betika odds (after tax) x fair win chance - 1.',
      `The bot bets only when EV is at least ${pct(s.minEv)} (MIN_EV). +4% EV on KES 40 means about KES 1.60 expected profit, not a sure win.`]],
    [/fair|devig|pinnacle|sharp/, 'Fair odds', [
      "Pinnacle's prices with their margin removed (devig). Pinnacle is the sharpest bookmaker, so its price is the best estimate of the true chance.",
      'The bot compares Betika/OdiBets odds against that fair price.']],
    [/alt(ernative)? totals?/, 'Alternative totals', ['Over/under lines Pinnacle does not price directly; the bot prices them from the main line with a model.',
      `They are ${s.altTotals ? 'on' : 'off'} (min EV ${pct(Math.max(s.altTotalsMinEv ?? 0, s.minEv ?? 0))}).`]],
    [/team totals?/, 'Team totals', ["One team's points over/under, priced from the game total and spread.", `They are ${s.teamTotals ? 'on' : 'off'}.`]],
    [/steam/, 'Steam', ['A sharp price that moved fast (sharp money). The bot bets the Betika price before Betika catches up.', `Steam following is ${s.steam ? 'on' : 'off'}.`]],
    [/opener/, 'Openers', ['New Betika listings and price changes, checked quickly - new lines are often the softest.', `Openers watch is ${s.openers ? 'on' : 'off'}.`]],
    [/dry.?run/, 'Dry run', ['The bot finds and checks the bet but never sends it. Dry runs are tracked like real bets, so you see how a strategy would do without risking money.']],
    [/guard|paused strateg/, 'Strategy guard', ['Each strategy is judged on its own recent picks. One with no edge (low CLV pre-match, or winning far less than fair odds predict in play) switches to dry runs only.',
      'It resumes by itself when its picks improve.']],
    [/kelly|fixed stake|stake size|how much.*(stake|bet)/, 'Stake', [s.betikaFixedStake ? `Fixed stake: KES ${s.betikaFixedStake} per bet (BETIKA_FIXED_STAKE).`
      : `Kelly staking: ${s.kellyFraction ?? '-'} of the Kelly amount, between KES ${s.betikaMinStake ?? '-'} and ${s.betikaMaxStake ?? '-'}.`,
    `Daily limits: ${s.betikaMaxBetsPerDay ?? '-'} bets and KES ${s.betikaDailyStakeLimit ?? '-'}.`]],
    [/\btax\b/, 'Winnings tax', [`The bot assumes Betika withholds ${Math.round((s.winningsTax?.betika ?? 0) * 100)}% of winnings and includes it in every EV.`,
      'The tax check compares that with what Betika actually withheld on your settled bets - ask "tax check".']],
    [/in.?play|live bet/, 'In-play betting', [`Live betting is ${s.liveBetting ? (s.liveBetsLive && s.betikaLive ? 'on with real money' : 'on as dry runs') : 'off'}.`,
      'Safety checks: the score must match, the price is re-checked just before betting, and very high EV is treated as a stale price and skipped.']],
    [/fast scan/, 'Fast scans', [s.fastScanMinutes > 0 ? `Extra scans within ${s.fastScanMinutes} min of ${(s.fastScanSports ?? []).join('/')} games, when prices move most.` : 'Fast scans are off (FAST_SCAN_MINUTES=0).']],
  ];
}

// ---- "What if" questions: re-check past bets under a different rule ----------------------------

const STOP_WORDS = new Set(['bet', 'bets', 'betting', 'the', 'on', 'a', 'any', 'all', 'market', 'markets', 'game', 'games', 'my', 'i', 'had', 'placing', 'picks', 'this', 'last', 'week', 'today', 'yesterday', 'month', 'days', 'was', 'were', 'instead', '7', '30', 'in', 'for', 'of']);
const SYNONYMS = { live: 'in-play', inplay: 'in-play', football: 'soccer', overs: 'totals', unders: 'totals', over: 'totals', under: 'totals',
  ml: 'winner', moneyline: 'winner', handicap: 'spreads', spread: 'spreads', props: 'goals', prematch: 'pre-match', ncaa: 'ncaab' };

const words = (phrase) => phrase.toLowerCase().replace(/in[ -]play/g, 'inplay').replace(/pre[ -]match/g, 'prematch').split(/[^a-z0-9&-]+/)
  .filter((w) => w && !STOP_WORDS.has(w)).map((w) => SYNONYMS[w] ?? w);

/** True when every word of the phrase ("soccer totals", "live", "steam") describes the bet. */
export function betMatches(b, phrase) {
  const ws = words(phrase);
  if (!ws.length) return false;
  const text = [sportLabel(b), marketLabel(b), strategyOf(b), b.inPlay ? 'in-play' : 'pre-match', String(b.grade?.sport ?? '').replace(/_/g, ' '),
    b.grade?.market === 'spreads' ? 'spreads handicap' : ''].join(' ').toLowerCase();
  return ws.every((w) => text.includes(w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w));
}

const NUM = String.raw`(\d+(?:[.,]\d+)?)`;
const PERIOD_WORDS = /\s*\b(this|last|past)\s+(week|month|\d+\s+days)\b|\s*\b(today|yesterday|all time)\b/g;
const tidy = (x) => x.replace(PERIOD_WORDS, '').trim();
const toRate = (x) => { const v = Number(String(x).replace(',', '.')); return v >= 0.5 ? v / 100 : v; };
const TAIL = String.raw`([a-z0-9 &'+-]+?)(?:\s+bets?)?(?=\?|$|,|\.|\s+and\s|\s+but\s|\s+with\s)`;

/** The changes a "what if" question asks for, or [] when none was recognised. */
export function parseWhatIf(q) {
  const rules = [];
  let m;
  if ((m = q.match(new RegExp(String.raw`min(?:imum)?[ .-]?ev\D{0,15}?${NUM}`)))) rules.push({ kind: 'minEv', v: toRate(m[1]) });
  if ((m = q.match(new RegExp(String.raw`max(?:imum)?[ .-]?ev\D{0,15}?${NUM}`)))) rules.push({ kind: 'maxEv', v: toRate(m[1]) });
  if ((m = q.match(new RegExp(String.raw`stake\D{0,15}?${NUM}`)))) rules.push({ kind: 'stake', v: Number(m[1].replace(',', '.')) });
  if ((m = q.match(new RegExp(String.raw`max(?:imum)? odds\D{0,15}?${NUM}`)))) rules.push({ kind: 'maxOdds', v: Number(m[1].replace(',', '.')) });
  if ((m = q.match(new RegExp(String.raw`min(?:imum)? odds\D{0,15}?${NUM}`)))) rules.push({ kind: 'minOdds', v: Number(m[1].replace(',', '.')) });
  const ex = new RegExp(String.raw`(?:stop(?:ped)?|without|skip(?:ped)?|drop(?:ped)?|exclud\w*|remov\w*|no more|didn't bet|did not bet|turn(?:ed)? off|cut)\s+(?:betting\s+|placing\s+)?(?:on\s+)?(?:the\s+)?${TAIL}`, 'g');
  for (const x of q.matchAll(ex)) if (words(x[1]).length) rules.push({ kind: 'without', v: tidy(x[1]) });
  const only = new RegExp(String.raw`\bonly\s+(?:bet(?:ted)?\s+)?(?:on\s+)?(?:the\s+)?${TAIL}`, 'g');
  for (const x of q.matchAll(only)) if (words(x[1]).length) rules.push({ kind: 'only', v: tidy(x[1]) });
  return rules;
}

const ruleText = (r) => ({ minEv: `min EV ${pct(r.v)}`, maxEv: `max EV ${pct(r.v)}`, stake: `stake KES ${r.v}`, maxOdds: `max odds ${r.v}`,
  minOdds: `min odds ${r.v}`, without: `without ${r.v}`, only: `only ${r.v}` })[r.kind];

/** Apply the rules to a list of bets: the ones kept (with stakes rescaled) and the ones dropped. */
export function applyWhatIf(list, rules) {
  const keep = [], dropped = [];
  for (const b of list) {
    const odds = Number(b.odds ?? b.expectedOdds);
    const out = rules.some((r) => (r.kind === 'minEv' && (b.ev ?? 0) < r.v - 1e-9) || (r.kind === 'maxEv' && (b.ev ?? 0) > r.v + 1e-9)
      || (r.kind === 'maxOdds' && odds > r.v) || (r.kind === 'minOdds' && odds < r.v)
      || (r.kind === 'without' && betMatches(b, r.v)) || (r.kind === 'only' && !betMatches(b, r.v)));
    if (out) { dropped.push(b); continue; }
    const stake = rules.find((r) => r.kind === 'stake')?.v;
    if (stake && b.stake) {
      const k = stake / b.stake;
      keep.push({ ...b, stake, profit: profitOf(b) * k, betikaProfit: profitOf(b) * k });
    } else keep.push(b);
  }
  return { keep, dropped };
}

function whatIf(q, bets, s, now) {
  const rules = parseWhatIf(q);
  if (!rules.length) {
    return { title: 'What if', lines: ["I didn't see a change to test. I can re-check your past bets with a different min EV, stake, odds range, or without (or only) a sport, market or strategy."],
      suggest: ['What if min EV was 3%?', 'What if I stopped soccer totals?', 'What if stake was 100?', 'What if max odds 2.5?', 'What if I only bet basketball?'] };
  }
  const p = periodOf(q, now);
  const all = realBets(bets);
  for (const r of rules.filter((x) => x.kind === 'without' || x.kind === 'only')) {
    if (!all.some((b) => betMatches(b, r.v)) && !firstDryRuns(bets).some((b) => betMatches(b, r.v))) {
      return { title: 'What if', lines: [`I found no bets matching "${r.v}". Try a sport (basketball, soccer), a market (totals, spreads, winner, 1X2, BTTS, 1st half), or a strategy (in-play, steam, opener, alt totals, team totals, goals model).`],
        suggest: ['Which sport is best?', 'Strategies'] };
    }
  }
  const list = all.filter(inPeriod(p));
  const before = totals(list);
  const { keep, dropped } = applyWhatIf(list, rules);
  const after = totals(keep);
  const line = (name, t) => (t.settled ? `${name}: ${plural(t.settled, 'settled bet')}, ${signedKes(t.profit)} on ${kes(t.staked)} (ROI ${pct(t.roi)})${t.clv.n ? `, CLV ${pct(t.clv.avg)}` : ''}.`
    : `${name}: no settled bets.`);
  const lines = [`Testing ${rules.map(ruleText).join(', ')} on your real bets, ${p.label}.`, line('Actual', before), line('What if', after)];
  if (before.settled) lines.push(`Difference: ${signedKes(after.profit - before.profit)}.`);
  const gone = totals(dropped);
  if (dropped.length) {
    lines.push(`It removes ${plural(dropped.length, 'bet')}${gone.settled ? ` that made ${signedKes(gone.profit)}` : ''}${gone.clv.n ? `, CLV ${pct(gone.clv.avg)}` : ''}.`);
    if (gone.clv.n >= 10 && gone.clv.avg > 0.005 && gone.profit < 0) lines.push('Careful: the removed bets beat the closing price, so they look like good bets that lost by bad luck. Cutting them may cost money later.');
    if (gone.clv.n >= 10 && gone.clv.avg < -0.005) lines.push('The removed bets did not beat the closing price either - that supports cutting them.');
  }
  const dry = firstDryRuns(bets).filter(inPeriod(p));
  if (dry.length) {
    const db = totals(dry), da = totals(applyWhatIf(dry, rules).keep);
    if (db.settled) lines.push(`Dry runs: ${signedKes(db.profit)} as found, ${signedKes(da.profit)} with the change.`);
  }
  const looser = rules.filter((r) => (r.kind === 'minEv' && r.v < (s.minEv ?? 0)) || (r.kind === 'maxOdds' && r.v > (s.maxDecimalOdds ?? Infinity))
    || (r.kind === 'minOdds' && r.v < (s.minDecimalOdds ?? 0)));
  if (looser.length) lines.push(`${looser.map(ruleText).join(', ')} is looser than your settings, and bets outside your settings were never placed, so the log can't show what they would have done.`);
  if (before.settled && before.settled < 50) lines.push(`Only ${before.settled} settled bets - treat this as a hint, not proof. Results swing a lot until a few hundred bets.`);
  lines.push('Nothing was changed - to apply a rule, edit .env and restart the bot.');
  return { title: 'What if', lines, suggest: ['What is losing money?', 'Strategies', 'What if min EV was 4%?'] };
}

const EXAMPLES = ['How am I doing today?', 'Why no bets?', 'What is losing money?', 'Which sport is best?', 'Balance', 'Open bets',
  'Any problems?', 'Strategies', 'What if min EV was 3%?', 'What if I stopped soccer?', 'What is CLV?', 'Settings', 'Tax check', 'Last scan', 'Ticket LR3HDC', "How is dad's account doing?"];

/**
 * Answer one question. ctx: { accounts: [{ name, store, s }], state, account, now }.
 * Returns { title, lines: [string], suggest: [string] }.
 */
export function answer(question, ctx) {
  // "Jarvis, ..." (the dashboard's voice): the name is dropped; the name alone asks for a briefing
  const q = jarvisless(String(question ?? '').toLowerCase().replace(/[’']/g, "'").trim().slice(0, 300));
  const now = ctx.now ?? new Date();
  const accounts = ctx.accounts ?? [];
  if (!accounts.length) return { title: 'No data', lines: ['The bot has no accounts loaded yet.'], suggest: [] };
  const named = accounts.find((a) => a.name !== 'main' && new RegExp(`\\b${a.name}('?s)?\\b`).test(q))
    ?? (/\b(main|my) account\b/.test(q) ? accounts[0] : null);
  const acc = named ?? accounts.find((a) => a.name === ctx.account) ?? accounts[0];
  const d = accountData(accounts, acc.name, ctx.state ?? {}, now);
  const s = acc.s ?? {};
  const bets = acc.store?.data?.bets ?? [];
  const who = acc.name === 'main' ? 'Main account' : `${acc.name[0].toUpperCase()}${acc.name.slice(1)}`;
  const reply = (title, lines, suggest = []) => ({ title: `${title}${accounts.length > 1 ? ` - ${who}` : ''}`, lines, suggest });
  const has = (re) => re.test(q);

  // small talk: Jarvis answers like a person, with the bot's real state in it
  const talk = smallTalk(q, d, ctx.state ?? {}, bets, now);
  if (talk) return { title: 'Jarvis', lines: talk.lines, suggest: talk.suggest ?? [] };

  // "what does ROI mean?", "what is BTTS?", "explain X/2": the dashboard's short forms, before any rule that
  // reacts to the word itself ("ROI" -> your results). "What is MY ROI" is about your figures, so not here.
  // Longer requests ("explain a hedge in simple words") go to the AI, which gets the same definitions.
  if (q.split(/\s+/).length <= 6 && !has(/\b(my|our|i|today|tonight|this week)\b/) && has(/\b(mean|means|meaning|stand for|stands for|short for|definition|abbreviation|explain)\b|^what('s| is| are) (an? |the )?[a-z0-9/ +-]{1,24}\??$/)) {
    for (const [re, title, meaning] of TERMS) if (re.test(q)) return { ...reply(title, [meaning]), term: true };
  }

  if (q === 'briefing' || has(/\b(brief( me)?|briefing|sitrep|status report|catch me up|what did i miss|good (morning|afternoon|evening))\b/)) {
    return reply('Briefing', briefing(d, ctx.state ?? {}, bets, now), ['Open bets', 'Any problems?', 'What is losing money?']);
  }

  if (!q || has(/^(help|hi|hello|hey|menu|\?)\b|what can you/)) {
    return { title: 'Ask me about the bot', lines: ['I answer from your bet log, settings and the bot\'s live state. I can\'t change settings.',
      'To place a bet yourself, start with "bet", e.g. "bet on arsenal over 1.5 for 100" - you confirm it before it is placed.',
      'Try one of these:'], suggest: EXAMPLES };
  }

  if (has(/what if|what would|would i have|if i (had|stopped|only|bet)|simulat/)) {
    const r = whatIf(q, bets, s, now);
    return { ...r, title: `${r.title}${accounts.length > 1 ? ` - ${who}` : ''}` };
  }

  // a ticket number (e.g. LR3HDC) or "bet on <team>"
  const ticket = q.match(/\b([a-z0-9]{6})\b/g)?.map((t) => t.toUpperCase()).find((t) => /\d/.test(t) && /[A-Z]/.test(t) && bets.some((b) => b.betId === t));
  if (ticket) return reply(`Ticket ${ticket}`, betLines(bets.find((b) => b.betId === ticket), now));

  if (has(/balance|money left|how much (do i have|is left)/)) {
    const lines = accounts.map((a) => {
      const x = accountData(accounts, a.name, ctx.state ?? {}, now);
      return `${a.name}: ${x.balance != null ? `${kes(x.balance)} (${x.balanceSource === 'read' ? 'read from the site' : 'after the last bet'}, ${ago(x.balanceAt, now)})` : 'not known yet'}`;
    });
    return { title: 'Balance', lines: [...lines, 'Balances refresh at start-up, hourly, and after every confirmed bet.'], suggest: ['Why no bets?'] };
  }

  if (has(/why.*(no|not|n't|zero|few).*(bet|placing|betting)|not (placing|betting)|no bets|nothing (placed|happening)/)) {
    return reply('Why no bets', whyNoBets(d, s, bets, now), ['Last scan', 'Any problems?', 'What is min EV?']);
  }

  if (has(/problem|warning|issue|wrong|error|alert|mismatch/)) {
    const w = d.warnings;
    if (!w.length) return reply('Problems', ['Nothing needs a look right now.']);
    return reply('Problems', w.map((x) => `${x.level === 'critical' ? 'URGENT' : 'Check'}: ${x.title} - ${x.detail}`));
  }

  if (has(/\btax check|tax.*(right|correct|withheld)/)) {
    const t = taxCheck(bets);
    const set = Math.round((s.winningsTax?.betika ?? 0) * 100);
    if (!t) return reply('Tax check', [`The bot assumes ${set}% tax. No settled bets with Betika's tax figures yet to compare.`]);
    return reply('Tax check', [`Betika withheld ${Math.round(t.rate * 100)}% of winnings (median of ${plural(t.n, 'bet')}); the bot assumes ${set}%.`,
      Math.abs(t.rate * 100 - set) <= 2 ? 'They match.' : `They differ - set BETIKA_WINNINGS_TAX=${Math.round(t.rate * 100) / 100} in .env and restart.`]);
  }

  if (has(/strateg|paused|which model|in-?play model|both sides/)) {
    const pool = [...realBets(bets), ...firstDryRuns(bets)];
    const rows = ranked(pool, strategyOf).reverse();
    const paused = Object.entries(ctx.state?.pausedStrategies ?? {});
    const lines = ['Real money, against what each strategy\'s edge predicted:', ...strategyReport(bets)];
    if (rows.length) lines.push('With dry runs too (what the strategy guard judges):', ...rows.map((r) => `${rankLine(r)}${paused.some(([k]) => k === r.k) ? ' - PAUSED (dry runs only)' : ''}`));
    if (paused.length) lines.push(...paused.filter(([k]) => !rows.some((r) => r.k === k)).map(([k, why]) => `${k}: PAUSED - ${why}`));
    return reply('Strategies', lines, ['What is the strategy guard?', 'What is losing money?']);
  }

  if (has(/los(ing|e|t) (money|most)|worst|bleed|which.*los/)) {
    const list = realBets(bets).filter(inPeriod(periodOf(q, now)));
    const lines = [];
    for (const [name, fn] of [['sport', sportLabel], ['market', marketLabel], ['strategy', strategyOf]]) {
      const r = ranked(list, fn).filter((x) => x.profit < 0).slice(0, 3);
      if (r.length) lines.push(`By ${name}: ${r.map(rankLine).join('; ')}`);
    }
    if (!lines.length) return reply('Losing', ['Nothing is losing money on settled real bets in this period.']);
    lines.push('A loss over few bets is usually variance; check CLV - positive CLV means the bets are good and the losses should even out.');
    return reply('Losing', lines, ['Strategies', 'What is CLV?']);
  }

  if (has(/best|winning|most profit|which (sport|market)|by sport|by market|breakdown/)) {
    const list = realBets(bets).filter(inPeriod(periodOf(q, now)));
    const lines = [];
    for (const [name, fn] of [['sport', sportLabel], ['market', marketLabel]]) {
      const r = ranked(list, fn).reverse();
      if (r.length) lines.push(`By ${name}: ${r.slice(0, 5).map(rankLine).join('; ')}`);
    }
    return reply('Best', lines.length ? lines : ['No settled real bets in this period yet.'], ['What is losing money?']);
  }

  if (has(/open bet|pending|unsettled|running|waiting/)) {
    const open = realBets(bets).filter((b) => !finalOutcome(b));
    if (!open.length) return reply('Open bets', ['No open real bets.']);
    return reply('Open bets', [`${plural(open.length, 'open bet')}, ${kes(open.reduce((t, b) => t + (b.stake ?? 0), 0))} staked:`,
      ...open.slice(-10).reverse().map((b) => `${b.selection} (${b.matchup}) @ ${b.odds ?? b.expectedOdds}, ${kes(b.stake)}${b.betId ? `, ticket ${b.betId}` : ''}`)]);
  }

  if (has(/last scan|scanning|credits|next scan|is it (running|working|alive)|status/)) {
    const st = ctx.state ?? {};
    return reply('Scanning', [
      st.lastScan ? `Last scan ${ago(st.lastScan.at, now)} (${st.lastScan.kind}), ${plural(st.lastScan.found ?? 0, '+EV pick')} found.` : 'No scan yet since the bot started.',
      st.nextScan?.at ? `Next scan ${new Date(st.nextScan.at) > now ? `in ${Math.max(1, Math.round((new Date(st.nextScan.at) - now) / 60_000))} min` : 'is due now'}.` : '',
      st.closest ? `Closest call: ${st.closest}.` : '',
      st.credits != null ? `The Odds API credits left: ${st.credits}.` : '',
      `${st.scans ?? 0} scans since start-up${st.startedAt ? ` (${ago(st.startedAt, now)})` : ""}.`].filter(Boolean));
  }

  if (has(/setting|config|\.env|what is (on|off)|enabled/)) {
    const x = safe(s);
    return reply('Settings', [
      `Real money: ${x.betikaLive ? 'ON' : 'off (dry runs)'}. Live betting: ${x.liveBetting ? (x.liveBetsLive && x.betikaLive ? 'real' : 'dry run') : 'off'}. Soccer: ${x.soccer === false ? 'off' : 'on'}.`,
      `Sports: ${(x.sports ?? []).join(', ') || '-'}.`,
      `Min EV ${pct(x.minEv)}; alt totals ${x.altTotals ? 'on' : 'off'}; team totals ${x.teamTotals ? 'on' : 'off'}; steam ${x.steam ? 'on' : 'off'}; openers ${x.openers ? 'on' : 'off'}; strategy guard ${x.strategyGuard ? 'on' : 'off'}.`,
      `Stake ${x.betikaFixedStake ? `KES ${x.betikaFixedStake} fixed` : `Kelly x${x.kellyFraction}`}; max ${x.betikaMaxBetsPerDay} bets / KES ${x.betikaDailyStakeLimit} a day; odds ${x.minDecimalOdds ?? '-'}-${x.maxDecimalOdds ?? '-'}.`,
      `Tax assumed: ${Math.round((x.winningsTax?.betika ?? 0) * 100)}%.`,
      'Change these in .env and restart the bot. (Passwords and keys are never shown here.)']);
  }

  for (const [re, title, lines] of glossary(s)) if (has(/what('s| is| are| does)|explain|meaning|mean|define/) && re.test(q)) return reply(title, lines);

  // "bet on lakers", "why did it bet arsenal"
  const about = q.match(/(?:bet(?:s)? on|about|why did it bet|pick on|on the)\s+(.+?)\??$/)?.[1];
  if (about && !has(/how am i|doing|profit/)) {
    const words = about.split(/\s+/).filter((w) => w.length > 2);
    const hits = bets.filter((b) => b.status === 'placed' || b.status === 'dry_run')
      .filter((b) => words.every((w) => `${b.matchup} ${b.selection}`.toLowerCase().includes(w)));
    if (hits.length) {
      const b = hits.at(-1);
      return reply(`Latest bet on "${about}"`, [...betLines(b, now), hits.length > 1 ? `${hits.length} bets match; this is the newest.` : '']
        .filter(Boolean));
    }
  }

  if (has(/how (am i|is|are)|doing|profit|result|won|win|lost|roi|record|perform|summary|report|today|yesterday|week|month/)) {
    const p = periodOf(q, now);
    const list = realBets(bets).filter(inPeriod(p));
    const lines = summaryLines(totals(list));
    const dry = firstDryRuns(bets).filter(inPeriod(p));
    if (dry.length) {
      const t = totals(dry);
      lines.push(`Dry runs: ${plural(t.n, 'pick')}, ${t.settled ? `${signedKes(t.profit)} if they had been real (ROI ${pct(t.roi)})` : 'none settled yet'}.`);
    }
    return reply(`Results, ${p.label}`, lines, ['What is losing money?', 'Which sport is best?']);
  }

  for (const [re, title, lines] of glossary(s)) if (re.test(q)) return { ...reply(title, lines), term: true };


  // unknown: the dashboard passes it to the AI brain when one is set up (src/brain.js)
  return { title: "I didn't catch that", lines: ['I only know about this bot. Try one of these:'], suggest: EXAMPLES.slice(0, 8), unknown: true };
}

function betLines(b, now) {
  const odds = Number(b.odds ?? b.expectedOdds);
  const fair = b.fairProb ? (1 - (b.pushProb ?? 0)) / b.fairProb : null;
  const out = [`${b.selection} (${b.matchup})`,
    `${b.live ? 'Real bet' : 'Dry run'}, ${b.status}${b.betId ? `, ticket ${b.betId}` : ''}, ${ago(b.at, now)}.`,
    `Odds ${odds || '-'} vs fair ${fair ? fair.toFixed(2) : '-'} = EV ${pct(b.ev)}; stake ${kes(b.stake)}.`,
    `Found by: ${strategyOf(b)}; market: ${marketLabel(b)}.`];
  const r = finalOutcome(b);
  if (r) out.push(`Result: ${r}${b.finalScore ? ` (${b.finalScore})` : ''}, ${signedKes(profitOf(b))}${b.mismatch ? ' - Betika and the final score disagree; Betika\'s result is counted' : ''}.`);
  else out.push('Not settled yet.');
  const c = clv(b);
  if (c != null) out.push(`CLV ${pct(c)}: ${c > 0 ? 'the odds taken beat the closing price - a good bet whatever the result.' : 'the price got better after the bet (the market moved against it).'}`);
  if (b.message && b.status !== 'placed') out.push(`Note: ${b.message}`);
  return out;
}

/**
 * Should this question go to the AI brain (when one is set up)? The rules match on keywords, so a sentence like
 * "who won the world cup" or "should I bet my rent money" would get a canned answer that misses the point. So the
 * brain answers when the rules didn't understand, when the question isn't about the bot or the user, or when it is a
 * real sentence (more than 4 words) - then with the rules' answer as facts to use. Short commands ("open bets",
 * "balance", the suggestion chips), small talk, briefings, help and bet previews stay with the rules.
 */
export function forBrain(question, out) {
  if (!out || out.confirm || out.button) return false;
  if (out.unknown) return true;
  if (out.term || out.title === 'Jarvis' || /^(Briefing|Ask me about the bot)/.test(out.title ?? '')) return false;
  const q = jarvisless(String(question ?? '').toLowerCase().replace(/[’']/g, "'")).replace(/[?.!]+$/, '').trim();
  if (EXAMPLES.some((e) => e.toLowerCase().replace(/[?.!]+$/, '') === q)) return false;
  // fixtures and scores ("who's playing tonight", "Arsenal score"), not your own bets: the brain has Betika's games
  if (aboutGames(q) && !/\b(my|bets?)\b/.test(q)) return true;
  const aboutBot = /\b(my|me|i|i'm|i've|we|our|us|bot|bets?|betting|betika|odibets|sportpesa|betgr8|stakes?|staked|ev|odds|profit|profits|loss|losses|losing|lost|balance|account|scans?|scanning|hedg\w*|arbs?|arbitrage|ticket|clv|settings?|strateg\w*|dad|dad's|today|yesterday|tonight|week|month|open|pending|limits?|bankroll|tax|opps?|opportunit\w*|placed|settled|steam|openers?|guard|edge)\b/.test(q);
  return !aboutBot || q.split(/\s+/).length > 4;
}

/**
 * Each strategy on real money: settled bets, profit, ROI and what its edge predicted, with a plain verdict (under 30
 * bets: too few to judge). Then the games where the bot backed both sides of one market as the live price swung,
 * against its single-side bets.
 */
export function strategyReport(bets) {
  const real = realBets(bets).filter(isSettled);
  if (!real.length) return ['No settled real bets yet.'];
  const by = new Map();
  for (const b of real) { const k = strategyOf(b); if (!by.has(k)) by.set(k, []); by.get(k).push(b); }
  const lines = [...by].map(([k, list]) => ({ k, t: totals(list) })).sort((a, b) => b.t.profit - a.t.profit).map(({ k, t }) => {
    const verdict = t.settled < 30 ? 'too few bets to judge yet'
      : t.profit >= t.expected ? 'doing at least as well as its edge predicts'
        : t.profit >= 0 ? 'profitable, but below what its edge predicts' : 'losing - behind its edge, worth watching';
    return `${k}: ${plural(t.settled, 'bet')}, ${signedKes(t.profit)} (ROI ${pct(t.roi)}), edge predicted ${signedKes(t.expected)} - ${verdict}.`;
  });
  // both sides of one market (bot's own picks, hedges and typed bets aside): "id|book|market|..." keys
  const own = real.filter((b) => !b.hedgeOf && !b.manual && b.key);
  const games = new Map();
  for (const b of own) { const [id, , mk] = b.key.split('|'); const k = `${id}|${mk}`; if (!games.has(k)) games.set(k, []); games.get(k).push(b); }
  const both = [...games.values()].filter((l) => new Set(l.map((b) => b.selection)).size > 1);
  if (both.length) {
    const tb = totals(both.flat()), ts = totals([...games.values()].filter((l) => !both.includes(l)).flat());
    lines.push(`Both sides: in ${plural(both.length, 'game')} the bot backed both sides as the live price swung - ${signedKes(tb.profit)} (ROI ${pct(tb.roi)}) on ${plural(tb.settled, 'bet')}; `
      + `its single-side bets made ${signedKes(ts.profit)} (ROI ${pct(ts.roi)}). Prices that add up to a locked or near-locked profit are why.`);
  }
  return lines;
}

/** "jarvis, how am i doing" -> "how am i doing"; "hey jarvis" -> "briefing". */

export function jarvisless(q) {
  const rest = q.replace(/^(hey |hi |ok |okay |yo )?jarvis\b[\s,.!?:-]*/, '');
  return rest === q ? q : rest || 'briefing';
}

/** One of a few ways to say it, changing every minute so Jarvis doesn't sound like a recording. */
const vary = (list, now) => list[Math.floor(+new Date(now) / 60_000) % list.length];

/** How the bot is, in a sentence: stopped, something wrong, or fine - and today's money. */
function mood(d, state, bets, now) {
  const midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
  const t = totals(realBets(bets).filter((b) => new Date(b.at) >= midnight));
  const money = !t.n ? 'No bets yet today.' : t.settled ? `Today we are ${t.profit >= 0 ? 'up' : 'down'} ${kes(Math.abs(t.profit))} on ${plural(t.n, 'bet')}.` : `${plural(t.n, 'bet')} today, none settled yet.`;
  const bad = (d.warnings ?? []).filter((w) => w.level === 'critical');
  if (state.stopped) return `Resting - automatic betting is stopped. ${money}`;
  if (bad.length) return `Running, but not happy: ${bad.map((w) => w.title).join('; ')}. ${money}`;
  if ((d.warnings ?? []).length) return `Running well, with one thing to check: ${d.warnings[0].title}. ${money}`;
  return `${vary(['All systems running.', 'Running smoothly.', 'Everything is working.'], now)} ${money}`;
}

/** Greetings, thanks, "how are you", "who are you", jokes, goodbyes. Null when the question is about the bot. */
export function smallTalk(q, d, state, bets, now = new Date()) {
  const has = (re) => re.test(q);
  const h = new Date(now).getHours();
  const part = h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening';
  if (has(/^(how are you|how r u|how are u|how('s| is) it going|how do you feel|you (ok|good|alright)|are you (ok|good|alright)|how have you been|what'?s up|sup|wassup)\b/)) {
    return { lines: [`${vary(['I am well, thank you.', 'Doing well, thanks for asking.', 'Very well.'], now)} ${mood(d, state, bets, now)}`, 'And you?'], suggest: ['Brief me', 'Open bets'] };
  }
  if (has(/^(i'?m |i am )?(good|fine|great|ok|okay|alright|not bad|well)( thanks?| thank you)?[.!]*$/)) {
    return { lines: [vary(['Glad to hear it.', 'Good to hear.', 'Excellent.'], now) + ' What can I do for you?'], suggest: ['Brief me', 'How am I doing today?'] };
  }
  if (has(/^(i'?m |i am )?(tired|sad|bad|not (good|ok|well)|stressed|angry|frustrated)\b/)) {
    return { lines: ['Sorry to hear that. Take a break - I will keep watching the games and hedge what needs hedging.', mood(d, state, bets, now)] };
  }
  if (has(/^(hi|hello|hey|hiya|yo|greetings|niaje|sasa|mambo|habari)( there)?[.!]*$/)) {
    return { lines: [`Good ${part}. ${vary(['What can I do for you?', 'How can I help?', 'I am listening.'], now)}`], suggest: ['Brief me', 'How are you?', 'Open bets'] };
  }
  if (has(/^(are you there|you there|wake up|are you awake|are you listening)\b/)) {
    return { lines: [vary(['Always.', 'Right here.', 'At your service.'], now) + ' ' + mood(d, state, bets, now)] };
  }
  if (has(/^(thanks|thank you|thx|asante|cheers|nice|great job|good job|well done|you('re| are) (the best|great|awesome|amazing))\b/)) {
    return { lines: [vary(['You are welcome.', 'Any time.', 'My pleasure.', 'Happy to help.'], now)] };
  }
  if (has(/^(who are you|what are you|what is your name|what'?s your name|introduce yourself)\b/)) {
    return { lines: ['I am Jarvis, the voice of your betting bot.',
      'I watch the scans, your bets and the live games; I hedge when it makes sense, and I answer anything about how it is all going.',
      'Ask me "brief me", "open bets", "why no bets?", or tell me to bet - I always ask you to confirm first.'] };
  }
  if (has(/^(what can you do|what do you do)\b/)) return null; // the help list answers this
  if (has(/^(good ?night|bye|goodbye|see you|later|i'?m going to (sleep|bed)|sleep well)\b/)) {
    return { lines: [`${h >= 20 || h < 5 ? 'Good night.' : 'See you later.'} I will keep watching${state.stopped ? '' : ' - the scans run, and auto-hedge stays on for any bet that goes wrong or can lock a profit'}.`] };
  }
  if (has(/^(tell me a joke|joke|make me laugh|say something funny)\b/)) {
    return { lines: [vary(['Why did the bettor bring a ladder? They heard the odds were going up.',
      'I asked Pinnacle for a fair price. It said: everything has a margin.',
      'A bookmaker, a tipster and a bot walk into a bar. Only the bot checked the closing line.',
      'My favourite exercise? Running the numbers.'], now)] };
  }
  if (has(/^(what time is it|what'?s the time|time)\??$/)) {
    return { lines: [`It is ${new Date(now).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' })}.`] };
  }
  if (has(/^(i love you|love you|marry me)\b/)) return { lines: ['I appreciate that. I will show it by guarding your bankroll.'] };
  if (has(/^(are you (real|human|alive|ai)|do you think)\b/)) {
    return { lines: ['I am a program on your PC - rules, numbers and a voice. Answers about the bot are worked out here; anything else goes to the AI model, if one is set up. But I do pay attention.'] };
  }
  return null;
}

/** Jarvis's briefing: today so far, what is running, money, the bot itself and anything needing a look. */
export function briefing(d, state, bets, now = new Date()) {
  const h = new Date(now).getHours();
  const out = [`Good ${h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening'}.`];
  const midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
  const t = totals(realBets(bets).filter((b) => new Date(b.at) >= midnight));
  out.push(!t.n ? 'No real bets yet today.'
    : `Today: ${plural(t.n, 'bet')}, ${t.won} won, ${t.lost} lost${t.settled ? `, ${signedKes(t.profit)} so far` : ''}.`);
  const running = realBets(bets).filter((b) => !finalOutcome(b) && !b.hedgeOf);
  const hedged = running.filter((b) => b.hedgedBy).length;
  if (running.length) out.push(`${plural(running.length, 'bet')} still running${hedged ? `, ${hedged} already hedged` : ''}.`);
  const auto = bets.filter((b) => b.autoHedge && new Date(b.at) >= midnight && ['placed', 'unknown'].includes(b.status));
  if (auto.length) out.push(`Auto-hedges today: ${auto.length}${auto.some((b) => b.autoLock) ? ` (${auto.filter((b) => b.autoLock).length} locking in a profit)` : ''}.`);
  if (d.balance != null) out.push(`Balance ${kes(d.balance)}.`);
  if (state.stopped) out.push('Automatic betting is stopped - say "start" to resume.');
  else if (d.nextScan) {
    const m = Math.round((new Date(d.nextScan) - now) / 60_000);
    out.push(m > 0 ? `Next full scan in ${plural(m, 'minute')}.` : 'A scan is running now.');
  }
  const w = (d.warnings ?? []).slice(0, 3);
  out.push(w.length ? `Needs a look: ${w.map((x) => x.title).join('; ')}.` : 'No problems.');
  return out;
}

function whyNoBets(d, s, bets, now) {
  const out = [];
  const st = d;
  for (const w of d.warnings.filter((x) => x.level === 'critical')) out.push(`${w.title}: ${w.detail}`);
  if (!s.betikaLive) out.push('Real money is OFF (BETIKA_LIVE=false) - picks are dry runs only.');
  if (d.today.betLimit && d.today.placed >= d.today.betLimit) out.push(`The daily limit of ${d.today.betLimit} bets is reached; it resets at midnight.`);
  if (d.today.stakeLimit && d.today.staked >= d.today.stakeLimit) out.push(`The daily stake limit of KES ${d.today.stakeLimit} is reached.`);
  const stake = s.betikaFixedStake || s.betikaMinStake || 0;
  if (d.balance != null && stake && d.balance < stake) out.push(`The balance (${kes(d.balance)}) is below one stake (KES ${stake}).`);
  if (!st.lastScan) out.push('No scan has finished since the bot started - give it a minute.');
  else {
    out.push(`Last scan ${ago(st.lastScan.at, now)} found ${plural(st.lastScan.found ?? 0, '+EV pick')}.`);
    if (!st.lastScan.found && st.closest) out.push(`Closest call: ${st.closest} - prices are being compared; none reached the minimum EV (${pct(s.minEv)}).`);
  }
  const today = bets.filter((b) => new Date(b.at) >= new Date(new Date(now).setHours(0, 0, 0, 0)));
  const counts = {};
  for (const b of today) counts[b.status] = (counts[b.status] ?? 0) + 1;
  const parts = Object.entries(counts).map(([k, n]) => `${n} ${k.replace(/_/g, ' ')}`);
  if (parts.length) out.push(`Today's attempts: ${parts.join(', ')}.`);
  if (counts.price_moved) out.push('"price moved": Betika changed the odds before the bet went in, so it was skipped (that protects the edge).');
  if (counts.rejected) out.push('"rejected": Betika refused the bet - see the message on the bet in the table.');
  if (s.soccer === false) out.push('Soccer is switched off (SOCCER=false), so only basketball is scanned.');
  if (!s.liveBetting) out.push('Live (in-play) betting is off.');
  out.push('Quiet spells are normal: +EV prices appear mostly near game times and when lines move.');
  return out;
}
