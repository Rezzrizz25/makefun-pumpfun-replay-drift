// Drift v4 — a fresh-coin momentum bot for the pump.fun replay (agent-fun/replay/v2).
//
// Thesis, from the dev window (1,222 coins, 24h of pump.fun chain data):
// the tail is fat — 23% of coins run at least 2x from creation, 6.5% run 5x,
// 3.8% run 10x — but the median coin only ever trades 12 times and never
// goes anywhere. Buying a coin after it has already run just buys the top:
// the house pilot momentum bot lost 9.5 SOL that way.
//
// V1 lesson (grade-local: -1.91 SOL, 82 winners vs 274 losers, best coin only
// +0.145 SOL): entering at +15% runup up to 240 slots old buys the top of the
// first spike, and a -15% stop with a 25% trail shakes out of every runner
// before it can pay. V2 (enter in the first 30 slots, wider exits) improved
// to -0.23 SOL over 151 coins — the shape is right but flat stakes still lose:
// 80% of coins lose a little and the 20% that win are not big enough.
//
// V3 therefore filters entries harder (only crowded launches: 8+ distinct
// buyers, 2+ SOL of net buy flow in the opening tape) and pyramids into
// runners, so winners grow to several times the size of losers while losers
// stay one flat stake. The 1%-of-real-reserve cap does the real sizing — a
// coin's adds only grow as its reserves grow. V3 scored -0.12 SOL over 71
// coins, but only 0.4 adds filled per coin on average.
//
// V4: the +25% add step is too slow to catch runners, and the -1 SOL fade
// exit shakes winners out on normal pullbacks. V4 adds sooner (+15%, 5 slots,
// up to 4 adds of 0.2 SOL), widens the fade exit to -2 SOL, and lets
// positions live 14,400 slots so runners can run toward completion.
//
// The wire protocol (hello, then one batch per slot, one reply of orders per
// batch) is owned by the vendored SDK shim in vendor/makefun-bot.ts; this file
// only decides orders. Deterministic by construction: no clock, no
// environment, no randomness; iteration only over insertion-ordered maps fed
// by the batch stream. The hello message's seed is the only randomness source
// the protocol allows, and this bot needs none of it.
//
// Caps respected: at most 5 open positions (hello.caps.max_open_positions),
// at most 16 orders per batch, no shorts, no leverage, buys on one mint in
// one reply capped at 1% of its real SOL reserve (state.maxBuyLamports),
// min buy 0.01 SOL. Guardrail: a round trip of >= 0.01 SOL on >= 20 distinct
// mints, max drawdown <= 50% — the rotation below trades far more than 20
// coins, and a late-window probe backstop covers the tail risk.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** SOL to aim for per coin (each reply still capped at 1% of real SOL). */
  stakeSol: number;
  /** Smallest single buy worth paying the tx fee for. */
  minBuySol: number;
  /** Price now over the create price, at least: momentum confirmed. */
  minRunup: number;
  /** Price now over the create price, at most: do not chase a coin that ran. */
  maxRunup: number;
  /** Momentum window (slots) and the rise it must show over it. */
  momWindow: number;
  minMomRise: number;
  /** Recent-flow window (slots) and what it must show at entry. */
  flowWindow: number;
  minFlowSol: number;
  /** Distinct non-creator buyers in the flow window, at least. */
  minBuyers: number;
  /** Real SOL reserve window at decision time. */
  minRqSol: number;
  maxRqSol: number;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps). */
  buySlipBps: number;
  /** First take-profit: sell this share once worth this much over cost. */
  tpAt: number;
  tpPart: number;
  /** Exit when the position is worth this much under its cost. */
  stopLoss: number;
  /** Trailing stop: once up at least trailArm, exit on a fall of trail from peak. */
  trailArm: number;
  trail: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when the recent net flow falls below minus this many SOL. */
  fadeWindow: number;
  fadeNetSol: number;
  /** Buys after the first one, each on a later batch, while the coin keeps qualifying. */
  maxAdds: number;
  /** SOL per add (each still capped at 1% of real SOL). */
  addSol: number;
  /** An add needs the price at least this far above the previous buy's price. */
  addStep: number;
  /** An add waits this many slots after the previous buy filled. */
  addDelay: number;
  /** An add needs the recent net flow at least this (SOL). */
  addNetSol: number;
  /** Most sniper positions open at once (the rest of caps.max_open_positions is for probes). */
  maxMain: number;
  /** Guardrail pacing: distinct coins and elapsed slots before probes start. */
  targetCoins: number;
  probeAfterSlots: number;
  /** Size of one probe round trip (SOL). */
  probeSol: number;
  /** Slots a probe is held before it is sold. */
  probeHold: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 30,
  stakeSol: 0.2,
  minBuySol: 0.02,
  minRunup: 1.02,
  maxRunup: 1.5,
  momWindow: 10,
  minMomRise: 1.02,
  flowWindow: 30,
  minFlowSol: 2.0,
  minBuyers: 8,
  minRqSol: 0.5,
  maxRqSol: 40,
  skipDevSold: true,
  buySlipBps: 500,
  tpAt: 3.0,
  tpPart: 0.5,
  stopLoss: 0.8,
  trailArm: 1.5,
  trail: 0.4,
  exitOnDevSell: true,
  staleSlots: 1200,
  maxHold: 14400,
  fadeWindow: 60,
  fadeNetSol: 2.0,
  maxAdds: 4,
  addSol: 0.2,
  addStep: 1.15,
  addDelay: 5,
  addNetSol: 0.5,
  maxMain: 5,
  targetCoins: 20,
  probeAfterSlots: 250000,
  probeSol: 0.02,
  probeHold: 20,
};

const LAMPORTS = 1_000_000_000n;
const sol = (x: number): bigint => BigInt(Math.round(x * 1e9));

interface Trade {
  slot: number;
  buy: boolean;
  solLamports: bigint;
  user: Pubkey;
  priceNum: bigint;
  priceDen: bigint;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  createNum: bigint;
  createDen: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  trades: Trade[];
  complete: boolean;
}

interface Held {
  openedSlot: number;
  peakNum: bigint;
  peakDen: bigint;
  tookTp: boolean;
  isProbe: boolean;
  probeSellSlot: number;
  /** Price and slot of the last buy that filled on this coin; adds count. */
  lastBuyNum: bigint;
  lastBuyDen: bigint;
  lastBuySlot: number;
  adds: number;
}

/** Price ratio a/b >= x (x as a float like 1.15) using only bigint math. */
function ratioGte(num: bigint, den: bigint, x: number): boolean {
  const scaled = BigInt(Math.round(x * 1000));
  return num * 1000n >= den * scaled;
}

/** Price ratio a/b <= x. */
function ratioLte(num: bigint, den: bigint, x: number): boolean {
  const scaled = BigInt(Math.round(x * 1000));
  return num * 1000n <= den * scaled;
}

/** Compare two price ratios: (n1/d1) vs (n2/d2); returns -1, 0, 1. */
function ratioCmp(n1: bigint, d1: bigint, n2: bigint, d2: bigint): number {
  const a = n1 * d2;
  const b = n2 * d1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function createStrategy(p: Params): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const boughtMints = new Set<Pubkey>();
  const soldMints = new Set<Pubkey>();
  const exitedMints = new Set<Pubkey>();
  let firstSlot = -1;
  let probeOpen: Pubkey | null = null;

  const readEvents = (batch: Batch): void => {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          createNum: BigInt(e.virtual_quote_reserves),
          createDen: BigInt(e.virtual_token_reserves),
          devSold: false,
          lastTradeSlot: e.slot,
          trades: [],
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        let c = coins.get(e.mint);
        if (c === undefined) {
          c = {
            mint: e.mint,
            createSlot: e.slot,
            creator: e.creator,
            createNum: BigInt(e.virtual_quote_reserves),
            createDen: BigInt(e.virtual_token_reserves),
            devSold: false,
            lastTradeSlot: e.slot,
            trades: [],
            complete: false,
          };
          coins.set(e.mint, c);
        }
        const priceNum = BigInt(e.virtual_quote_reserves);
        const priceDen = BigInt(e.virtual_token_reserves);
        c.trades.push({
          slot: e.slot,
          buy: e.is_buy,
          solLamports: BigInt(e.sol_amount),
          user: e.user,
          priceNum,
          priceDen,
        });
        c.lastTradeSlot = e.slot;
        if (!e.is_buy && e.user === c.creator) c.devSold = true;
        // Keep only the trades the windows below can still read.
        const cutoff = e.slot - 400;
        while (c.trades.length > 0 && c.trades[0]!.slot <= cutoff) c.trades.shift();
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) c.complete = true;
      }
    }
  };

  /** Net SOL bought minus sold (lamports) and distinct buyers, over the last `w` slots. */
  const flowOver = (c: Coin, slot: number, w: number): { net: bigint; buyers: Set<Pubkey> } => {
    let net = 0n;
    const buyers = new Set<Pubkey>();
    const from = slot - w;
    for (const t of c.trades) {
      if (t.slot <= from) continue;
      if (t.buy) {
        net += t.solLamports;
        if (t.user !== c.creator) buyers.add(t.user);
      } else {
        net -= t.solLamports;
      }
    }
    return { net, buyers };
  };

  /** Latest trade price at or before `slot`, else the create price. */
  const priceAtOrBefore = (c: Coin, slot: number): { num: bigint; den: bigint } => {
    let best: Trade | null = null;
    for (const t of c.trades) {
      if (t.slot <= slot) best = t;
      else break;
    }
    if (best !== null) return { num: best.priceNum, den: best.priceDen };
    return { num: c.createNum, den: c.createDen };
  };

  /** Current price of a mint from the shim's curve table (latest known reserves). */
  const priceNow = (state: BotState, mint: Pubkey): { num: bigint; den: bigint } | null => {
    const curve = state.curves.get(mint);
    if (curve === undefined || curve.virtual_token_reserves === 0n) return null;
    return { num: curve.virtual_quote_reserves, den: curve.virtual_token_reserves };
  };

  /** Value of `tokens` at the mint's current price, in lamports. */
  const valueOf = (state: BotState, mint: Pubkey, tokens: bigint): bigint | null => {
    const price = priceNow(state, mint);
    if (price === null) return null;
    return (tokens * price.num) / price.den;
  };

  const onBatch = (state: BotState, batch: Batch): OrderInput[] => {
    if (firstSlot < 0) firstSlot = batch.slot;
    readEvents(batch);
    const orders: OrderInput[] = [];
    const cap = state.hello.caps.max_orders_per_batch;
    const slot = state.slot;

    // Sync the held book with the account the harness reports.
    const freshMints = new Set<Pubkey>();
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint)) {
        held.delete(mint);
        if (probeOpen === mint) probeOpen = null;
      }
    }
    for (const [mint, h] of state.positions) {
      if (!held.has(mint)) {
        const price = priceNow(state, mint) ?? { num: 1n, den: 1n };
        held.set(mint, {
          openedSlot: slot,
          // Peak is a price ratio (quote per token), so it survives partial sells.
          peakNum: price.num,
          peakDen: price.den,
          tookTp: false,
          isProbe: probeOpen === mint,
          probeSellSlot: slot + p.probeHold,
          lastBuyNum: price.num,
          lastBuyDen: price.den,
          lastBuySlot: slot,
          adds: 0,
        });
        // The entry buy filled in this same batch: it is not an add.
        freshMints.add(mint);
      }
    }
    for (const f of batch.fills) {
      if (f.status !== 'filled') continue;
      if (f.side === 'buy') {
        boughtMints.add(f.mint);
        // A buy that filled reprices the pyramid base for this coin.
        const h = held.get(f.mint);
        const price = priceNow(state, f.mint);
        if (h !== undefined && price !== null && !freshMints.has(f.mint)) {
          h.lastBuyNum = price.num;
          h.lastBuyDen = price.den;
          h.lastBuySlot = f.slot;
          if (h.adds < p.maxAdds) h.adds += 1;
        }
      }
      if (f.side === 'sell') soldMints.add(f.mint);
    }
    const distinctRoundTrips = [...boughtMints].filter((m) => soldMints.has(m)).length;

    // ---- Exits first: every held position is re-judged on this batch. ----
    for (const [mint, h] of [...held.entries()]) {
      if (orders.length >= cap) break;
      const pos = state.positions.get(mint);
      if (pos === undefined) continue;
      const c = coins.get(mint);
      const value = valueOf(state, mint, pos.token_amount);
      if (value === null) continue;
      const cost = pos.cost_lamports;

      // Track the peak value (as a price ratio, so it survives partial sells).
      const price = priceNow(state, mint)!;
      if (ratioCmp(price.num, price.den, h.peakNum, h.peakDen) > 0) {
        h.peakNum = price.num;
        h.peakDen = price.den;
      }
      const peakValue = (pos.token_amount * h.peakNum) / h.peakDen;

      let exit = false;
      // Stop loss: value under stopLoss of cost.
      if (value * 100n <= cost * BigInt(Math.round(p.stopLoss * 100))) exit = true;
      // Trailing stop: once up trailArm, exit on a fall of trail from peak value.
      const trailFloor = BigInt(Math.round((1 - p.trail) * 100));
      if (!exit && value >= (cost * BigInt(Math.round(p.trailArm * 100))) / 100n && value * 100n <= peakValue * trailFloor) exit = true;
      if (!exit && p.exitOnDevSell && c !== undefined && c.devSold) exit = true;
      if (!exit && c !== undefined && slot - c.lastTradeSlot >= p.staleSlots) exit = true;
      if (!exit && slot - h.openedSlot >= p.maxHold) exit = true;
      if (!exit && c !== undefined && flowOver(c, slot, p.fadeWindow).net < -sol(p.fadeNetSol)) exit = true;
      if (!exit && h.isProbe && slot >= h.probeSellSlot) exit = true;

      if (exit) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        exitedMints.add(mint);
        held.delete(mint);
        if (probeOpen === mint) probeOpen = null;
        continue;
      }

      // Half take-profit at tpAt x cost, once.
      if (!h.tookTp && value >= (cost * BigInt(Math.round(p.tpAt * 100))) / 100n) {
        const half = pos.token_amount / 2n;
        if (half > 0n) {
          orders.push({ side: 'sell', mint, token_amount: half, max_slippage_bps: 10_000 });
          h.tookTp = true;
        }
      }
    }

    // ---- Entries: fresh coins showing young momentum on real buy flow. ----
    const committed = state.committedPositionCount();
    const mainOpen = [...held.values()].filter((h) => !h.isProbe).length;
    if (orders.length < cap && mainOpen < p.maxMain && committed < state.hello.caps.max_open_positions) {
      const stake = sol(p.stakeSol);
      const free = state.freeCashLamports();
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (mainOpen + orders.filter((o) => o.side === 'buy').length >= p.maxMain) break;
        if (committed + orders.filter((o) => o.side === 'buy').length >= state.hello.caps.max_open_positions) break;
        if (c.complete || exitedMints.has(c.mint)) continue;
        if (state.positions.has(c.mint)) continue;
        if ([...state.pending.values()].some((po) => po.order.side === 'buy' && po.order.mint === c.mint)) continue;
        const age = slot - c.createSlot;
        if (age < p.minAge || age > p.maxAge) continue;
        const price = priceNow(state, c.mint);
        if (price === null) continue;
        // Momentum confirmed: up >= 15% off creation, not yet run > 2.2x.
        if (!ratioGte(price.num * c.createDen, price.den * c.createNum, p.minRunup)) continue;
        if (!ratioLte(price.num * c.createDen, price.den * c.createNum, p.maxRunup)) continue;
        // Still rising over the momentum window.
        const old = priceAtOrBefore(c, slot - p.momWindow);
        if (!ratioGte(price.num * old.den, price.den * old.num, p.minMomRise)) continue;
        // Real net buy flow from several distinct buyers.
        const flow = flowOver(c, slot, p.flowWindow);
        if (flow.net < sol(p.minFlowSol)) continue;
        if (flow.buyers.size < p.minBuyers) continue;
        // Liquid enough to trade, not yet huge.
        const curve = state.curves.get(c.mint);
        if (curve === undefined) continue;
        if (curve.real_quote_reserves < sol(p.minRqSol)) continue;
        if (curve.real_quote_reserves > sol(p.maxRqSol)) continue;
        if (p.skipDevSold && c.devSold) continue;
        // Size: the stake, capped at 1% of real SOL reserve and by free cash.
        let size = stake;
        const capLamports = state.maxBuyLamports(c.mint);
        if (size > capLamports) size = capLamports;
        const headroom = free - sol(0.5) - state.txFeeLamports();
        if (size > headroom) size = headroom;
        if (size < sol(p.minBuySol)) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: size, max_slippage_bps: p.buySlipBps });
      }
    }

    // ---- Pyramids: add to runners while the price keeps climbing on flow. ----
    // Winners grow to (1 + maxAdds)x the flat stake; losers stay one stake.
    if (orders.length < cap) {
      for (const [mint, h] of held.entries()) {
        if (orders.length >= cap) break;
        if (h.isProbe || h.adds >= p.maxAdds) continue;
        const c = coins.get(mint);
        if (c === undefined || c.complete || c.devSold) continue;
        if (slot - h.lastBuySlot < p.addDelay) continue;
        const price = priceNow(state, mint);
        if (price === null) continue;
        // Price at least addStep above the last buy's price.
        if (!ratioGte(price.num * h.lastBuyDen, price.den * h.lastBuyNum, p.addStep)) continue;
        if (flowOver(c, slot, p.flowWindow).net < sol(p.addNetSol)) continue;
        let size = sol(p.addSol);
        const capLamports = state.maxBuyLamports(mint);
        if (size > capLamports) size = capLamports;
        const headroom = state.freeCashLamports() - sol(0.5) - state.txFeeLamports();
        if (size > headroom) size = headroom;
        if (size < sol(p.minBuySol)) continue;
        orders.push({ side: 'buy', mint, quote_lamports: size, max_slippage_bps: p.buySlipBps });
      }
    }

    // ---- Guardrail probe backstop: late in the window, if the 20-coin bar is
    // still unmet, buy a tiny round trip on the most liquid fresh coin. ----
    if (
      distinctRoundTrips < p.targetCoins &&
      slot - firstSlot >= p.probeAfterSlots &&
      probeOpen === null &&
      orders.length < cap &&
      state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length < state.hello.caps.max_open_positions
    ) {
      let best: Coin | null = null;
      let bestFlow = 0n;
      for (const c of coins.values()) {
        if (c.complete || exitedMints.has(c.mint) || state.positions.has(c.mint)) continue;
        if (slot - c.createSlot > 600) continue;
        const flow = flowOver(c, slot, p.flowWindow);
        if (flow.net > bestFlow) {
          bestFlow = flow.net;
          best = c;
        }
      }
      if (best !== null && bestFlow > 0n) {
        const size = sol(p.probeSol);
        const capLamports = state.maxBuyLamports(best.mint);
        if (size <= capLamports && size <= state.freeCashLamports() - state.txFeeLamports()) {
          orders.push({ side: 'buy', mint: best.mint, quote_lamports: size, max_slippage_bps: p.buySlipBps });
          probeOpen = best.mint;
        }
      }
    }

    return orders;
  };

  return { onBatch };
}
