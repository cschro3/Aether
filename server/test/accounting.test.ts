import { describe, expect, it } from 'vitest';
import { emptyLedger, equityOf, paperBuy, paperSell } from '../src/bot/accounting.js';
import { parseBinanceKlines, upsertCandle } from '../src/market/candles.js';

const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);

describe('Papierbuch', () => {
  it('verbucht Kauf und Verkauf mit Gebühr', () => {
    const ledger = emptyLedger(10_000, NOW);
    const buy = paperBuy(ledger, {
      symbol: 'BTC',
      agentId: 'agent-btc',
      strategy: 'ma_cross',
      notional: 1000,
      price: 100,
      applySlippage: false,
      feeBps: 10,
      slippageBps: 0,
      stopPct: 1,
      takePct: 2,
      maxOrder: 5000,
      now: NOW,
      reason: 'Test',
      origin: 'stream',
    });
    expect(buy.ok).toBe(true);
    if (!buy.ok) return;
    expect(buy.qty).toBe(10);
    expect(buy.fee).toBe(1);
    expect(ledger.cash).toBe(8999);
    expect(ledger.positions.BTC?.costBasis).toBe(1001);

    const equity = equityOf(ledger, { BTC: { bid: 100, price: 100 } }, 10, 0);
    expect(equity).toBeCloseTo(8999 + 999, 6);

    const sell = paperSell(ledger, {
      symbol: 'BTC',
      qty: 10,
      price: 110,
      applySlippage: false,
      feeBps: 10,
      slippageBps: 0,
      now: NOW + 1000,
      reason: 'Test',
      origin: 'stream',
    });
    expect(sell.ok).toBe(true);
    if (!sell.ok) return;
    expect(sell.realized).toBeCloseTo(97.9, 6);
    expect(ledger.cash).toBeCloseTo(10097.9, 6);
    expect(ledger.positions.BTC).toBeUndefined();
    expect(ledger.wins).toBe(1);
    expect(ledger.realizedPnl).toBeCloseTo(97.9, 6);
  });

  it('verteuert Market-Käufe um den Schlupf', () => {
    const ledger = emptyLedger(10_000, NOW);
    const buy = paperBuy(ledger, {
      symbol: 'ETH',
      agentId: 'agent-eth',
      strategy: 'ma_cross',
      notional: 1000,
      price: 100,
      applySlippage: true,
      feeBps: 0,
      slippageBps: 100,
      stopPct: 1,
      takePct: 2,
      maxOrder: 5000,
      now: NOW,
      reason: 'Test',
      origin: 'stream',
    });
    expect(buy.ok).toBe(true);
    if (!buy.ok) return;
    expect(buy.price).toBeCloseTo(101, 6);
    expect(buy.qty * buy.price).toBeCloseTo(1000, 4);
  });

  it('begrenzt die Order auf das Maximum und das Bargeld', () => {
    const ledger = emptyLedger(100, NOW);
    const buy = paperBuy(ledger, {
      symbol: 'SOL',
      agentId: 'a',
      strategy: 'grid',
      notional: 5000,
      price: 50,
      applySlippage: false,
      feeBps: 0,
      slippageBps: 0,
      stopPct: 1,
      takePct: 1,
      maxOrder: 40,
      now: NOW,
      reason: 'Test',
      origin: 'stream',
    });
    expect(buy.ok).toBe(true);
    if (!buy.ok) return;
    expect(buy.qty * buy.price).toBeCloseTo(40, 4);
    expect(ledger.cash).toBeCloseTo(60, 4);
  });
});

describe('Kerzen', () => {
  it('parst Binance-Klines und schließt die vorherige Kerze', () => {
    const parsed = parseBinanceKlines([
      [1_700_000_000_000, '10', '12', '9', '11', '4'],
      [1_700_000_060_000, '11', '13', '10', '12', '5'],
    ]);
    expect(parsed).toHaveLength(2);
    expect(parsed[1]?.c).toBe(12);
    const first = upsertCandle([], parsed[0]!);
    expect(first.closed).toBeNull();
    const second = upsertCandle(first.candles, parsed[1]!);
    expect(second.closed?.c).toBe(11);
    const update = upsertCandle(second.candles, { ...parsed[1]!, c: 12.5 });
    expect(update.closed).toBeNull();
    expect(update.candles[1]?.c).toBe(12.5);
  });
});
