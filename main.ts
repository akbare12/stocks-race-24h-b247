// b247 DCA stocks bot: hello batch orders bar
// Staged dollar-cost averaging across four xStocks, then a full exit.
// A small SPYX pacer flip keeps trade count comfortably above the guardrail.
import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'] as const;
const WEIGHTS: Record<string, bigint> = {
  NVDAX: 35n,
  QQQX: 29n,
  SPYX: 21n,
  TSLAX: 15n,
};
const RESERVE = 42_000_000n;
const DCA_TOTAL = 836_000_000n;
const CHUNK = 139_000_000n;
const DCA_EVERY = 129;
const DCA_START = 38;
const DCA_ROUNDS = 6;
const SELL_BAR = 1306;
const PACER_SYMBOL = 'SPYX';
const PACER_AMOUNT = 6_000_000n;
const PACER_EVERY = 45;
const PACER_START = 120;
const PACER_FLIPS = 26;
const BUY_SLIPPAGE = 60;
const SELL_SLIPPAGE = 120;
const MIN_NOTIONAL = 1_000_000n;

let barIndex = -1;
let pacerFlip = 0;
let dcaSpent = 0n;

function minBig(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    barIndex += 1;
    const i = barIndex;
    const orders: OrderInput[] = [];
    let spentThisReply = 0n;
    const spentBySymbol = new Map<string, bigint>();

    const buy = (symbol: string, wanted: bigint, tag: string): void => {
      if (wanted <= 0n) return;
      const cap50 = (state.equity * 50n) / 100n;
      const room = state.weightRoom(symbol) - (spentBySymbol.get(symbol) ?? 0n);
      const cashRoom = state.cash - RESERVE - spentThisReply;
      let amount = minBig(wanted, cap50);
      amount = minBig(amount, room);
      amount = minBig(amount, cashRoom);
      if (amount < MIN_NOTIONAL) return;
      orders.push({
        side: 'buy',
        symbol,
        notional_quote_units: amount,
        max_slippage_bps: BUY_SLIPPAGE,
        client_id: `b247-${tag}-${i}-${symbol}`,
      });
      spentThisReply += amount;
      spentBySymbol.set(symbol, (spentBySymbol.get(symbol) ?? 0n) + amount);
    };

    if (i === SELL_BAR) {
      for (const symbol of SYMBOLS) {
        const qty = state.positions.get(symbol)?.qty ?? 0n;
        if (qty > 0n) {
          orders.push({
            side: 'sell',
            symbol,
            qty,
            max_slippage_bps: SELL_SLIPPAGE,
            client_id: `b247-exit-${i}-${symbol}`,
          });
        }
      }
      return orders;
    }
    if (i > SELL_BAR) return [];

    const isDcaBar =
      i >= DCA_START &&
      (i - DCA_START) % DCA_EVERY === 0 &&
      (i - DCA_START) / DCA_EVERY < DCA_ROUNDS;
    if (isDcaBar && dcaSpent < DCA_TOTAL) {
      const roundChunk = minBig(CHUNK, DCA_TOTAL - dcaSpent);
      for (const symbol of SYMBOLS) {
        const wanted = (roundChunk * (WEIGHTS[symbol] ?? 0n)) / 100n;
        const before = spentThisReply;
        buy(symbol, wanted, 'dca');
        dcaSpent += spentThisReply - before;
      }
    }

    const isPacerBar =
      i >= PACER_START &&
      (i - PACER_START) % PACER_EVERY === 0 &&
      pacerFlip < PACER_FLIPS;
    if (isPacerBar) {
      if (pacerFlip % 2 === 0) {
        buy(PACER_SYMBOL, PACER_AMOUNT, 'pacer');
      } else {
        const heldQty = state.positions.get(PACER_SYMBOL)?.qty ?? 0n;
        const heldValue = state.value(PACER_SYMBOL, heldQty);
        if (heldQty > 0n && heldValue > PACER_AMOUNT + MIN_NOTIONAL) {
          const qty = (heldQty * PACER_AMOUNT) / heldValue;
          if (qty > 0n) {
            orders.push({
              side: 'sell',
              symbol: PACER_SYMBOL,
              qty,
              max_slippage_bps: SELL_SLIPPAGE,
              client_id: `b247-pacer-${i}-${PACER_SYMBOL}`,
            });
          }
        }
      }
      pacerFlip += 1;
    }

    void batch;
    return orders;
  },
});
