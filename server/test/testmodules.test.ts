import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analogyReport } from '../src/testmodules/analogyBase.js';
import { classifyClobCall } from '../src/testmodules/clobGuard.js';
import { complementGap } from '../src/testmodules/complementGap.js';
import { rankNeighbors } from '../src/testmodules/distanceRank.js';
import { budgetPenalty } from '../src/testmodules/forecastBudget.js';
import { enabledTestModules, runIsolated, testModules } from '../src/testmodules/index.js';
import { minVarianceLongOnly } from '../src/testmodules/meanVariance.js';
import { assessSnapshot } from '../src/testmodules/snapshotCheck.js';
import { compareSubsets } from '../src/testmodules/subsetScore.js';
import { paperWindowHint } from '../src/testmodules/windowHold.js';

describe('Prüfmodule bleiben aus', () => {
  it('hängt an keiner Handelsdatei und legt nichts an', () => {
    expect(testModules.length).toBe(9);
    expect(enabledTestModules()).toEqual([]);
    for (const mod of testModules) {
      expect(mod.enabled).toBe(false);
      expect(mod.orders).toBe(false);
    }
    expect(runIsolated('complement-gap', { askUp: 0.4, askDown: 0.4, feeBps: 0 })).toEqual({ order: null, note: 'Modul aus' });
    const server = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
    expect(server.includes('runIsolated')).toBe(false);
    for (const file of ['bot/pattern.ts', 'bot/quantum.ts', 'bot/config.ts', 'bot/engine.ts']) {
      const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
      expect(source.includes('testmodules')).toBe(false);
    }
  });
});

describe('CLOB-Leseschutz', () => {
  it('erlaubt öffentliche GETs und verweigert Orders', () => {
    expect(classifyClobCall('GET', 'https://clob.polymarket.com/book?token_id=1').access).toBe('lesen');
    expect(classifyClobCall('GET', 'https://gamma-api.polymarket.com/events/slug/btc-updown-15m-1').access).toBe('lesen');
    expect(classifyClobCall('GET', 'https://data-api.polymarket.com/v2/prices-history?token_id=1').access).toBe('lesen');
    expect(classifyClobCall('GET', '/fee-rate').access).toBe('lesen');
    const post = classifyClobCall('POST', '/order');
    expect(post.access).toBe('verweigert');
    expect(post.order).toBeNull();
    expect(classifyClobCall('DELETE', '/order').access).toBe('verweigert');
    expect(classifyClobCall('GET', '/order').access).toBe('verweigert');
    expect(classifyClobCall('GET', '/auth/api-key').access).toBe('verweigert');
    expect(classifyClobCall('GET', 'https://evil.example/book').access).toBe('verweigert');
    expect(classifyClobCall('GET', '').reason).toContain('—');
  });
});

describe('Schnappschuss', () => {
  it('füllt fehlende Tiefe nicht auf und tauscht kein überkreuztes Buch', () => {
    const full = assessSnapshot({
      up: { bid: 0.35, ask: 0.36, asks: [{ price: 0.36, size: 2000 }] },
      down: { bid: 0.63, ask: 0.64, asks: [{ price: 0.64, size: 100 }] },
      stake: 25,
    });
    expect(full.quotesComplete).toBe(true);
    expect(full.fill?.filled).toBe(true);
    expect(full.fill?.real).toBeCloseTo(0.36);
    expect(full.order).toBeNull();

    const short = assessSnapshot({
      up: { bid: 0.39, ask: 0.4, asks: [{ price: 0.4, size: 10 }] },
      down: { bid: 0.59, ask: 0.6, asks: [{ price: 0.6, size: 10 }] },
      stake: 25,
    });
    expect(short.fill?.filled).toBe(false);
    expect(short.fill?.real).toBeNull();

    const missing = assessSnapshot({
      up: { bid: 0.35, ask: 0.36, asks: [] },
      down: { bid: null, ask: null, asks: null },
      stake: null,
    });
    expect(missing.quotesComplete).toBe(false);
    expect(missing.downAsk).toBeNull();
    expect(missing.fill).toBeNull();
    expect(missing.note).toContain('—');

    const crossed = assessSnapshot({
      up: { bid: 0.7, ask: 0.4, asks: [{ price: 0.4, size: 100 }] },
      down: { bid: 0.2, ask: 0.3, asks: [{ price: 0.3, size: 100 }] },
      stake: 25,
    });
    expect(crossed.crossed).toBe(true);
    expect(crossed.quotesComplete).toBe(false);
    expect(crossed.upBid).toBe(0.7);
    expect(crossed.upAsk).toBe(0.4);
    expect(crossed.fill).toBeNull();
  });
});

describe('Komplement-Lücke', () => {
  it('rechnet die Lücke nur mit bekannter Gebühr', () => {
    const open = complementGap(0.4, 0.5, 0);
    expect(open.gap).toBeCloseTo(0.1);
    expect(open.order).toBeNull();
    const fee = complementGap(0.4, 0.5, 100);
    expect(fee.cost).toBeCloseTo(0.909);
    expect(fee.gap).toBeCloseTo(0.091);
    const missing = complementGap(0.4, null, 0);
    expect(missing.gap).toBeNull();
    expect(missing.note).toContain('—');
    const noFee = complementGap(0.4, 0.5, null);
    expect(noFee.gap).toBeNull();
    expect(noFee.note).toContain('n/a');
  });
});

describe('Fenster-Hinweis', () => {
  const base = {
    secondsIntoWindow: 30,
    windowSeconds: 300,
    minSecond: 10,
    maxSecond: 240,
    btc: 101,
    beat: 100,
    minDelta: 0.5,
    upAsk: 0.6,
    downAsk: 0.4,
    minOdds: 0.55,
  };

  it('gibt ohne Daten keinen Hinweis und legt nie eine Order an', () => {
    const missing = paperWindowHint({ ...base, btc: null });
    expect(missing.suggestion).toBe('n/a');
    expect(missing.order).toBeNull();
    expect(missing.note).toContain('n/a');
    expect(paperWindowHint({ ...base, secondsIntoWindow: 280 }).suggestion).toBe('halt');
    expect(paperWindowHint(base).suggestion).toBe('up');
    expect(paperWindowHint(base).order).toBeNull();
    expect(paperWindowHint({ ...base, upAsk: 0.4 }).suggestion).toBe('halt');
  });
});

describe('Prognose-Budget', () => {
  it('gewichtet die Budget-Strafe nur mit vorhandenen Prognosen', () => {
    const loose = budgetPenalty([0.2, 0.2], [0.01, 0.01], [true, true], [0.6, 0.6]);
    expect(loose.invested).toBeCloseTo(1.2);
    expect(loose.weight).toBeCloseTo(0.05);
    expect(loose.penalty).toBeCloseTo(0.002);
    const tight = budgetPenalty([0.2, 0.2], [1, 1], [true, true], [0.6, 0.6]);
    expect(tight.penalty).toBeGreaterThan(loose.penalty ?? 0);
    const missing = budgetPenalty([0.2, null], [0.01, 0.01], [true, false], [0.6, 0.6]);
    expect(missing.penalty).toBeNull();
    expect(missing.weight).toBeNull();
    expect(missing.note).toContain('n/a');
    expect(missing.order).toBeNull();
  });
});

describe('Mean-Variance-Raster', () => {
  it('nimmt das kleinste Varianz-Gewicht oder bleibt leer', () => {
    const hit = minVarianceLongOnly([0.1, 0.2], [[0.01, 0], [0, 0.04]], 0.2, 0.1);
    expect(hit.weights).toEqual([0, 1]);
    expect(hit.variance).toBeCloseTo(0.04);
    expect(hit.achievedReturn).toBeCloseTo(0.2);
    const miss = minVarianceLongOnly([0.1, 0.2], [[0.01, 0], [0, 0.04]], 0.5, 0.1);
    expect(miss.weights).toBeNull();
    expect(miss.variance).toBeNull();
    expect(miss.note).toContain('kein Portfolio');
    const empty = minVarianceLongOnly(null, null, 0.2, 0.1);
    expect(empty.weights).toBeNull();
    expect(empty.note).toContain('n/a');
    expect(empty.order).toBeNull();
  });
});

describe('Teilmengen-Vergleich', () => {
  it('zeigt, wenn Greedy die exakte k-Auswahl verfehlt', () => {
    const mu = [1, 0.6, 0.6];
    const cov = [
      [0.01, 0.9, 0.9],
      [0.9, 0.1, 0],
      [0.9, 0, 0.1],
    ];
    const report = compareSubsets(mu, cov, 2, 1);
    expect(report.brute.bits).toEqual([false, true, true]);
    expect(report.brute.score).toBeCloseTo(1);
    expect(report.greedy.bits?.[0]).toBe(true);
    expect(report.match).toBe(false);
    expect(report.order).toBeNull();
    const missing = compareSubsets(null, cov, 2, 1);
    expect(missing.match).toBeNull();
    expect(missing.brute.score).toBeNull();
    expect(missing.note).toContain('n/a');
  });
});

describe('Analogie-Basisrate', () => {
  it('stellt die Trefferquote neben die Basisrate und erfindet keine', () => {
    const small = analogyReport({ neighborOutcomes: [1, 1, 0], libraryUps: 50, libraryCount: 100, minNeighbors: 10 });
    expect(small.n).toBe(3);
    expect(small.hitRate).toBeCloseTo(2 / 3);
    expect(small.baseRate).toBeCloseTo(0.5);
    expect(small.reliable).toBe(false);
    expect(small.order).toBeNull();
    const none = analogyReport({ neighborOutcomes: null, libraryUps: 50, libraryCount: 100, minNeighbors: 10 });
    expect(none.hitRate).toBeNull();
    expect(none.baseRate).toBeNull();
    expect(none.note).toContain('—');
    const noBase = analogyReport({ neighborOutcomes: [1, 0], libraryUps: null, libraryCount: null, minNeighbors: 1 });
    expect(noBase.hitRate).toBeCloseTo(0.5);
    expect(noBase.baseRate).toBeNull();
    expect(noBase.note).toContain('n/a');
  });
});

describe('Distanz-Rang', () => {
  it('setzt die gleiche Reihe nach vorn und lässt konstante Reihen aus', () => {
    const query = [1, 2, 3, 4, 5];
    const ranked = rankNeighbors(query, [
      { id: 'fern', values: [5, 4, 3, 2, 1] },
      { id: 'nah', values: [1, 2, 3, 4, 5] },
      { id: 'konstant', values: [2, 2, 2, 2, 2] },
    ]);
    expect(ranked.dtw.id).toBe('nah');
    expect(ranked.dtw.distance).toBe(0);
    expect(ranked.correlation.id).toBe('nah');
    expect(ranked.correlation.distance).toBeCloseTo(0);
    expect(ranked.signLcs.id).toBe('nah');
    expect(ranked.signLcs.distance).toBe(0);
    expect(ranked.order).toBeNull();
    expect(ranked.note).toBe('nur ein Rang');
    const missing = rankNeighbors(null, [{ id: 'nah', values: query }]);
    expect(missing.dtw.id).toBeNull();
    expect(missing.correlation.distance).toBeNull();
    expect(missing.note).toContain('—');
    const flat = rankNeighbors([2, 2, 2, 2], [{ id: 'auch', values: [3, 3, 3, 3] }]);
    expect(flat.correlation.id).toBeNull();
    expect(flat.correlation.distance).toBeNull();
  });
});
