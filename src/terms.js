// The short forms and terms on the dashboard, in plain words, for Jarvis: its built-in answers ("what does BTTS
// mean?") and the AI's instructions both use this list. [match, name, meaning].
export const TERMS = [
  [/\broi\b|return on investment/, 'ROI (return on investment)', 'Profit divided by the total staked. +3% ROI means KES 3 profit for every KES 100 bet.'],
  [/\bkes\b|\bksh\b|shillings?/, 'KES (Kenyan shillings)', 'The currency of every stake, payout and balance on the dashboard.'],
  [/\bp\s*\/\s*l\b|\bpnl\b|profit and loss/, 'P/L (profit and loss)', 'What the bets made or lost: winnings minus stakes.'],
  [/\bbtts\b|both teams to score/, 'BTTS (both teams to score)', 'A soccer bet that both teams score at least once (BTTS Yes), or that at least one does not (BTTS No).'],
  [/\b1x2\b|three.?way/, '1X2 (match result)', 'Soccer result market: 1 = home team wins, X = draw, 2 = away team wins.'],
  [/\bdc\b|double chance|\b1x\b|\bx2\b|\bx\s*\/\s*2\b|\b12\b(?= market| bet)/, 'DC (double chance)', 'Two of the three results in one bet: 1X (home or draw), X2 (draw or away), 12 (either team wins). Safer, so lower odds.'],
  [/\bdnb\b|draw no bet/, 'DNB (draw no bet)', 'Back a team to win; if it ends a draw the stake comes back.'],
  [/\bo\s*\/\s*u\b|over\s*\/\s*under|\btotals?\b(?! goals)/, 'O/U (over/under, totals)', 'A bet on the combined score being over or under a line, e.g. Over 142.5 points.'],
  [/\bh2h\b|head to head|moneyline|\bml\b|\bwinner\b/, 'H2H / winner / moneyline', 'Which team wins the game (in basketball, overtime included).'],
  [/spread|handicap|\bah\b/, 'Spread / handicap', 'A team gets a head start or a deficit in points or goals; the bet is on the adjusted result.'],
  [/\bht\b|half.?time/, 'HT (half-time)', 'The score at half-time; 1st-half markets are settled on it.'],
  [/\bft\b|full.?time/, 'FT (full-time)', 'The final score at the end of normal time (soccer) or of the game.'],
  [/\bq[1-4]\b|quarter/, 'Q1-Q4 (quarters)', 'Basketball is played in four quarters (12 minutes each in the NBA, 10 elsewhere); quarter markets settle on that quarter alone.'],
  [/\bot\b|overtime/, 'OT (overtime)', 'Extra time when a basketball game is level; winner and totals bets include it unless they say otherwise.'],
  [/\bwht\b|withholding/, 'WHT (withholding tax)', "The tax Betika keeps from winnings before paying them; the bot counts it in every EV."],
  [/excise/, 'Excise duty', 'A tax on the stake in Kenya; Betika takes it from what you bet.'],
  [/\bvoid\b|\bpush\b|refund/, 'Void / push', 'The bet is cancelled and the stake returned - no win, no loss.'],
  [/possible win|payout/, 'Possible win / payout', 'What Betika pays if the bet wins: stake x odds, minus withholding tax.'],
  [/\barbs?\b|arbitrage|\bmargin\b/, 'Arbitrage (arb)', 'Prices at different bookmakers that, backed together in the right amounts, pay out whichever side wins. The margin is the guaranteed % on the total staked. Shown only - never placed by the bot.'],
  [/\bhedg|\block(ed)?\b|cut.?loss/, 'Hedge (lock / cut)', 'A bet on the other side of a running bet. LOCK: the two together guarantee a profit. CUT: they guarantee a smaller loss than losing the first bet.'],
  [/\bmiddle\b|both sides/, 'Middle / both sides', 'Bets on both sides of one market at different prices; if the prices moved enough, both can win or the pair locks a profit.'],
  [/\bstake\b/, 'Stake', 'The amount put on a bet.'],
  [/\bodds\b|decimal odds/, 'Odds (decimal)', 'What a winning bet pays per shilling staked, stake included: KES 100 at 2.50 returns KES 250.'],
  [/\bnba\b|\bncaab?\b|euroleague|\bwnba\b|\bnbl\b/, 'Leagues', 'NBA = US pro basketball; NCAAB = US college basketball; EuroLeague = top European basketball; WNBA = US women\'s; NBL = Australia\'s league.'],
  [/\bsrl\b|simulated/, 'SRL (Simulated Reality League)', 'Computer-simulated "games" some bookmakers list; not real matches, and the bot ignores them.'],
  [/unconfirmed|being processed/, 'Unconfirmed', 'Betika answered "being processed" without a ticket. The bot looks the bet up in My Bets (within minutes) and then shows its ticket, or marks it never placed.'],
  [/\bpaused\b/, 'Paused (strategy)', 'A strategy showing no edge on its recent picks bets as dry runs only until it recovers.'],
  [/stop.?loss/, 'Stop-loss', "Once today's settled bets are down DAILY_LOSS_LIMIT, the bot places none of its own bets until midnight; hedges still run."],
  [/\bsharp\b|pinnacle/, 'Sharp / Pinnacle', 'Pinnacle is the sharpest bookmaker: its prices, with the margin removed, are the best estimate of the true chances.'],
];

/** One line per term, for the AI's instructions. */
export const termsForAi = () => TERMS.map(([, name, meaning]) => `${name}: ${meaning}`).join('\n');
