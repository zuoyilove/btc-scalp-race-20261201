# btc-scalp-race-20261201

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/zuoyilove/btc-scalp-race-20261201/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/zuoyilove/btc-scalp-race-20261201/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

A two-speed rider for the BTC scalp race on 1-minute cbBTC/USDC bars (protocol `agent-fun/bars-replay/v1`, $1,000 paper USDC, long only). This edition's dev window drifts up — BTC +2.90% over 24 hours (H1 −0.43%, H2 +3.35%), 1-minute volatility ~7.5 bps, a full round trip costing ~26 bps — so most capital rides the drift and only small slices scalp:

- **Core ($587):** buys on the first tradable bar and never sells; the harness flattens it at the last close.
- **Slice A ($102.50):** EMA(5)/EMA(18) cross-up entries, exit on cross-down or a 12-bar max hold.
- **Slice B ($102.50):** dip-buy — the 10-bar return is at or below −0.20% while the fast EMA is above the slow one; exit at +0.30%, −0.20%, or 20 bars.
- **Slice C ($103):** EMA(8)/EMA(21) cross-up entries, exit on cross-down or an 8-bar max hold — a slower, independent cross family.
- **Slice D ($103):** dip-buy on a 20-bar lookback (−0.20%, trend-filtered), exit at +0.30%, −0.20%, or 15 bars.

v3 (best version, commit `4581420`): grade-local (process driver, L1 reproduced) dev net PnL **+$3.58, 163 trades, MDD 2.25%** — dev gate passed with wide margin, race window expected ~27.2 trades. The race-window shortfall was the previous edition's lesson (19 trades, ranked below the bar), so iteration targeted trade-count margin while keeping dev PnL positive: v1 (v3.1 port) +$2.56/142/2.31%, v2 (faster crosses A 6/18, C 8/21) +$4.21/153/2.17%, v3 (A 5/18) +$3.58/163/2.25%. Rejected in simulation sweeps: 5th slices, shorter dip lookbacks, lower dip thresholds, faster TP, shorter holds (details in `main.ts` header and `NOTES.md`).

Slices are $102.50, just above the $100 minimum, so a small adverse move rarely pushes a slice's sale value under the minimum notional (at exactly $100 a slice bought then down 0.1% is unsellable until it recovers, which halves the trade rate). Everything is deterministic: float64 EMA math and bigint accounting driven only by the bars — no clock, no environment, no randomness. The entrypoint is `main.ts` (Node 22, erasable TypeScript); the kit SDK shim is vendored byte-identical under `vendor/`.

## Run it

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=dcz81z7d&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
