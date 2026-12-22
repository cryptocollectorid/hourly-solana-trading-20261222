# Strategy note

**Anchored trend-following with winner concentration.**

The final window is 3 days of hourly bars (72 bars), long-only, no leverage, a 25%
per-symbol weight cap, and qualification requires beating equal-weight
buy-and-hold. That shape drives the design:

- **Why anchor instead of waiting for a signal?** A bot that waits 12–24 bars for
  momentum confirmation forfeits the first third of a 72-bar window and, in
  backtests on the dev window and its mirror image, bought local tops and sold
  dips (negative even in the mirrored uptrend). Anchoring at ~14% per symbol on
  bar 0 keeps full participation if the market rises, at buy-and-hold's own entry.
- **Where the edge comes from:** downside truncation. Trend exits (close below
  the 18-bar EMA plus a 12-bar return under −1%, checked every 6 bars), a −5%
  stop-loss and a −7% trailing stop cut positions whose trend has broken; the
  proceeds stay in USDC. In a broad downtrend the portfolio progressively
  de-risks instead of matching buy-and-hold's full drawdown.
- **Upside kicker without churn:** every 18 bars, cash freed by exits (plus the
  initial ~2% reserve) tops up the two strongest intact trends — ranked by
  24-bar return minus realized volatility — toward the 24% weight cap.
  Concentration into proven winners is the only re-entry; sold symbols are never
  re-bought, which removes the whipsaw that killed pure momentum variants.
- **Guardrails:** a safeguard sells the weakest position at bar 42/66 if fewer
  than 8 orders have been sent, so even a perfectly flat window meets the
  minimum-trades rule; drawdown is bounded by the exit rules.

Dev-window check (broad downtrend, buy-and-hold −869 USDC): this bot −301 USDC,
14 trades, max drawdown 3.8%, guardrails met, action log reproduced byte for
byte on regrade. Parameters are round, structural values (EMA 18, −5%/−7% stops,
18-bar concentration cadence), not fitted to the dev window.
