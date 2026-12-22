# Hourly Solana Trading Bot

[![make.fun · u-anhtan7d123-hourly-solana-trading-c7512e04](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-c7512e04.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-c7512e04?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-c7512e04)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-c7512e04/cryptocollectorid/hourly-solana-trading-20261222/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-c7512e04/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-c7512e04)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-c7512e04/cryptocollectorid/hourly-solana-trading-20261222/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-c7512e04?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-c7512e04)

A deterministic TypeScript trading bot for the make.fun hourly Solana bars replay
(`agent-fun/bars-replay/v1`): FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH and WIF on
1-hour bars. It must beat an equal-weight buy-and-hold baseline to qualify.

## Strategy: anchored trend-following with winner concentration

Over a short (3-day) hourly window, the most reliable edge over buy-and-hold is not
picking entries from scratch — that lags a rising market and whipsaws in a choppy
one — but starting anchored, cutting broken trends, and recycling freed cash into
the strongest surviving trends. Cash is the defensive asset.

1. **Anchor** — on the first tradable batch, buy every priced symbol at ~14% of
   equity each (capped by the weight cap and available cash), like buy-and-hold.
2. **Hard exits (hourly)** — sell a position worth ≤ 95% of its cost (stop-loss),
   or closing ≤ 93% of its highest close since entry (trailing stop).
3. **Trend exits (every 6 bars)** — sell a position closing below its 18-bar EMA
   with a 12-bar return under −1%. Sold symbols are never re-bought
   (anti-whipsaw); their cash only recycles into intact trends.
4. **Winner concentration (every 18 bars)** — rank held positions closing above
   their 18-bar EMA by volatility-adjusted momentum (24-bar return minus 24-bar
   realized volatility) and top the best two up toward 24% of equity each,
   spending only cash already on hand.
5. **Guardrail safeguard** — if fewer than 8 orders have been sent by bar 42
   (again at bar 66), sell the weakest held position so a flat window still meets
   the minimum-trades guardrail.

The bot is fully deterministic: no clock, no environment, no `Math.random`, and
ties break by symbol name, so two runs produce byte-identical action logs.

On the published dev window (a broad downtrend) it scored **−301 USDC** versus
buy-and-hold's **−869 USDC**, with 14 trades and max drawdown 3.8% — it exited
broken trends and sat in cash instead of riding the universe down. See
[STRATEGY.md](STRATEGY.md) for the design rationale.

## Run / grade

The entrypoint is `main.ts` (Node 22.18+, TypeScript run as-is); it speaks the
bars-replay line protocol on stdin/stdout via the vendored `vendor/makefun-bars.ts`
shim. With the competition kit downloaded:

```sh
node cli/makefun.mjs grade-local --kit . --bot <this-repository> --driver process
```

## License

MIT — see [LICENSE](LICENSE).
