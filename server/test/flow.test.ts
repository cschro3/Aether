import { describe, expect, it } from 'vitest';
import { flow, moneyWindow } from '../src/flow.js';

describe('Fluss', () => {
  it('zählt Kurse der letzten Minute und lässt ältere fallen', () => {
    flow.reset();
    const now = Date.UTC(2026, 11, 15, 12, 0, 0);
    flow.tick('BTC', now - 70_000);
    flow.tick('BTC', now - 10_000);
    flow.book('ETH', now - 5_000);
    flow.polymarket('SOL', now - 1_000);
    flow.order('SOL', 25, now - 500);
    flow.fill('SOL', 1.2, 1.2, now - 400);
    const rates = flow.perMinute(now);
    expect(rates.ticks).toBe(1);
    expect(rates.books).toBe(1);
    expect(rates.polymarket).toBe(1);
    expect(rates.orders).toBe(1);
    expect(rates.fills).toBe(1);
    const pulses = flow.recent();
    expect(pulses.some((pulse) => pulse.dir === 'in' && pulse.symbol === 'BTC')).toBe(true);
    expect(pulses.find((pulse) => pulse.kind === 'fill')?.pnl).toBe(1.2);
    flow.reset();
  });

  it('rechnet Gewinne, Verluste, Gebühren und die Stunde nur aus echten Fills', () => {
    const now = Date.UTC(2026, 11, 15, 12, 30, 0);
    const minute = 60_000;
    const window = moneyWindow(
      [
        { ts: now - 2 * 86_400_000, fee: 9, realizedPnl: 100 },
        { ts: now - 40 * minute, fee: 0.2, realizedPnl: 4 },
        { ts: now - 10 * minute, fee: 0.5, realizedPnl: -1.5 },
        { ts: now - 5 * minute, fee: 0.1, realizedPnl: null },
      ],
      now,
    );
    expect(window.gains).toBeCloseTo(4);
    expect(window.losses).toBeCloseTo(-1.5);
    expect(window.fees).toBeCloseTo(0.8);
    expect(window.net).toBeCloseTo(2.5);
    expect(window.timeline).toHaveLength(60);
    expect(window.timeline[0]!.net).toBe(0);
    expect(window.timeline[19]!.net).toBeCloseTo(4);
    expect(window.timeline[49]!.net).toBeCloseTo(2.5);
    expect(window.timeline[59]!.net).toBeCloseTo(2.5);
  });
});
