import { describe, expect, it } from 'vitest';
import { dtw, entryGate, nadarayaWatson, standardize } from '../src/bot/dtw.js';
import { assembleQuote, priceOf } from '../src/market/polymarket.js';
import { buildLibrary, historyEnd, walkForward, type HistWindow, type PriceSeries } from '../src/bot/patternMatch.js';

describe('Muster-Agent', () => {
  it('rechnet das Beispiel aus dem Beitrag und überspringt bei N_eff 24,82', () => {
    const distance = Math.log(8);
    const matches = [
      ...Array.from({ length: 4 }, () => ({ d: 0, y: 1 as const })),
      ...Array.from({ length: 30 }, () => ({ d: distance, y: 1 as const })),
      ...Array.from({ length: 26 }, () => ({ d: distance, y: 0 as const })),
    ];
    expect(matches).toHaveLength(60);
    const kernel = nadarayaWatson(matches, 1);
    expect(kernel).not.toBeNull();
    expect(kernel!.pUp).toBeCloseTo(0.704545, 4);
    expect(kernel!.pUp * 100).toBeCloseTo(70.45, 2);
    expect(kernel!.nEff).toBeCloseTo(24.82, 2);
    const gate = entryGate({
      pUp: kernel!.pUp,
      nEff: kernel!.nEff,
      askUp: 0.5,
      askDown: 0.5,
      minNeff: 25,
      minEdge: 0.05,
    });
    expect(gate.traded).toBe(false);
    expect(gate.reason).toContain('übersprungen');
    expect(gate.reason).toContain('24,82');
    expect(gate.reason).toContain('25');
  });

  it('misst identische Pfade mit Distanz 0 und achtet auf das Band', () => {
    const path = standardize([0.01, -0.02, 0.015, 0.005, -0.01, 0.02]);
    expect(path).not.toBeNull();
    expect(dtw(path!, path!, 3)).toBeCloseTo(0, 8);
    const shifted = standardize([0.2, 0.2, 0.2, -0.2, -0.2, -0.2]);
    expect(dtw(path!, shifted!, 3)).toBeGreaterThan(0);
  });

  it('bewertet ein Fenster nicht mit seinem eigenen oder einem späteren Schluss', () => {
    const spec = { id: '15m' as const, minutes: 15, elapsed: 10 };
    const series = synthetic(45);
    const library = buildLibrary(series, spec);
    expect(library.map((item) => item.start)).toEqual([0, 15 * 60_000, 30 * 60_000]);
    const before = walkForward(series, spec, 1, 0);
    const tail = series.c.slice(41);
    for (let i = 41; i < series.c.length; i++) series.c[i] = series.c[i]! * 1.5;
    const after = walkForward(series, spec, 1, 0);
    expect(tail.length).toBeGreaterThan(0);
    expect(before.length).toBeGreaterThan(0);
    expect(after[0]?.pUp).toBeCloseTo(before[0]!.pUp, 8);
    expect(before.every((row) => row.start > 0)).toBe(true);
  });

  it('behält extreme Polymarket-Asks und simuliert nur, wenn beide Seiten fehlen', () => {
    expect(priceOf({ price: '0.998' })).toBeCloseTo(0.998);
    expect(priceOf({ price: '0.001' })).toBeCloseTo(0.001);
    expect(priceOf({ price: '0' })).toBeNull();
    const both = assembleQuote(0.998, 0.001, 'btc-updown-15m-1', { askUp: 0.5, askDown: 0.5 });
    expect(both.source).toBe('polymarket');
    expect(both.askUp).toBeCloseTo(0.998);
    const one = assembleQuote(0.999, null, 'btc-updown-15m-1', { askUp: 0.5, askDown: 0.5 });
    expect(one.source).toBe('teilweise');
    expect(one.askDown).toBeCloseTo(0.001);
    const none = assembleQuote(null, null, 'link-updown-15m-1', { askUp: 0.51, askDown: 0.5 });
    expect(none.source).toBe('simuliert');
    expect(none.askUp).toBeCloseTo(0.51);
  });

  it('verwendet keine Fenster, die noch nicht geendet haben', () => {
    const library: HistWindow[] = [
      { start: 0, end: 900_000, up: 0, vol: 1, dist: 0, z: new Float64Array([0]) },
      { start: 900_000, end: 1_800_000, up: 1, vol: 1, dist: 0, z: new Float64Array([0]) },
    ];
    expect(historyEnd(library, 900_000)).toBe(1);
    expect(historyEnd(library, 1_800_000)).toBe(2);
    expect(historyEnd(library, 100)).toBe(0);
  });
});

function synthetic(minutes: number): PriceSeries {
  const t: number[] = [];
  const o: number[] = [];
  const c: number[] = [];
  let price = 100;
  for (let i = 0; i < minutes; i++) {
    const open = price;
    price = open * (1 + 0.002 * Math.sin((i % 15) / 2) + 0.0004);
    t.push(i * 60_000);
    o.push(open);
    c.push(price);
  }
  return { t, o, c };
}
