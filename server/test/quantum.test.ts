import { describe, expect, it } from 'vitest';
import { alignReturns, portfolioScores, qaoaSolve, sizeWeight, solvePortfolio, StateVector } from '../src/bot/quantum.js';

describe('Zustandsvektor', () => {
  it('Hadamard auf |0> ist gleichverteilt, zweimal Hadamard zurück auf |0>', () => {
    const state = StateVector.basis(1);
    state.h(0);
    const once = state.probabilities();
    expect(once[0]).toBeCloseTo(0.5, 8);
    expect(once[1]).toBeCloseTo(0.5, 8);
    state.h(0);
    const twice = state.probabilities();
    expect(twice[0]).toBeCloseTo(1, 8);
    expect(twice[1]).toBeCloseTo(0, 8);
  });

  it('X und RX(π) kippen |0> nach |1>', () => {
    const flipped = StateVector.basis(1);
    flipped.x(0);
    expect(flipped.probabilities()[1]).toBeCloseTo(1, 8);
    const rotated = StateVector.basis(1);
    rotated.rx(0, Math.PI);
    expect(rotated.probabilities()[1]).toBeCloseTo(1, 8);
    expect(rotated.probabilities()[0]).toBeCloseTo(0, 8);
  });

  it('H und CNOT erzeugen den Bell-Zustand', () => {
    const state = StateVector.basis(2);
    state.h(0);
    state.cnot(0, 1);
    const probs = state.probabilities();
    expect(probs[0]).toBeCloseTo(0.5, 8);
    expect(probs[1]).toBeCloseTo(0, 8);
    expect(probs[2]).toBeCloseTo(0, 8);
    expect(probs[3]).toBeCloseTo(0.5, 8);
    expect(state.norm()).toBeCloseTo(1, 8);
  });
});

describe('QAOA', () => {
  it('findet das Optimum einer klar getrennten Instanz und bleibt normiert', () => {
    const scores = Array.from({ length: 8 }, (_, index) => (index === 0b101 ? 1 : 0));
    const solved = qaoaSolve(scores, 2);
    expect(solved.optimal).toEqual([0b101]);
    expect(solved.hit).toBe(true);
    expect(solved.chosen).toBe(0b101);
    expect(solved.approximationRatio).not.toBeNull();
    expect(solved.approximationRatio!).toBeGreaterThan(0.5);
    const sum = solved.probabilities.reduce((total, value) => total + value, 0);
    expect(sum).toBeCloseTo(1, 6);
  });

  it('trifft bei einem Budget von eins die Münze mit dem höchsten Ertrag', () => {
    const symbols = ['BTC', 'ETH', 'SOL'];
    const columns = [Array.from({ length: 40 }, () => 0.02), Array.from({ length: 40 }, () => -0.01), Array.from({ length: 40 }, () => 0.001)];
    const scores = portfolioScores([0.02, -0.01, 0.001], [[1e-4, 0, 0], [0, 1e-4, 0], [0, 0, 1e-4]], 1, 1);
    let best = 0;
    let bestScore = -Infinity;
    for (let index = 0; index < scores.length; index++) {
      if (scores[index]! > bestScore) {
        bestScore = scores[index]!;
        best = index;
      }
    }
    expect(best).toBe(0b001);
    const run = solvePortfolio({ symbols, columns, budget: 1, risk: 1, depth: 2, at: 1_700_000_000_000 });
    expect(run.hit).toBe(true);
    expect(run.chosenSymbols).toEqual(['BTC']);
    expect(run.optimalSymbols).toEqual(['BTC']);
    expect(run.p).toBe(2);
    expect(run.iterations).toBeGreaterThan(10);
    expect(run.top[0]?.symbols).toEqual(['BTC']);
    expect(run.elapsedMs).toBeGreaterThanOrEqual(0);
  });
});

describe('Kursreihen und Neigung', () => {
  it('lehnt zu kurze oder ungleichmäßige Reihen ab', () => {
    const candles = Array.from({ length: 10 }, (_, index) => ({ t: index * 60_000, o: 1, h: 1, l: 1, c: 1, v: 1 }));
    expect(alignReturns([{ symbol: 'BTC', candles }, { symbol: 'ETH', candles }], 120)).toBeNull();
  });

  it('neigt nur Münzen, die der Lauf nicht gewählt hat', () => {
    const run = { symbols: ['BTC', 'ETH'], chosenSymbols: ['BTC'] };
    expect(sizeWeight(true, run, 'BTC', 0.4)).toBe(1);
    expect(sizeWeight(true, run, 'ETH', 0.4)).toBe(0.4);
    expect(sizeWeight(false, run, 'ETH', 0.4)).toBe(1);
    expect(sizeWeight(true, null, 'ETH', 0.4)).toBe(1);
    expect(sizeWeight(true, run, 'SOL', 0.4)).toBe(1);
  });
});
