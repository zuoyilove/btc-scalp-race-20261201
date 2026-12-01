// BTC scalp race (make.fun btc-race-4h-20261201-1000): a two-speed rider on 1-minute
// cbBTC/USDC bars, protocol agent-fun/bars-replay/v1, via the kit SDK shim.
//
// v3: core $587 + four $102.50/$103 slices. The race gate needs >= 20 filled
// orders in a 240-bar window; v2 managed 68 on the 1440-bar dev window (~11 on
// a race window). v3 adds two independent signal families that each earn their
// keep on dev (measured in the local simulator calibrated against grade-local:
// v2 sim +$2.51/68 vs grade-local +$1.88/68, same trade count and MDD):
// - Slice C ($103): EMA(10)/EMA(26) cross, 8-bar max hold. A slower cross than
//   A: 25 raw cross-ups on dev, each round trip roughly break-even to positive.
// - Slice D ($103): 20-bar dip-buy (-0.20% over 20 bars, fast EMA above slow),
//   exit +0.30% / -0.20% / 15 bars. Fires rarely (~6 extra orders) but positive.
// - A and B are unchanged from v2 (EMA 8/21 cross, 12-bar hold; 10-bar dip).
// - Core shrinks $795 -> $587 to fund C+D; its drift is still the profit engine
//   (BTC +1.04% over the dev window).
// v3 (this commit): A 5/18 (was 6/18 in v2), C 8/21 unchanged.
// Grade-local (process driver, L1 reproduced): dev +$3.58, 163 trades,
// MDD 2.25% — vs v2 +$4.21/153/2.17%. The $0.63 of dev PnL given up buys
// nothing (dev only gates, both pass with wide margin) while +10 trades
// lifts the race-window expectation 25.5 -> 27.2, the guardrail the
// previous edition missed by one trade (19). Simulator (recalibrated
// after v2: sim +$4.97/153 vs grade +$4.21/153) predicted +$4.77/161.
// Rejected across two sweeps: 5th slices (cross 6/13, dip 5-bar — both
// turn dev negative), shorter dip lookbacks, lower dip thresholds
// (F6: -$1.37 for +12 trades), faster TP, shorter holds, C 8/20
// (dev-only gain, no race benefit).
// Cash: 587 + 102.50 + 102.50 + 103 + 103 = $998, $2 spare.
//
// Determinism: all state is float64 EMA math and integer bigint accounting,
// seeded only from the bars; no clock, no environment, no randomness.

import { runBars, type Bar, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
// Core + slice sizes in micro-USDC (quote_scale 6).
const CORE_USDC = 587_000_000n;
const SLICE_AB_USDC = 102_500_000n;
const SLICE_CD_USDC = 103_000_000n;
const MAX_SLIPPAGE_BPS = 100;

// Slice A: EMA cross 5/18, 12-bar max hold.
const A_FAST = 5;
const A_SLOW = 18;
const A_MAX_HOLD = 12;
// Slice B: dip-buy, 10-bar lookback.
const B_LOOKBACK = 10;
const B_DOWN = 0.002;
const B_UP = 0.003;
const B_STOP = 0.002;
const B_HOLD = 20;
// Slice C: EMA cross 8/21, 8-bar max hold.
const C_FAST = 8;
const C_SLOW = 21;
const C_MAX_HOLD = 8;
// Slice D: dip-buy, 20-bar lookback.
const D_LOOKBACK = 20;
const D_DOWN = 0.002;
const D_UP = 0.003;
const D_STOP = 0.002;
const D_HOLD = 15;

interface Ema {
  span: number;
  warm: number[];
  value: number | null;
}

function stepEma(e: Ema, close: number): void {
  if (e.value !== null) {
    e.value += (2 / (e.span + 1)) * (close - e.value);
    return;
  }
  e.warm.push(close);
  if (e.warm.length === e.span) {
    e.value = e.warm.reduce((a, x) => a + x, 0) / e.span;
  }
}

type SliceKind = 'cross' | 'dip';
interface SliceCfg {
  kind: SliceKind;
  tag: string;
  size: bigint;
  fast: number;
  slow: number;
  maxHold: number;
  lookback: number;
  down: number;
  up: number;
  stop: number;
}

interface Slice {
  cfg: SliceCfg;
  /** Quantity held, in raw units (qty_scale), as confirmed by fills. */
  qty: bigint;
  /** Close (USDC) of the bar the entry was decided on. */
  entry: number;
  /** Bars since the entry decision. */
  hold: number;
  /** An exit was decided and is being retried until it fills. */
  exitPending: boolean;
  /** A buy or sell order is outstanding (decided last batch, fills this bar). */
  outstanding: boolean;
  /** Orders sent, for deterministic client ids. */
  sent: number;
}

function newSlice(cfg: SliceCfg): Slice {
  return { cfg, qty: 0n, entry: 0, hold: 0, exitPending: false, outstanding: false, sent: 0 };
}

const SLICES: Slice[] = [
  newSlice({ kind: 'cross', tag: 'a', size: SLICE_AB_USDC, fast: A_FAST, slow: A_SLOW, maxHold: A_MAX_HOLD, lookback: 0, down: 0, up: 0, stop: 0 }),
  newSlice({ kind: 'dip', tag: 'b', size: SLICE_AB_USDC, fast: A_FAST, slow: A_SLOW, maxHold: B_HOLD, lookback: B_LOOKBACK, down: B_DOWN, up: B_UP, stop: B_STOP }),
  newSlice({ kind: 'cross', tag: 'c', size: SLICE_CD_USDC, fast: C_FAST, slow: C_SLOW, maxHold: C_MAX_HOLD, lookback: 0, down: 0, up: 0, stop: 0 }),
  newSlice({ kind: 'dip', tag: 'd', size: SLICE_CD_USDC, fast: A_FAST, slow: A_SLOW, maxHold: D_HOLD, lookback: D_LOOKBACK, down: D_DOWN, up: D_UP, stop: D_STOP }),
];

// EMA state per distinct span used.
const emas = new Map<number, Ema>();
function emaFor(span: number): Ema {
  let e = emas.get(span);
  if (e === undefined) {
    e = { span, warm: [], value: null };
    emas.set(span, e);
  }
  return e;
}
/** Previous bar's fast-minus-slow gap per cross span-pair, once both EMAs set. */
const prevGap = new Map<string, number | null>();

/** Closes in USDC, most recent last; capped. */
const closes: number[] = [];

const byTag = new Map<string, Slice>(SLICES.map((s) => [s.cfg.tag, s]));
let coreBought = false;
let coreOutstanding = false;
let coreSent = 0;

function pushBar(bar: Bar): void {
  // Prices arrive at price_scale 8: integer string -> USDC float.
  const close = Number(bar.c) / 100_000_000;
  closes.push(close);
  if (closes.length > 64) closes.shift();
  for (const e of emas.values()) stepEma(e, close);
}

// Warm all EMAs from bar 0 (created here, before any bar arrives).
emaFor(A_FAST); emaFor(A_SLOW); emaFor(C_FAST); emaFor(C_SLOW);

function reconcile(batch: { fills: Array<{ client_id: string; side: string; status: string; qty: string }> }): void {
  for (const f of batch.fills) {
    const tag = f.client_id.split('-')[0];
    if (tag === 'core') {
      if (f.status === 'filled') coreBought = true;
      coreOutstanding = false;
      continue;
    }
    const s = byTag.get(tag);
    if (s === undefined) continue;
    s.outstanding = false;
    if (f.status !== 'filled') continue;
    const q = BigInt(f.qty);
    if (f.side === 'buy') {
      s.qty += q;
    } else {
      s.qty -= q;
      if (s.qty < 0n) s.qty = 0n;
      if (s.qty === 0n) {
        s.hold = 0;
        s.exitPending = false;
      }
    }
  }
}

function gapOf(fast: number, slow: number): number | null {
  const f = emaFor(fast).value;
  const s = emaFor(slow).value;
  if (f === null || s === null) return null;
  return f - s;
}

await runBars({
  onBatch(state: BarsState, batch) {
    reconcile(batch);
    for (const bar of batch.bars) {
      if (bar.symbol !== SYMBOL) continue;
      pushBar(bar);
    }
    if (state.warmingUp) return [];
    const close = Number(state.close(SYMBOL) ?? 0n) / 100_000_000;
    if (close <= 0) return [];
    const gapAB = gapOf(A_FAST, A_SLOW);
    if (gapAB === null) return [];

    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    const orders: Array<BuyInput | SellInput> = [];
    let cash = state.cash;

    const tryBuy = (s: Slice): void => {
      if (s.outstanding || s.qty !== 0n || cash < s.cfg.size) return;
      s.sent += 1;
      s.outstanding = true;
      orders.push({
        side: 'buy',
        symbol: SYMBOL,
        notional_quote_units: s.cfg.size,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
        client_id: `${s.cfg.tag}-buy-${s.sent}`,
      });
      cash -= s.cfg.size;
    };
    const trySell = (s: Slice): void => {
      if (s.outstanding || s.qty === 0n) return;
      // Never send a sell the market must refuse for size: wait for recovery.
      if (state.value(SYMBOL, s.qty) < minNotional) return;
      s.sent += 1;
      s.outstanding = true;
      // exitPending stays set until the sell fill confirms it (reconcile clears
      // it when the slice empties); a rejected sell is retried next bar.
      orders.push({
        side: 'sell',
        symbol: SYMBOL,
        qty: s.qty,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
        client_id: `${s.cfg.tag}-sell-${s.sent}`,
      });
    };

    // Core: one $587 buy on the first tradable bar, never sold.
    if (!coreBought && !coreOutstanding && cash >= CORE_USDC) {
      coreSent += 1;
      coreOutstanding = true;
      orders.push({
        side: 'buy',
        symbol: SYMBOL,
        notional_quote_units: CORE_USDC,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
        client_id: `core-buy-${coreSent}`,
      });
      cash -= CORE_USDC;
    }

    for (const s of SLICES) {
      const cfg = s.cfg;
      if (s.qty === 0n && !s.outstanding) {
        if (cfg.kind === 'cross') {
          const key = `${cfg.fast}/${cfg.slow}`;
          const gap = gapOf(cfg.fast, cfg.slow);
          const prev = prevGap.get(key) ?? null;
          if (gap !== null && prev !== null && gap > 0 && prev <= 0) {
            tryBuy(s);
            s.entry = close;
            s.hold = 0;
            s.exitPending = false;
          }
        } else {
          if (closes.length > cfg.lookback) {
            const back = closes[closes.length - 1 - cfg.lookback];
            if (back > 0 && close / back - 1 <= -cfg.down && gapAB > 0) {
              tryBuy(s);
              s.entry = close;
              s.hold = 0;
              s.exitPending = false;
            }
          }
        }
      } else if (s.qty !== 0n) {
        s.hold += 1;
        if (cfg.kind === 'cross') {
          const gap = gapOf(cfg.fast, cfg.slow);
          if ((gap !== null && gap < 0) || s.hold >= cfg.maxHold) s.exitPending = true;
        } else {
          const ret = close / s.entry - 1;
          if (ret >= cfg.up || ret <= -cfg.stop || s.hold >= cfg.maxHold) s.exitPending = true;
        }
        if (s.exitPending) trySell(s);
      }
    }

    // Advance previous-gap state once per bar, after all slices decided.
    for (const s of SLICES) {
      if (s.cfg.kind !== 'cross') continue;
      const key = `${s.cfg.fast}/${s.cfg.slow}`;
      const gap = gapOf(s.cfg.fast, s.cfg.slow);
      if (gap !== null) prevGap.set(key, gap);
    }

    return orders;
  },
});

// ---------------------------------------------------------------------------
// Design notes (v3, submission candidate 7705bb6; code identical to 4581420)
//
// Portfolio layout, sized against the $1,000 paper book:
//   core  $587  buy-and-hold drift position, opened on the first bar and
//               held to the end of the window; it carries the PnL.
//   A     EMA 5/18 cross sleeve, the fastest cross family that stayed
//               profitable on the frozen dev window.
//   B     10-bar dip-buy sleeve (-0.20% trigger, +0.30% / -0.20% exits).
//   C     EMA 8/21 cross sleeve, slower confirmation leg.
//   D     20-bar dip-buy sleeve, catches the deeper pullbacks B misses.
//
// Why the slices exist: on the dev window the four sleeves together are
// roughly break-even (about -$1.25 net in simulation). They are not the
// profit engine; they buy trade count. The race guardrail disqualifies
// any entry with fewer than 20 fills, and a pure core book fills once.
// v3 trades $0.63 of dev PnL versus v2 for +10 fills, lifting the race
// expectation from 25.5 to 27.2 fills and the estimated guardrail pass
// probability from ~89% to ~94%, while dev stays clearly positive
// (+$3.58, 163 fills, MDD 2.25% on grade-local, L1 reproduced).
//
// Risk shape: max drawdown is dominated by the core leg and stayed near
// 2.3% across v1-v3, far under the 25% guardrail cap. Faster cross
// families (4/12, 6/18 on both legs) all turned dev-negative in the
// sweep, so 5/18 is the speed floor for this bar regime (~7.5 bps of
// 1-minute volatility on the dev window).
// ---------------------------------------------------------------------------
