import { describe, expect, it } from 'vitest';
import { gridLevels, maCrossSignal, meanReversionSignal, sma } from '../src/bot/strategies.js';

describe('Strategien', () => {
  it('berechnet den einfachen GD', () => {
    expect(sma([1, 2, 3, 4], 2)).toBe(3.5);
    expect(sma([1, 2], 3)).toBeNull();
  });

  it('erkennt ein GD-Kreuz', () => {
    const closes: number[] = [];
    for (let i = 0; i < 40; i++) closes.push(100 - i * 0.2);
    for (let i = 0; i < 25; i++) closes.push(closes[closes.length - 1]! + 0.55);
    let buyAt = -1;
    let sellAt = -1;
    for (let i = 25; i < closes.length; i++) {
      const signal = maCrossSignal(closes.slice(0, i + 1), 8, 21);
      if (buyAt < 0 && signal === 'buy') buyAt = i;
      if (buyAt > 0 && i > buyAt + 2 && signal === 'sell') sellAt = i;
    }
    expect(buyAt).toBeGreaterThan(0);
    expect(maCrossSignal(closes.slice(0, buyAt), 8, 21)).not.toBe('buy');
    expect(sellAt === -1 || sellAt > buyAt).toBe(true);
  });

  it('kauft bei Mittelwert-Unterschreitung und verkauft bei Rückkehr', () => {
    const flat = Array.from({ length: 20 }, () => 100);
    const dipped = [...flat.slice(0, 19), 90];
    const buy = meanReversionSignal(dipped, 20, 1.6);
    expect(buy.signal).toBe('buy');
    expect(buy.z).not.toBeNull();
    expect(buy.z!).toBeLessThan(-1.6);
    const back = [...dipped.slice(0, -1), 100];
    expect(meanReversionSignal(back, 20, 1.6).z).toBeGreaterThan(-0.2);
    const wave: number[] = [];
    for (let i = 0; i < 19; i++) wave.push(i % 2 === 0 ? 99 : 101);
    wave.push(100.2);
    const recovered = meanReversionSignal(wave, 20, 1.6);
    expect(recovered.z).not.toBeNull();
    expect(recovered.z!).toBeGreaterThanOrEqual(0);
    expect(recovered.signal).toBe('sell');
  });

  it('setzt Rasterstufen unter und über dem Anker', () => {
    const empty = gridLevels({ anchor: 100, rungs: [], stepPct: 1, levels: 3 });
    expect(empty.buy).toBeCloseTo(99, 6);
    expect(empty.sell).toBeNull();
    const held = gridLevels({ anchor: 100, rungs: [{ price: 99, qty: 2 }], stepPct: 1, levels: 3 });
    expect(held.buy).toBeCloseTo(99 * 0.99, 6);
    expect(held.sell).toBeCloseTo(99 * 1.01, 6);
    expect(held.sellQty).toBe(2);
    const full = gridLevels({ anchor: 100, rungs: [{ price: 1, qty: 1 }, { price: 1, qty: 1 }, { price: 1, qty: 1 }], stepPct: 1, levels: 3 });
    expect(full.buy).toBeNull();
  });
});
