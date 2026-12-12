// Decides whether an opportunity may be bet on, places it on Betika and records the result.
import { beforeTax } from '../oddsMath.js';
import { dedupeKey, matchup, selection } from '../scanner.js';
import { betikaPick } from './odds.js';
import { botState } from '../dashboard.js';
import { playerAlreadyBet } from '../props.js';

// Statuses that may have taken money: these count toward the daily limits.
const LIVE_STATUSES = new Set(['placed', 'unknown']);

/** Betika: where to click for a pick (null if Betika has no comparable market). */
const betikaPickFor = (opp) => {
  if (!opp.betikaRef) return null;
  const pick = betikaPick(opp);
  return pick ? { parentMatchId: opp.betikaRef.parentMatchId, ...pick, ...(opp.inPlay ? { liveMatchId: opp.betikaRef.liveMatchId } : {}) } : null;
};

export class BetikaExecutor {
  /**
   * Works for any sportsbook: `book` is its key in the scan, `title` its name in the log, and
   * `pickFor(opp)` what its client's placeBet needs for that pick (null = market not supported).
   */
  constructor(settings, client, store, { log = console, notify = async () => {}, book = 'betika', title = 'Betika', pickFor = betikaPickFor } = {}) {
    Object.assign(this, { s: settings, client, store, log, notify, book, title, pickFor });
    this.halted = false;         // only for a stake mismatch: scanning continues, betting stops
    this.consecutiveErrors = 0;
    this.pausedUntil = 0;        // after repeated errors, betting pauses briefly, then resumes
    this.isStopped = () => !!botState.stopped; // "stop" on the dashboard or Telegram: no bets of its own until "start"
  }

  get pauseMs() { return (this.s.betikaErrorPauseMinutes ?? 15) * 60_000; }

  /** Returns a reason string if the bet must be skipped, else null. */
  check(opp, stake) {
    if (this.isStopped()) return 'stopped_by_you';
    if (this.halted) return 'halted';
    if (Date.now() < this.pausedUntil) return 'paused_after_errors';
    if (opp.book !== this.book) return 'not_this_book';
    if (!this.pickFor(opp)) return 'unsupported_market';
    if (this.store.hasBet(dedupeKey(opp))) return 'already_bet';
    if (playerAlreadyBet(this.store.data.bets, opp)) return 'player_already_bet'; // one prop per player per game
    if (stake < this.s.betikaMinStake) return 'stake_too_small';
    // a recent balance (Betika's own reading, or its "usable balance" in a rejection) below the stake:
    // don't open the bet slip for a bet Betika will refuse. Trusted for 20 minutes, so a deposit shows up soon.
    const bal = this.store.data.balance;
    if (this.s.betikaLive && !opp.dryRunOnly && bal?.amount != null && Date.now() - new Date(bal.at) < 20 * 60_000 && bal.amount < stake) {
      return 'insufficient_balance';
    }
    // daily stop-loss: down DAILY_LOSS_LIMIT on today's settled bets - no more of the bot's own bets until midnight
    // (hedges of open bets still go ahead: they cut risk). Told once a day.
    if (this.s.dailyLossLimit > 0 && this.s.betikaLive && !opp.dryRunOnly) {
      const down = this.store.lossToday();
      if (down >= this.s.dailyLossLimit) {
        const day = new Date().toDateString();
        if (this.stopLossDay !== day) {
          this.stopLossDay = day;
          const msg = `${this.title}: daily stop-loss - down KES ${down} today (limit KES ${this.s.dailyLossLimit}, DAILY_LOSS_LIMIT). No more bets of the bot's own until midnight; auto-hedges still run.`;
          this.log.warn?.(msg);
          this.notify(msg).catch(() => {});
        }
        return 'daily_loss_limit';
      }
    }
    const today = this.store.liveBetsToday(LIVE_STATUSES);
    if (today.length >= this.s.betikaMaxBetsPerDay) return 'daily_bet_limit';
    if (today.reduce((a, b) => a + b.stake, 0) + stake > this.s.betikaDailyStakeLimit) return 'daily_stake_limit';
    return null;
  }

  /**
   * The Kelly stake for this account. The scan sizes each bet on BANKROLL; with KELLY_BANKROLL=balance (the default)
   * it is scaled to this account's real balance - Betika's / OdiBets' last reading, however old - so stakes grow and
   * shrink with the money that is there (BANKROLL only until a balance has been read). Capped at BETIKA_MAX_STAKE;
   * under the minimum it is raised to it with KELLY_ROUND_UP=true, else skipped (stake_too_small). 0 = no edge.
   */
  kellyStake(opp) {
    const bal = this.store.data.balance?.amount;
    const bank = this.s.kellyBankroll !== 'fixed' && bal != null && bal >= 0 ? bal : this.s.bankroll;
    let k = this.s.bankroll > 0 ? (opp.stake ?? 0) * (bank / this.s.bankroll) : 0;
    if (!(k > 0)) return 0;
    if (this.s.kellyRoundUp && k < this.s.betikaMinStake) k = this.s.betikaMinStake;
    return Math.floor(Math.min(k, this.s.betikaMaxStake));
  }

  async execute(opp) {
    // BETIKA_FIXED_STAKE: same stake on every bet (ignores the Kelly size and BETIKA_MAX_STAKE).
    const stake = this.s.betikaFixedStake > 0 ? Math.floor(this.s.betikaFixedStake) : this.kellyStake(opp);
    const skip = this.check(opp, stake);
    if (skip) {
      if (!['not_this_book', 'already_bet', 'stopped_by_you'].includes(skip)) this.log.info?.(`${this.book}: skip ${selection(opp)} (${skip})`);
      return { status: 'skipped', reason: skip };
    }
    // Lowest after-tax price that still clears MIN_EV, and the posted price that gives it.
    // Lowest real price giving MIN_EV: pWin x odds + pPush - 1 >= MIN_EV (pPush = refund chance, Draw No Bet).
    // in play the stricter LIVE_MIN_EV applies here too, not just in the scan
    const minEv = opp.minEv ?? (opp.inPlay ? Math.max(this.s.liveMinEv ?? 0, this.s.minEv) : this.s.minEv);
    const minEffective = (1 + minEv - (opp.pushProb ?? 0)) / opp.fairProb;
    const minOdds = Math.max(beforeTax(minEffective, opp.winningsTax ?? 0), opp.minOddsFloor ?? this.s.minDecimalOdds);
    const round3 = (x) => Math.ceil(x * 1000) / 1000;
    if (!Number.isFinite(minOdds) || !Number.isFinite(minEffective) || !Number.isFinite(opp.fairProb)) {
      this.log.error?.(`${this.book}: refusing ${selection(opp)} - price floor is not a number (check MIN_EV / tax settings)`);
      return { status: 'skipped', reason: 'bad_settings' };
    }
    if (opp.inPlay && !opp.betikaRef?.liveMatchId) return { status: 'skipped', reason: 'no_live_match' };
    // strategy guard: a strategy whose picks show no edge bets as dry runs until it recovers
    const paused = this.pausedStrategy?.(opp) ?? null;
    if (paused && this.s.betikaLive) this.log.info?.(`${this.book}: ${selection(opp)} - strategy paused (${paused}), dry run`);
    const bet = {
      ...this.pickFor(opp),
      minOdds: round3(minOdds), minEffectiveOdds: round3(minEffective),
      // in-play bets are real only when LIVE_BETS_LIVE is also on (dry run otherwise)
      stake, live: this.s.betikaLive && (!opp.inPlay || this.s.liveBetsLive) && !opp.dryRunOnly && !paused,
    };

    let result;
    const t0 = Date.now();
    try {
      result = await this.client.placeBet(bet);
      this.consecutiveErrors = 0;
    } catch (e) {
      result = { status: 'error', message: e.message };
      // A crashed or stuck browser is the usual cause: start a fresh one for the next bet.
      await this.client.close?.().catch(() => {});
      if (++this.consecutiveErrors >= 3) {
        this.consecutiveErrors = 0;
        this.pausedUntil = Date.now() + this.pauseMs;
        const mins = Math.round(this.pauseMs / 60_000);
        this.log.warn?.(`betika: 3 errors in a row - pausing bets for ${mins} min, then resuming`);
        this.notify(`Betika bot: 3 errors in a row, betting paused ${mins} min (last: ${e.message})`).catch(() => {});
      }
    }

    // Betika told us the balance: remember it (and skip unaffordable bets for a while)
    const usable = /usable balance\s*(?:KES|Ksh)?\s*([\d,]+(?:\.\d+)?)/i.exec(result.message ?? '');
    if (usable) this.store.data.balance = { amount: Number(usable[1].replace(/,/g, '')), at: new Date().toISOString() };
    else if (result.balanceAfter != null) this.store.data.balance = { amount: result.balanceAfter, at: new Date().toISOString() };

    this.store.recordBet({
      key: dedupeKey(opp), at: new Date().toISOString(), matchup: matchup(opp),
      selection: selection(opp), stake, minOdds: bet.minOdds, expectedOdds: opp.decimal,
      fairProb: opp.fairProb, ev: opp.ev, live: bet.live, ...(opp.inPlay ? { inPlay: true } : {}),
      ...(opp.model?.kind ? { model: opp.model.kind } : {}), ...(opp.steam ? { steam: opp.steam.move } : {}),
      ...(opp.model?.kind === 'inplay-model' ? { modelState: { minute: opp.model.minute, score: opp.model.score } } : {}),
      placeMs: Date.now() - t0, ...(paused ? { strategyPaused: paused } : {}),
      // the exact Betika button, so a hedge command can find the other side later
      ...(this.book === 'betika' && bet.parentMatchId ? { betika: { sport: opp.betikaRef?.sport ?? null, parentMatchId: bet.parentMatchId, market: bet.market, label: bet.label } } : {}),
      ...(opp.model?.late ? { late: true } : {}), ...(opp.propKind ? { propKind: opp.propKind } : {}), ...(opp.opener ? { opener: true } : {}),
      ...(opp.inPlay ? { lineAge: opp.lineAgeSeconds, liveScore: opp.betikaRef?.score ?? null, liveClock: opp.betikaRef?.clock ?? null } : {}), ...result,
      // what settlement needs: the game and the exact pick
      grade: { sport: opp.sport, eventId: opp.eventId, commenceTime: opp.commenceTime ? new Date(opp.commenceTime).toISOString() : null,
        homeTeam: opp.homeTeam, awayTeam: opp.awayTeam, market: opp.market, outcome: opp.outcome, point: opp.point ?? null,
        description: opp.description ?? null, code: opp.code ?? null, winningsTax: opp.winningsTax ?? 0,
        ...(opp.playerId ? { playerId: opp.playerId } : {}),
        ...(opp.rule ? { rule: opp.rule } : {}) },
    });

    const ticket = result.betId ? ` ticket ${result.betId}` : '';
    const bal = result.balanceAfter != null ? ` | balance KES ${result.balanceAfter}` : '';
    const inPlay = opp.inPlay ? ` [LIVE ${opp.betikaRef.period ?? ''} ${opp.betikaRef.clock ?? ''} ${opp.betikaRef.score ?? ''}]`.replace(/\s+]/, ']') : '';
    const msg = `${this.title} ${result.status.toUpperCase()}${ticket}${inPlay}: ${selection(opp)} (${matchup(opp)}) `
      + `stake KES ${stake} @ ${result.odds ?? '?'} (min ${bet.minOdds})${bal}${result.message && result.status !== 'placed' ? ` - ${result.message}` : ''}`;
    this.log.info?.(msg);
    // Phone/Discord alerts only for outcomes that matter; price moves etc. retry quietly next scan.
    if (['placed', 'unknown', 'rejected', 'error', 'not_logged_in', 'insufficient_balance'].includes(result.status)) {
      await this.notify(msg);
    }
    // An unconfirmed click may have placed the bet. It's recorded as possibly placed, so this
    // match is never bet again and it counts toward the daily limits; other matches continue.
    if (result.status === 'unknown') {
      this.log.warn?.(`betika: no confirmation for ${selection(opp)} - treating it as possibly placed, check your bet history`);
      await this.notify(`Betika: check your bet history - no confirmation seen for ${selection(opp)} (${matchup(opp)}), KES ${stake}`).catch(() => {});
    }
    if (result.stakeMismatch) this.halt(`Betika confirmed stake KES ${result.confirmedStake}, expected ${stake} - check ticket ${result.betId}`);
    return result;
  }

  halt(reason) {
    this.halted = true;
    this.haltReason = reason;
    this.log.error?.(`betika: HALTED - ${reason}`);
    this.notify(`Betika bot halted: ${reason}`).catch(() => {});
  }
}

/**
 * Several Betika accounts on one scan: every pick goes to every account's executor at once (each
 * with its own login, stake, limits, bet log and guards). Results reported are the main account's;
 * the others log their own lines tagged with the account name.
 */
export class MultiExecutor {
  constructor(main, extra = [], log = console) {
    Object.assign(this, { main, extra, log });
  }

  get store() { return this.main.store; }
  get extraStores() { return this.extra.map((e) => e.store); }
  get pausedUntil() { return this.main.pausedUntil; }
  get halted() { return this.main.halted; }
  get haltReason() { return this.main.haltReason; }
  set pausedStrategy(f) { this.main.pausedStrategy = f; for (const e of this.extra) e.pausedStrategy = f; }

  check(opp, stake) { return this.main.check(opp, stake); }

  /** All accounts at the same time: each has its own browser and bet log, so they never wait for each other. */
  async execute(opp) {
    const [main, ...rest] = await Promise.allSettled([this.main, ...this.extra].map((ex) => ex.execute(opp)));
    rest.forEach((x, i) => { if (x.status === 'rejected') this.log.warn?.(`betika [${this.extra[i].s.account}]: ${x.reason?.message ?? x.reason}`); });
    if (main.status === 'rejected') throw main.reason;
    return main.value;
  }
}
