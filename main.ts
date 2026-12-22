// Hourly Solana trading bot: anchored trend-following with winner concentration.
//
// Idea: over a short (3-day) hourly window the biggest, most reliable edge over an
// equal-weight buy-and-hold is not picking entries from scratch (that lags a rising
// market and whipsaws in a choppy one) but (a) starting anchored like buy-and-hold,
// (b) cutting positions whose trend has clearly broken, and (c) recycling the freed
// cash into the strongest surviving trends. Cash is the defensive asset: in a broad
// downtrend the bot progressively exits and sits in USDC instead of riding the
// universe down.
//
// Rules (all deterministic: no clock, no environment, no Math.random; ties break by
// symbol name, so two runs produce byte-identical action logs):
//   1. Anchor: on the first tradable batch, buy every priced symbol at ~14% of
//      equity each (capped by the weight cap and by available cash).
//   2. Hard exits, checked hourly: sell a position worth <= 95% of its cost
//      (stop-loss), or whose close is <= 93% of its highest close since entry
//      (trailing stop).
//   3. Trend exits, checked every 6 bars once 12 bars of history exist: sell a
//      position closing below its 18-bar EMA with a 12-bar return under -1%.
//      Sold symbols are never re-bought (anti-whipsaw); their cash is recycled
//      only into positions that are still trending.
//   4. Winner concentration, every 18 bars: rank held positions that close above
//      their 18-bar EMA by volatility-adjusted momentum (24-bar return minus
//      24-bar realized volatility) and top the best two up toward 24% of equity
//      each (never past the weight cap), spending only cash already on hand.
//   5. Guardrail safeguard: if fewer than 8 orders have been sent by bar 42 (and
//      again by bar 66), sell the weakest held position, so a flat window still
//      meets the minimum-trades guardrail.
//
// Orders fill at the next bar's open. Anchor buys and exits use a wide slippage
// bound so they actually fill; concentration top-ups use 500 bps so they never
// chase a spike.

import { BPS, runBars, type OrderInput } from './vendor/makefun-bars.ts';

const ANCHOR_WEIGHT_BPS = 1400n; // 14% of equity per symbol at the anchor
const TOPUP_TARGET_BPS = 2400n; // concentrate winners toward 24% of equity
const TOPUP_COUNT = 2;
const TOPUP_EVERY = 18; // bars between concentration rounds
const TREND_CHECK_EVERY = 6;
const EMA_SPAN = 18;
const TREND_LOOKBACK = 12;
const TREND_EXIT_RETURN = -0.01; // 12-bar return below -1% plus below-EMA = broken
const STOP_LOSS = 0.95; // exit at -5% versus cost
const TRAILING_STOP = 0.93; // exit -7% below the highest close since entry
const MOMENTUM_LOOKBACK = 24;
const MIN_ORDERS = 8;
const WIDE_SLIPPAGE_BPS = 10_000;
const TOPUP_SLIPPAGE_BPS = 500;
// Anchor spends at most 98% of cash, leaving a small buffer for fees/slippage.
const ANCHOR_CASH_NUM = 98n;
const ANCHOR_CASH_DEN = 100n;
// Top-ups smaller than 1% of equity are dust and not worth the fee.
const TOPUP_MIN_NEED_DIVISOR = 100n;
// Bars (since anchor) at which the minimum-trades safeguard is checked.
const SAFEGUARD_BARS: readonly number[] = [42, 66];

interface Series {
  closes: number[];
  ema: number;
  peakClose: number; // highest close since the position was (re)opened
}

const series = new Map<string, Series>();
let anchorSeq = -1; // seq of the first tradable batch; bar offsets count from here
let ordersSent = 0;

function pushClose(symbol: string, close: number): Series {
  // Guardrail: a malformed bar (non-finite or non-positive close) must not
  // poison the EMA/peak state; ignore it and keep the last valid series.
  if (!Number.isFinite(close) || close <= 0) {
    return series.get(symbol) ?? { closes: [], ema: 0, peakClose: 0 };
  }
  let s = series.get(symbol);
  if (s === undefined) {
    s = { closes: [], ema: close, peakClose: close };
    series.set(symbol, s);
  }
  const alpha = 2 / (EMA_SPAN + 1);
  s.ema = s.closes.length === 0 ? close : alpha * close + (1 - alpha) * s.ema;
  s.closes.push(close);
  if (close > s.peakClose) s.peakClose = close;
  return s;
}

/** Return over the last `lookback` bars, or null without enough history. */
function trailingReturn(s: Series, lookback: number): number | null {
  const n = s.closes.length;
  if (n <= lookback) return null;
  return s.closes[n - 1] / s.closes[n - 1 - lookback] - 1;
}

/** 24-bar return minus 24-bar realized volatility (hourly log-return RMS, scaled). */
function momentumScore(s: Series): number | null {
  const ret = trailingReturn(s, MOMENTUM_LOOKBACK);
  if (ret === null) return null;
  const n = s.closes.length;
  let sumSq = 0;
  for (let i = n - MOMENTUM_LOOKBACK; i < n; i++) {
    const r = Math.log(s.closes[i] / s.closes[i - 1]);
    sumSq += r * r;
  }
  const vol = Math.sqrt(sumSq / MOMENTUM_LOOKBACK) * Math.sqrt(MOMENTUM_LOOKBACK);
  return ret - vol;
}

await runBars({
  onBatch(state, batch) {
    // Track every symbol's closes (warm-up bars included: they are free history).
    for (const { symbol } of state.hello.symbols) {
      const bar = batch.bars.find((b) => b.symbol === symbol);
      if (bar !== undefined) pushClose(symbol, Number(BigInt(bar.c)));
    }
    if (state.warmingUp) return [];

    const { caps, fees } = state.hello;
    const minNotional = BigInt(fees.min_notional_quote_units);
    const weightCap = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
    const orders: OrderInput[] = [];
    const selling = new Set<string>();

    // 1. Anchor: equal-weight entry across the priced universe.
    if (anchorSeq < 0) {
      const priced = state.hello.symbols
        .map((s) => s.symbol)
        .filter((symbol) => state.close(symbol) !== null);
      if (priced.length === 0) return [];
      anchorSeq = batch.seq;
      let slice = (ANCHOR_WEIGHT_BPS * state.equity) / BPS;
      const evenShare = (state.cash * ANCHOR_CASH_NUM) / (ANCHOR_CASH_DEN * BigInt(priced.length));
      if (evenShare < slice) slice = evenShare;
      if (weightCap < slice) slice = weightCap;
      if (slice >= minNotional && slice > 0n) {
        for (const symbol of priced.slice(0, caps.max_orders_per_bar)) {
          orders.push({ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: WIDE_SLIPPAGE_BPS });
          const s = series.get(symbol);
          if (s !== undefined) s.peakClose = s.closes[s.closes.length - 1];
        }
      }
      ordersSent += orders.length;
      return orders;
    }

    const t = batch.seq - anchorSeq; // bars since the anchor batch

    // 2 + 3. Exits: hourly stop/trailing, 6-barly trend break.
    for (const [symbol, held] of state.positions) {
      const s = series.get(symbol);
      if (s === undefined || s.closes.length === 0) continue;
      const close = s.closes[s.closes.length - 1];
      const value = state.value(symbol, held.qty);
      const stopHit = Number(value) <= Number(held.cost) * STOP_LOSS;
      const trailHit = close <= s.peakClose * TRAILING_STOP;
      let trendHit = false;
      if (t >= TREND_LOOKBACK && t % TREND_CHECK_EVERY === 0) {
        const ret = trailingReturn(s, TREND_LOOKBACK);
        trendHit = close < s.ema && ret !== null && ret < TREND_EXIT_RETURN;
      }
      if (stopHit || trailHit || trendHit) {
        orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: WIDE_SLIPPAGE_BPS });
        selling.add(symbol);
      }
    }

    // 4. Winner concentration from cash already on hand (sell proceeds land next bar).
    if (t > 0 && t % TOPUP_EVERY === 0) {
      const candidates: { symbol: string; score: number }[] = [];
      for (const symbol of state.positions.keys()) {
        if (selling.has(symbol)) continue;
        const s = series.get(symbol);
        if (s === undefined || s.closes.length === 0) continue;
        const close = s.closes[s.closes.length - 1];
        if (close <= s.ema) continue; // only concentrate into intact trends
        const score = momentumScore(s);
        if (score !== null) candidates.push({ symbol, score });
      }
      candidates.sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));
      let target = (TOPUP_TARGET_BPS * state.equity) / BPS;
      if (weightCap < target) target = weightCap;
      let budget = state.cash;
      for (const { symbol } of candidates.slice(0, TOPUP_COUNT)) {
        if (orders.length >= caps.max_orders_per_bar) break;
        const held = state.positions.get(symbol)!;
        const need = target - state.value(symbol, held.qty);
        if (need <= state.equity / TOPUP_MIN_NEED_DIVISOR || budget <= 0n) continue; // skip dust top-ups
        const amount = need < budget ? need : budget;
        if (amount < minNotional) continue;
        orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: TOPUP_SLIPPAGE_BPS });
        budget -= amount;
      }
    }

    // 5. Minimum-trades safeguard for a flat window with no natural exits.
    if (SAFEGUARD_BARS.includes(t) && ordersSent + orders.length < MIN_ORDERS) {
      let weakest: string | null = null;
      let weakestRet = Infinity;
      for (const symbol of state.positions.keys()) {
        if (selling.has(symbol)) continue;
        const s = series.get(symbol);
        const ret = s === undefined ? null : trailingReturn(s, MOMENTUM_LOOKBACK);
        const r = ret ?? 0;
        if (r < weakestRet || (r === weakestRet && (weakest === null || symbol < weakest))) {
          weakest = symbol;
          weakestRet = r;
        }
      }
      if (weakest !== null && orders.length < caps.max_orders_per_bar) {
        orders.push({ side: 'sell', symbol: weakest, qty: state.positions.get(weakest)!.qty, max_slippage_bps: WIDE_SLIPPAGE_BPS });
      }
    }

    ordersSent += orders.length;
    return orders.slice(0, caps.max_orders_per_bar);
  },
});
