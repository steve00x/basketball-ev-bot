// Settings from environment variables / a .env file (no dependency).
import fs from 'node:fs';

export function loadDotenv(path = '.env') {
  if (!path || !fs.existsSync(path)) return;
  for (const raw of fs.readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const i = line.indexOf('=');
    const key = line.slice(0, i).trim();
    const value = line.slice(i + 1).split(/\s+#/)[0].trim().replace(/^['"]|['"]$/g, ''); // "0.02<tab># note" too
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

const env = (k) => (process.env[k] ?? '').trim();

/** KEY=value lines of a .env-style file as an object (does not touch process.env). */
export function readEnvFile(path) {
  const out = {};
  for (const raw of fs.readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const i = line.indexOf('=');
    out[line.slice(0, i).trim()] = line.slice(i + 1).split(/\s+#/)[0].trim().replace(/^['"]|['"]$/g, '');
  }
  return out;
}

/**
 * Settings of an extra Betika account (BETIKA_ACCOUNTS=dad -> file .env.dad). Only account-level
 * settings can differ: login, stake, limits and the real-money switches. Everything else (sports,
 * EV thresholds, tax, strategies) is shared with the main account, so one scan serves all accounts.
 */
export const ACCOUNT_KEYS = {
  BETIKA_PHONE: ['betikaPhone', 'str'], BETIKA_PASSWORD: ['betikaPassword', 'str'],
  BETIKA_SESSION_DIR: ['betikaSessionDir', 'str'], STORE_PATH: ['storePath', 'str'],
  BETIKA_LIVE: ['betikaLive', 'bool'], LIVE_BETS_LIVE: ['liveBetsLive', 'bool'],
  BETIKA_FIXED_STAKE: ['betikaFixedStake', 'num'], BETIKA_MIN_STAKE: ['betikaMinStake', 'num'], BETIKA_MAX_STAKE: ['betikaMaxStake', 'num'],
  BETIKA_DAILY_STAKE_LIMIT: ['betikaDailyStakeLimit', 'num'], BETIKA_MAX_BETS_PER_DAY: ['betikaMaxBetsPerDay', 'num'], BANKROLL: ['bankroll', 'num'],
  DAILY_LOSS_LIMIT: ['dailyLossLimit', 'num'],
};
export function accountSettings(base, name, dir = '.') {
  if (!/^[a-z0-9_-]{1,20}$/i.test(name) || name === 'main') throw new SettingsError(`BETIKA_ACCOUNTS: "${name}" is not a usable account name (letters, digits, - or _)`);
  const file = `${dir}/.env.${name}`;
  if (!fs.existsSync(file)) throw new SettingsError(`BETIKA_ACCOUNTS lists "${name}" but ${file} does not exist`);
  const raw = readEnvFile(file);
  const s = { ...base, account: name, betikaPhone: '', betikaPassword: '', betikaSessionDir: `.betika-session-${name}`, storePath: `ev-bot-store-${name}.json` };
  for (const [k, v] of Object.entries(raw)) {
    const spec = ACCOUNT_KEYS[k];
    if (!spec) throw new SettingsError(`${file}: ${k} can only be set in the main .env (accounts share everything except login, stake and limits)`);
    if (v === '') continue;
    s[spec[0]] = spec[1] === 'num' ? parseNumber(v, `${file} ${k}`) : spec[1] === 'bool' ? /^(1|true|yes|on)$/i.test(v) : v;
  }
  if (!s.betikaPhone || !s.betikaPassword) throw new SettingsError(`${file}: set BETIKA_PHONE and BETIKA_PASSWORD for this account`);
  if (s.betikaSessionDir === base.betikaSessionDir || s.storePath === base.storePath) throw new SettingsError(`${file}: needs its own BETIKA_SESSION_DIR and STORE_PATH`);
  return validateSettings(s);
}
const list = (k, d) => { const v = env(k).split(',').map((s) => s.trim()).filter(Boolean); return v.length ? v : d; };
export class SettingsError extends Error {}

/** Read a number from .env. Accepts "0.02", "2%", "0,02". Anything else stops the bot with a clear message. */
export function parseNumber(raw, name = 'value') {
  let t = String(raw).trim().replace(/\s+/g, '');
  const pct = t.endsWith('%');
  if (pct) t = t.slice(0, -1);
  if (/^-?\d+,\d+$/.test(t)) t = t.replace(',', '.'); // "0,02" (comma decimal)
  const n = Number(t);
  if (t === '' || !Number.isFinite(n)) {
    // a fitting example: shares as 0.02 / 2%, everything else as a whole number
    const example = /EV|TAX|PCT|FRACTION|MOVE|CLV/i.test(name) ? '0.02' : /PORT/i.test(name) ? '3000' : /STAKE|LIMIT|BANKROLL/i.test(name) ? '40' : '30';
    throw new SettingsError(`${name}=${raw} in .env is not a number (write it like ${name}=${example} - one setting per line, nothing else on it)`);
  }
  return pct ? n / 100 : n;
}
const num = (k, d) => (env(k) === '' ? d : parseNumber(env(k), k));
const bool = (k, d) => (env(k) === '' ? d : /^(1|true|yes|on)$/i.test(env(k)));
const str = (k, d) => env(k) || d;

export const DEFAULTS = Object.freeze({
  apiKey: '',
  sports: ['basketball_nba'],
  markets: ['h2h', 'spreads', 'totals'],
  regions: ['us', 'eu'],
  sharpBooks: ['pinnacle'],
  targetBooks: [],
  propMarkets: [],
  devigMethod: 'power',
  minEv: 0.02,
  minDecimalOdds: 1.3,
  maxDecimalOdds: 5.0,
  maxHoursToStart: 36,
  maxLineAgeSeconds: 300,
  realertEvDelta: 0.01,
  bankroll: 1000,
  kellyFraction: 0.25,
  maxStakePct: 0.02,
  kellyBankroll: 'balance',     // Kelly sizes on each account's real balance (its last reading); 'fixed' = BANKROLL
  kellyRoundUp: false,         // a Kelly stake under the minimum: placed at the minimum (true) or skipped (false)
  pollSeconds: 300,
  storePath: 'ev-bot-store.json',
  discordWebhookUrl: '',
  telegramBotToken: '',
  telegramChatId: '',
  telegramChat: true,          // answer questions sent to the Telegram bot (from TELEGRAM_CHAT_ID only)
  telegramReportTime: '23:30', // daily report time on this PC's clock; off = no report
  telegramOpportunities: false, // also send every +EV opportunity to Telegram (many messages)
  // Betika
  // Tax on net winnings per book (Kenya: 20% withholding from 1 July 2026)
  winningsTax: { betika: 0.2 },
  betikaEnabled: false,
  betikaLive: false, // false = dry run: fills the bet slip but never clicks "Place Bet"
  betikaPhone: '',
  betikaPassword: '',
  betikaHeadless: true,
  betikaMinStake: 10,
  betikaMaxStake: 500,
  betikaFixedStake: 0, // >0: bet exactly this much every time
  betikaErrorPauseMinutes: 15,
  // Basketball alternate totals priced by a model (see scanner.js scanAltTotals)
  altTotals: true,
  altTotalsMinEv: 0.04,
  altTotalsMaxDistance: 6,
  teamTotals: true,
  settle: true,                 // grade bets from final scores (The Odds API /scores)
  settleIntervalMinutes: 60,
  betikaHistory: true,          // also read Betika's My Bets for placed bets (status and payout)
  dashboard: true,
  dashboardPort: 3000,
  creditsWarnBelow: 1000,
  dashboardHost: '127.0.0.1', // 0.0.0.0 = also reachable from phones on the same Wi-Fi (needs DASHBOARD_KEY)
  dashboardKey: '',
  // In-play betting (Pinnacle live prices from The Odds API vs Betika's live feed)
  liveBetting: false,          // scan games in progress
  liveBetsLive: false,         // place real in-play bets (dry run otherwise, even if BETIKA_LIVE=true)
  liveSports: ['basketball', 'soccer'],
  liveLeagues: [],             // live scans only for these leagues (e.g. basketball_nba,basketball_ncaab); empty = every league of LIVE_SPORTS
  livePollSeconds: 45,
  liveIdleCheckSeconds: 600,   // how often to look for games in progress when none are on
  liveMinEv: 0.05,
  liveMaxOddsAgeSeconds: 30,   // Pinnacle's live price must be this fresh
  liveMaxEv: 0.15,             // in play, a bigger "edge" is almost always a stale price: skip it
  liveScoreSettleSeconds: 10,  // Pinnacle must have priced the game this long after the score last changed
  liveConfirm: true,           // re-check with a fresh Pinnacle price right before an in-play bet (1 credit)
  liveModel: true,             // in-play soccer priced by our own model (pre-match Pinnacle + live score/minute)
  liveModelMinEv: 0.06,
  liveModelMaxMinute: 80,
  liveModelLateTest: true,     // after LIVE_MODEL_MAX_MINUTE, keep pricing as DRY RUNS only (late-goal test)
  liveModelQuietMinutes: 3,    // no model bets this soon after a goal
  liveModelMaxAnchorHours: 3,  // the pre-match Pinnacle price must be from the last 3 h before kick-off
  soccerModel: true,           // soccer goals markets (BTTS, team goals, 1X2 & Total, ...) priced by the goals model
  soccerModelMinEv: 0.05,
  soccerModelMaxEv: 0.25,      // above this, more likely a misread market than a real edge: skipped
  strategyGuard: true,         // stop real bets on a strategy whose recent picks show no edge (keeps dry runs)
  guardMinBets: 50,            // pre-match: picks with a closing price needed before judging
  guardMinClv: -0.01,          // pause when their average CLV is below -1%
  guardWindow: 100,            // judge the most recent picks only
  guardMinBetsInPlay: 100,     // in play: settled picks needed (then: 2+ sd fewer wins than predicted)
  odibets: false,              // also bet on OdiBets (log in once with: node bin/ev-bot.js record odibets)
  odibetsLive: false,          // real OdiBets bets (dry runs otherwise)
  odibetsFixedStake: 0,
  odibetsMaxBetsPerDay: 10,
  odibetsDailyStakeLimit: 2000,
  odibetsSessionDir: '.odibets-session',
  odibetsKeepAliveMinutes: 15,  // open OdiBets' page this often so the login stays in use (0 = off)
  odibetsStorePath: 'ev-bot-store-odibets.json',
  betgr8: false,               // also bet on Betgr8: football and basketball (log in once with: node bin/ev-bot.js login betgr8)
  betgr8Live: false,           // real Betgr8 bets (dry runs otherwise)
  betgr8KeepAliveMinutes: 15,  // check the Betgr8 login and balance this often (0 = only hourly)
  betgr8FixedStake: 0,
  betgr8MaxBetsPerDay: 10,
  betgr8DailyStakeLimit: 2000,
  betgr8SessionDir: '.betgr8-session',
  betgr8StorePath: 'ev-bot-store-betgr8.json',
  sportpesa: false,            // also bet on SportPesa (needs: node bin/ev-bot.js record sportpesa, logged in once)
  sportpesaLive: false,        // real SportPesa bets (dry runs otherwise)
  sportpesaFixedStake: 0,      // 0 = same as BETIKA_FIXED_STAKE
  sportpesaMaxBetsPerDay: 10,
  sportpesaDailyStakeLimit: 2000,
  sportpesaSessionDir: '.sportpesa-session',
  sportpesaStorePath: 'ev-bot-store-sportpesa.json',
  openers: true,               // re-read Betika between full scans to catch new listings / price changes
  openersPollSeconds: 60,
  openersWindowMinutes: 30,    // picks on markets Betika listed this recently are tagged "opener"
  periodMarkets: true,         // basketball 1st half / 1st quarter totals and team totals (NBA, NCAAB, WNBA)
  periodHoursBefore: 3,        // only for games starting within this many hours
  periodRefreshMinutes: 20,    // each game's Pinnacle period prices at most this often
  periodGamesPerScan: 3,
  periodQuarters: false,       // 1st quarter prices too (rarely pair with Betika's single line)
  periodDailyCredits: 400,
  steam: true,                 // follow sharp Pinnacle moves (pre-match)
  steamMinMove: 0.03,          // a move of 3 percentage points of fair probability...
  steamWindowMinutes: 15,      // ...within this many minutes
  steamWatchMinutes: 10,       // then re-price that game every STEAM_POLL_SECONDS for this long
  steamPollSeconds: 60,
  steamMaxEvents: 3,
  steamDailyCredits: 300,
  liveMaxHoursSinceStart: 4,
  // OddsPapi: second Pinnacle source, used only when The Odds API finds fewer than N +EV bets
  oddsPapiKey: '',
  oddsPapiWhenFewerThan: 3,
  oddsPapiMinIntervalMinutes: 180,
  oddsPapiRequestsPerScan: 1, // each request = up to 5 leagues
  oddsPapiTournaments: [],
  oddsPapiSports: ['basketball', 'soccer'],
  oddsPapiCachePath: 'oddspapi-cache.json',
  playerProps: false,          // basketball player props: Pinnacle (OddsPapi) vs Betgr8, see src/props.js
  propsMinEv: 0.06,            // props need this edge (Pinnacle's prop prices are less certain)
  propsTournaments: [132],     // OddsPapi leagues fetched for props (132 = NBA)
  propsWindowMinutes: 120,     // fetch props when a game of those leagues starts within this many minutes
  propsIntervalMinutes: 90,    // ... at most this often
  propsMaxRequestsPerDay: 4,   // ... and at most this many OddsPapi requests a day (free plan: 250 a month)
  teamTotalsMinEv: 0.04,
  teamTotalsMaxDistance: 4,
  // Faster scans shortly before games start (0 = off). Only leagues with games in the window are fetched.
  fastScanMinutes: 0,
  fastPollSeconds: 300,
  // auto-hedge: a bet the bot placed itself, on a game in play, that the market now gives little chance is hedged
  // without asking, when that saves a real part of the stake. Shown in Hedges on the dashboard and sent to Telegram.
  autoHedge: true,
  autoHedgeTyped: true,         // your typed bets too, not only the bot's own
  autoHedgeMinLoseChance: 0.55, // Betika's live prices give the bet at most a 45% chance (and worse than when placed)
  autoHedgeMinSave: 0.15,       // the hedge must save at least 15% of the stake (vs losing all of it)
  autoHedgeMaxStakeX: 2,        // and its stake be at most 2x the original stake
  autoLock: true,               // also lock in a profit: a bet going well is hedged when that guarantees a profit either way
  autoLockMinProfit: 0.1,       // ...of at least 10% of the stake (and KES 5)
  autoLockMaxStakeX: 3,         // ...with a hedge stake of at most 3x the original
  quickCheckSeconds: 180,      // how often My Bets is read for results of open bets (QUICK_CHECK_SECONDS)
  hedgeAlertSeconds: 30, // how often open bets on live games are checked for a hedge worth a tap (0 = off)
  // Sportradar NBA API (your key): a second live score checked before an NBA hedge. Only called then, cached, capped per month.
  sportradarKey: '',
  sportradarAccess: 'trial',   // 'trial' or 'production', as your key is
  sportradarMonthlyCalls: 900, // stop calling after this many in a calendar month (trial keys: about 1,000)
  // Arbitrage between Betika, OdiBets and SportPesa (pre-match): shown and sent to Telegram, never placed by the bot
  arbs: true,
  arbStake: 1000,       // total stake the shown stakes are worked out for
  arbMinMargin: 0.005,  // at least +0.5% guaranteed
  arbMaxMargin: 0.1,    // above +10% it's almost always a misread or stale price: skipped
  fastScanSports: ['basketball'],
  betikaDailyStakeLimit: 2000,
  dailyLossLimit: 300,          // stop-loss: once settled bets placed today are down this much (KES), no more of the bot's own bets until midnight; 0 = off
  betikaMaxBetsPerDay: 10,
  betikaSelectors: '',
  betikaSessionDir: '.betika-session',
  chromePath: '',
  betikaBrowserProxy: '', // only needed behind an HTTP proxy
  betikaPageTimeoutSeconds: 30, // how long to wait for a Betika page (raise on a slow connection)
});

export function settingsFromEnv(dotenv = '.env', overrides = {}) {
  loadDotenv(dotenv);
  const d = DEFAULTS;
  return withoutSoccer(validateSettings({
    ...d,
    apiKey: str('ODDS_API_KEY', d.apiKey),
    sports: list('SPORTS', d.sports),
    markets: list('MARKETS', d.markets),
    regions: list('REGIONS', d.regions),
    sharpBooks: list('SHARP_BOOKS', d.sharpBooks),
    targetBooks: list('TARGET_BOOKS', d.targetBooks),
    propMarkets: list('PROP_MARKETS', d.propMarkets),
    devigMethod: str('DEVIG_METHOD', d.devigMethod),
    minEv: num('MIN_EV', d.minEv),
    minDecimalOdds: num('MIN_DECIMAL_ODDS', d.minDecimalOdds),
    maxDecimalOdds: num('MAX_DECIMAL_ODDS', d.maxDecimalOdds),
    maxHoursToStart: num('MAX_HOURS_TO_START', d.maxHoursToStart),
    maxLineAgeSeconds: num('MAX_LINE_AGE_SECONDS', d.maxLineAgeSeconds),
    realertEvDelta: num('REALERT_EV_DELTA', d.realertEvDelta),
    bankroll: num('BANKROLL', d.bankroll),
    kellyFraction: num('KELLY_FRACTION', d.kellyFraction),
    maxStakePct: num('MAX_STAKE_PCT', d.maxStakePct),
    kellyBankroll: str('KELLY_BANKROLL', d.kellyBankroll).toLowerCase() === 'fixed' ? 'fixed' : 'balance',
    kellyRoundUp: bool('KELLY_ROUND_UP', d.kellyRoundUp),
    pollSeconds: num('POLL_SECONDS', d.pollSeconds),
    storePath: str('STORE_PATH', d.storePath),
    discordWebhookUrl: str('DISCORD_WEBHOOK_URL', ''),
    telegramBotToken: str('TELEGRAM_BOT_TOKEN', ''),
    telegramChatId: str('TELEGRAM_CHAT_ID', ''),
    telegramChat: bool('TELEGRAM_CHAT', d.telegramChat),
    telegramReportTime: str('TELEGRAM_REPORT_TIME', d.telegramReportTime),
    telegramOpportunities: bool('TELEGRAM_OPPORTUNITIES', d.telegramOpportunities),
    winningsTax: { ...d.winningsTax, betika: num('BETIKA_WINNINGS_TAX', d.winningsTax.betika) },
    // MARKETS_SOCCER=h2h (etc.) overrides MARKETS for one sport, e.g. to halve soccer's credit cost.
    marketsBySport: Object.fromEntries(Object.keys(process.env)
      .filter((k) => /^MARKETS_[A-Z]+$/.test(k) && env(k))
      .map((k) => [k.slice(8).toLowerCase(), list(k, [])])),
    betikaEnabled: bool('BETIKA_ENABLED', d.betikaEnabled),
    betikaLive: bool('BETIKA_LIVE', d.betikaLive),
    betikaPhone: str('BETIKA_PHONE', ''),
    betikaPassword: str('BETIKA_PASSWORD', ''),
    betikaHeadless: bool('BETIKA_HEADLESS', d.betikaHeadless),
    betikaMinStake: num('BETIKA_MIN_STAKE', d.betikaMinStake),
    betikaMaxStake: num('BETIKA_MAX_STAKE', d.betikaMaxStake),
    betikaFixedStake: num('BETIKA_FIXED_STAKE', d.betikaFixedStake),
    betikaErrorPauseMinutes: num('BETIKA_ERROR_PAUSE_MINUTES', d.betikaErrorPauseMinutes),
    altTotals: bool('ALT_TOTALS', d.altTotals),
    altTotalsMinEv: num('ALT_TOTALS_MIN_EV', d.altTotalsMinEv),
    altTotalsMaxDistance: num('ALT_TOTALS_MAX_DISTANCE', d.altTotalsMaxDistance),
    teamTotals: bool('TEAM_TOTALS', d.teamTotals),
    settle: bool('SETTLE', d.settle),
    settleIntervalMinutes: num('SETTLE_INTERVAL_MINUTES', d.settleIntervalMinutes),
    betikaHistory: bool('BETIKA_HISTORY', d.betikaHistory),
    dashboard: bool('DASHBOARD', d.dashboard),
    dashboardPort: num('DASHBOARD_PORT', d.dashboardPort),
    creditsWarnBelow: num('CREDITS_WARN_BELOW', d.creditsWarnBelow),
    dashboardHost: str('DASHBOARD_HOST', d.dashboardHost),
    dashboardKey: str('DASHBOARD_KEY', d.dashboardKey),
    liveBetting: bool('LIVE_BETTING', d.liveBetting),
    liveBetsLive: bool('LIVE_BETS_LIVE', d.liveBetsLive),
    liveSports: list('LIVE_SPORTS', d.liveSports).map((x) => x.toLowerCase()),
    liveLeagues: list('LIVE_LEAGUES', d.liveLeagues).map((x) => x.toLowerCase()),
    livePollSeconds: num('LIVE_POLL_SECONDS', d.livePollSeconds),
    liveIdleCheckSeconds: num('LIVE_IDLE_CHECK_SECONDS', d.liveIdleCheckSeconds),
    liveMinEv: num('LIVE_MIN_EV', d.liveMinEv),
    liveMaxOddsAgeSeconds: num('LIVE_MAX_ODDS_AGE_SECONDS', d.liveMaxOddsAgeSeconds),
    liveMaxEv: num('LIVE_MAX_EV', d.liveMaxEv),
    liveScoreSettleSeconds: num('LIVE_SCORE_SETTLE_SECONDS', d.liveScoreSettleSeconds),
    liveConfirm: bool('LIVE_CONFIRM', d.liveConfirm),
    liveModel: bool('LIVE_MODEL', d.liveModel),
    liveModelMinEv: num('LIVE_MODEL_MIN_EV', d.liveModelMinEv),
    liveModelMaxMinute: num('LIVE_MODEL_MAX_MINUTE', d.liveModelMaxMinute),
    liveModelLateTest: bool('LIVE_MODEL_LATE_TEST', d.liveModelLateTest),
    liveModelQuietMinutes: num('LIVE_MODEL_QUIET_MINUTES', d.liveModelQuietMinutes),
    liveModelMaxAnchorHours: num('LIVE_MODEL_MAX_ANCHOR_HOURS', d.liveModelMaxAnchorHours),
    soccerModel: bool('SOCCER_MODEL', d.soccerModel),
    soccerModelMinEv: num('SOCCER_MODEL_MIN_EV', d.soccerModelMinEv),
    soccerModelMaxEv: num('SOCCER_MODEL_MAX_EV', d.soccerModelMaxEv),
    strategyGuard: bool('STRATEGY_GUARD', d.strategyGuard),
    guardMinBets: num('GUARD_MIN_BETS', d.guardMinBets),
    guardMinClv: num('GUARD_MIN_CLV', d.guardMinClv),
    guardWindow: num('GUARD_WINDOW', d.guardWindow),
    guardMinBetsInPlay: num('GUARD_MIN_BETS_INPLAY', d.guardMinBetsInPlay),
    odibets: bool('ODIBETS', d.odibets),
    odibetsLive: bool('ODIBETS_LIVE', d.odibetsLive),
    odibetsFixedStake: num('ODIBETS_FIXED_STAKE', d.odibetsFixedStake),
    odibetsMaxBetsPerDay: num('ODIBETS_MAX_BETS_PER_DAY', d.odibetsMaxBetsPerDay),
    odibetsDailyStakeLimit: num('ODIBETS_DAILY_STAKE_LIMIT', d.odibetsDailyStakeLimit),
    odibetsSessionDir: str('ODIBETS_SESSION_DIR', d.odibetsSessionDir),
    odibetsKeepAliveMinutes: num('ODIBETS_KEEPALIVE_MINUTES', d.odibetsKeepAliveMinutes),
    odibetsStorePath: str('ODIBETS_STORE_PATH', d.odibetsStorePath),
    betgr8: bool('BETGR8', d.betgr8),
    betgr8Live: bool('BETGR8_LIVE', d.betgr8Live),
    betgr8KeepAliveMinutes: num('BETGR8_KEEPALIVE_MINUTES', d.betgr8KeepAliveMinutes),
    betgr8FixedStake: num('BETGR8_FIXED_STAKE', d.betgr8FixedStake),
    betgr8MaxBetsPerDay: num('BETGR8_MAX_BETS_PER_DAY', d.betgr8MaxBetsPerDay),
    betgr8DailyStakeLimit: num('BETGR8_DAILY_STAKE_LIMIT', d.betgr8DailyStakeLimit),
    betgr8SessionDir: str('BETGR8_SESSION_DIR', d.betgr8SessionDir),
    betgr8StorePath: str('BETGR8_STORE_PATH', d.betgr8StorePath),
    sportpesa: bool('SPORTPESA', d.sportpesa),
    sportpesaLive: bool('SPORTPESA_LIVE', d.sportpesaLive),
    sportpesaFixedStake: num('SPORTPESA_FIXED_STAKE', d.sportpesaFixedStake),
    sportpesaMaxBetsPerDay: num('SPORTPESA_MAX_BETS_PER_DAY', d.sportpesaMaxBetsPerDay),
    sportpesaDailyStakeLimit: num('SPORTPESA_DAILY_STAKE_LIMIT', d.sportpesaDailyStakeLimit),
    sportpesaSessionDir: str('SPORTPESA_SESSION_DIR', d.sportpesaSessionDir),
    sportpesaStorePath: str('SPORTPESA_STORE_PATH', d.sportpesaStorePath),
    openers: bool('OPENERS', d.openers),
    openersPollSeconds: num('OPENERS_POLL_SECONDS', d.openersPollSeconds),
    openersWindowMinutes: num('OPENERS_WINDOW_MINUTES', d.openersWindowMinutes),
    periodMarkets: bool('PERIOD_MARKETS', d.periodMarkets),
    periodHoursBefore: num('PERIOD_HOURS_BEFORE', d.periodHoursBefore),
    periodRefreshMinutes: num('PERIOD_REFRESH_MINUTES', d.periodRefreshMinutes),
    periodGamesPerScan: num('PERIOD_GAMES_PER_SCAN', d.periodGamesPerScan),
    periodQuarters: bool('PERIOD_QUARTERS', d.periodQuarters),
    periodDailyCredits: num('PERIOD_DAILY_CREDITS', d.periodDailyCredits),
    steam: bool('STEAM', d.steam),
    steamMinMove: num('STEAM_MIN_MOVE', d.steamMinMove),
    steamWindowMinutes: num('STEAM_WINDOW_MINUTES', d.steamWindowMinutes),
    steamWatchMinutes: num('STEAM_WATCH_MINUTES', d.steamWatchMinutes),
    steamPollSeconds: num('STEAM_POLL_SECONDS', d.steamPollSeconds),
    steamMaxEvents: num('STEAM_MAX_EVENTS', d.steamMaxEvents),
    steamDailyCredits: num('STEAM_DAILY_CREDITS', d.steamDailyCredits),
    liveMaxHoursSinceStart: num('LIVE_MAX_HOURS_SINCE_START', d.liveMaxHoursSinceStart),
    oddsPapiKey: str('ODDSPAPI_KEY', ''),
    oddsPapiWhenFewerThan: num('ODDSPAPI_WHEN_FEWER_THAN', d.oddsPapiWhenFewerThan),
    oddsPapiMinIntervalMinutes: num('ODDSPAPI_MIN_INTERVAL_MINUTES', d.oddsPapiMinIntervalMinutes),
    oddsPapiRequestsPerScan: num('ODDSPAPI_REQUESTS_PER_SCAN', d.oddsPapiRequestsPerScan),
    oddsPapiTournaments: list('ODDSPAPI_TOURNAMENTS', d.oddsPapiTournaments),
    oddsPapiSports: list('ODDSPAPI_SPORTS', d.oddsPapiSports).map((x) => x.toLowerCase()),
    soccer: bool('SOCCER', true),
    oddsPapiCachePath: str('ODDSPAPI_CACHE_PATH', d.oddsPapiCachePath),
    playerProps: bool('PLAYER_PROPS', d.playerProps),
    propsMinEv: num('PROPS_MIN_EV', d.propsMinEv),
    propsTournaments: list('PROPS_TOURNAMENTS', d.propsTournaments.map(String)).map(Number),
    propsWindowMinutes: num('PROPS_WINDOW_MINUTES', d.propsWindowMinutes),
    propsIntervalMinutes: num('PROPS_INTERVAL_MINUTES', d.propsIntervalMinutes),
    propsMaxRequestsPerDay: num('PROPS_MAX_REQUESTS_PER_DAY', d.propsMaxRequestsPerDay),
    teamTotalsMinEv: num('TEAM_TOTALS_MIN_EV', d.teamTotalsMinEv),
    teamTotalsMaxDistance: num('TEAM_TOTALS_MAX_DISTANCE', d.teamTotalsMaxDistance),
    fastScanMinutes: num('FAST_SCAN_MINUTES', d.fastScanMinutes),
    fastPollSeconds: num('FAST_POLL_SECONDS', d.fastPollSeconds),
    hedgeAlertSeconds: num('HEDGE_ALERT_SECONDS', d.hedgeAlertSeconds),
    quickCheckSeconds: num('QUICK_CHECK_SECONDS', d.quickCheckSeconds),
    autoHedge: bool('AUTO_HEDGE', d.autoHedge),
    autoHedgeTyped: bool('AUTO_HEDGE_TYPED', d.autoHedgeTyped),
    autoHedgeMinLoseChance: num('AUTO_HEDGE_MIN_LOSE_CHANCE', d.autoHedgeMinLoseChance),
    autoHedgeMinSave: num('AUTO_HEDGE_MIN_SAVE', d.autoHedgeMinSave),
    autoHedgeMaxStakeX: num('AUTO_HEDGE_MAX_STAKE_X', d.autoHedgeMaxStakeX),
    autoLock: bool('AUTO_LOCK', d.autoLock),
    autoLockMinProfit: num('AUTO_LOCK_MIN_PROFIT', d.autoLockMinProfit),
    autoLockMaxStakeX: num('AUTO_LOCK_MAX_STAKE_X', d.autoLockMaxStakeX),
    sportradarKey: str('SPORTRADAR_KEY', ''),
    sportradarAccess: str('SPORTRADAR_ACCESS', d.sportradarAccess).toLowerCase(),
    sportradarMonthlyCalls: num('SPORTRADAR_MONTHLY_CALLS', d.sportradarMonthlyCalls),
    arbs: bool('ARBS', d.arbs),
    arbStake: num('ARB_STAKE', d.arbStake),
    arbMinMargin: num('ARB_MIN_MARGIN', d.arbMinMargin),
    arbMaxMargin: num('ARB_MAX_MARGIN', d.arbMaxMargin),
    fastScanSports: list('FAST_SCAN_SPORTS', d.fastScanSports).map((x) => x.toLowerCase()),
    betikaDailyStakeLimit: num('BETIKA_DAILY_STAKE_LIMIT', d.betikaDailyStakeLimit),
    dailyLossLimit: num('DAILY_LOSS_LIMIT', d.dailyLossLimit),
    betikaMaxBetsPerDay: num('BETIKA_MAX_BETS_PER_DAY', d.betikaMaxBetsPerDay),
    betikaSelectors: str('BETIKA_SELECTORS', ''),
    betikaSessionDir: str('BETIKA_SESSION_DIR', d.betikaSessionDir),
    betikaAccounts: list('BETIKA_ACCOUNTS', []),
    chromePath: str('CHROME_PATH', ''),
    betikaBrowserProxy: str('BETIKA_BROWSER_PROXY', ''),
    betikaPageTimeoutSeconds: num('BETIKA_PAGE_TIMEOUT_SECONDS', d.betikaPageTimeoutSeconds),
    ...overrides,
  }));
}

/** Refuse settings that would make the bot bet on everything (e.g. MIN_EV=NaN or negative). */
/**
 * SOCCER=false: soccer off everywhere (pre-match, in play, fast scans, OddsPapi, the goals and in-play
 * models), whatever SPORTS and the other lists say. SOCCER=true (or no line) brings it all back.
 */
export function withoutSoccer(s) {
  if (s.soccer !== false) return s;
  const noSoccer = (l) => (l ?? []).filter((x) => !String(x).toLowerCase().startsWith('soccer'));
  return { ...s, sports: noSoccer(s.sports), liveSports: noSoccer(s.liveSports), fastScanSports: noSoccer(s.fastScanSports),
    oddsPapiSports: noSoccer(s.oddsPapiSports), soccerModel: false, liveModel: false };
}

export function validateSettings(s) {
  const fail = (m) => { throw new SettingsError(m); };
  const finite = ['guardMinBets', 'guardMinClv', 'guardWindow', 'guardMinBetsInPlay', 'openersPollSeconds', 'openersWindowMinutes', 'soccerModelMinEv', 'soccerModelMaxEv', 'periodHoursBefore', 'periodRefreshMinutes', 'periodGamesPerScan', 'periodDailyCredits', 'liveModelMinEv', 'liveModelMaxMinute', 'liveModelQuietMinutes', 'liveModelMaxAnchorHours', 'steamMinMove', 'steamWindowMinutes', 'steamWatchMinutes', 'steamPollSeconds', 'steamMaxEvents', 'steamDailyCredits', 'liveMaxEv', 'liveScoreSettleSeconds', 'settleIntervalMinutes', 'livePollSeconds', 'liveIdleCheckSeconds', 'liveMinEv', 'liveMaxOddsAgeSeconds', 'liveMaxHoursSinceStart', 'oddsPapiWhenFewerThan', 'oddsPapiMinIntervalMinutes', 'oddsPapiRequestsPerScan', 'teamTotalsMinEv', 'teamTotalsMaxDistance', 'altTotalsMinEv', 'altTotalsMaxDistance', 'fastScanMinutes', 'fastPollSeconds', 'hedgeAlertSeconds', 'quickCheckSeconds', 'autoHedgeMinLoseChance', 'autoHedgeMinSave', 'autoHedgeMaxStakeX', 'autoLockMinProfit', 'autoLockMaxStakeX', 'dailyLossLimit', 'sportradarMonthlyCalls', 'arbStake', 'arbMinMargin', 'arbMaxMargin', 'minEv', 'minDecimalOdds', 'maxDecimalOdds', 'maxHoursToStart', 'maxLineAgeSeconds', 'bankroll',
    'kellyFraction', 'maxStakePct', 'pollSeconds', 'betikaMinStake', 'betikaMaxStake', 'betikaFixedStake',
    'betikaDailyStakeLimit', 'betikaMaxBetsPerDay'];
  for (const k of finite) if (!Number.isFinite(s[k])) fail(`setting ${k} is not a number: ${s[k]}`);
  if (s.altTotalsMinEv < 0 || s.altTotalsMinEv > 0.5) fail(`ALT_TOTALS_MIN_EV=${s.altTotalsMinEv} must be between 0 and 0.5`);
  if (s.liveBetting && s.livePollSeconds < 20) fail('LIVE_POLL_SECONDS must be at least 20');
  if (s.liveMinEv < 0 || s.liveMinEv > 0.5) fail(`LIVE_MIN_EV=${s.liveMinEv} must be between 0 and 0.5`);
  if (s.oddsPapiRequestsPerScan < 1 || s.oddsPapiRequestsPerScan > 10) fail('ODDSPAPI_REQUESTS_PER_SCAN must be 1..10');
  if (s.teamTotalsMinEv < 0 || s.teamTotalsMinEv > 0.5) fail(`TEAM_TOTALS_MIN_EV=${s.teamTotalsMinEv} must be between 0 and 0.5`);
  if (!['trial', 'production'].includes(s.sportradarAccess ?? 'trial')) fail(`SPORTRADAR_ACCESS=${s.sportradarAccess} must be trial or production`);
  if (s.fastScanMinutes > 0 && s.fastPollSeconds < 60) fail('FAST_POLL_SECONDS must be at least 60');
  if (s.minEv < 0) fail(`MIN_EV=${s.minEv} is negative: that would bet on losing prices`);
  if (s.minEv > 0.5) fail(`MIN_EV=${s.minEv} looks wrong (it is a fraction: 0.02 means 2%)`);
  const tax = s.winningsTax?.betika ?? 0;
  if (!Number.isFinite(tax) || tax < 0 || tax >= 1) fail(`BETIKA_WINNINGS_TAX=${tax} must be between 0 and 0.99`);
  const rt = String(s.telegramReportTime ?? '').trim();
  if (rt && !/^(off|false|no|none)$/i.test(rt)) {
    const m = rt.match(/^(\d{1,2})[:.](\d{2})$/);
    if (!m || +m[1] > 23 || +m[2] > 59) fail(`TELEGRAM_REPORT_TIME=${rt} must be a time like 23:30 (24-hour clock), or off`);
  }
  if (s.minDecimalOdds <= 1 || s.maxDecimalOdds <= s.minDecimalOdds) fail('MIN_DECIMAL_ODDS / MAX_DECIMAL_ODDS are invalid');
  return s;
}

export const makeSettings = (overrides = {}) => ({ ...DEFAULTS, ...overrides });
