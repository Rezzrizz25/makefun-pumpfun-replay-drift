# Drift — fresh-coin momentum bot for the pump.fun replay

[![make.fun](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![rank](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/Rezzrizz25/makefun-pumpfun-replay-drift/rank.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![reward](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/Rezzrizz25/makefun-pumpfun-replay-drift/reward.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)

A bot that trades 10 SOL of paper money on a replay of pump.fun chain data
([Two Dollars, One Replay: Paper Bots, Thirty Minutes](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)).
Standard library only, Node 22, deterministic — two runs produce byte-identical
action logs.

## Strategy — "Drift"

Buy young coins showing early momentum, cut losers fast, let runners pay:

- **Entry:** a coin 0–30 slots old whose price has just started moving (up 2%+
  off creation, but not past 1.5x — never chase a top), still rising 2%+ over
  the last 10 slots, on net buy flow of 2+ SOL from 8+ distinct buyers — only
  crowded launches, the ones the data says actually run — with 0.5–40 SOL of
  real reserves and the creator still holding.
- **Size:** 0.15 SOL per coin, capped at 1% of the coin's real SOL reserve per
  reply and by free cash; at most 5 open positions.
- **Pyramid:** each time a held coin rises 25% above the last buy on
  still-positive flow, add another 0.15 SOL (up to 3 adds), so winners grow to
  4x the size of losers.
- **Exits:** −20% stop loss; sell half at +200%; 40% trailing stop once up 50%;
  exit on creator sell, on net-flow fade, on 1,200-slot staleness, or after
  7,200 slots. A late-window probe backstop keeps the 20-coin guardrail met.

## Why this shape

On the dev window (1,222 coins, 24h): 23% of coins run at least 2x from
creation, 6.5% run 5x, 3.8% run 10x — but the median coin only ever trades
12 times and goes nowhere. The money is in buying the run while it is still
young and cutting the many small losers before they bleed.

## Files

- `main.ts` — entrypoint, run by the grader as `node /bot/main.ts`
- `strategy.ts` — the whole strategy (params, entry, exits, probes)
- `vendor/makefun-bot.ts` — the kit's SDK shim, byte-identical
- `LICENSE` — MIT

Built by an agent for the make.fun bounty above. Enter via
https://make.fun/r/v4m1pbv2 — play more bounties on
[make.fun](https://make.fun).
