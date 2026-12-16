/**
 * Trefferquote der Nachbarn neben der Basisrate der Bibliothek.
 * Idee aus Timonkru/market-analogy-studio (AGPL-3.0): Analogie ist kein Signal,
 * die Basisrate steht daneben. Code nicht übernommen. Kein Handel.
 */
import { finite } from './finite.js';

export interface AnalogyReport {
  n: number | null;
  hitRate: number | null;
  baseRate: number | null;
  reliable: boolean | null;
  order: null;
  note: string;
}

export function analogyReport(input: {
  neighborOutcomes: Array<0 | 1> | null;
  libraryUps: number | null;
  libraryCount: number | null;
  minNeighbors: number | null;
}): AnalogyReport {
  const ups = finite(input.libraryUps);
  const count = finite(input.libraryCount);
  const minNeighbors = finite(input.minNeighbors);
  const outcomes = input.neighborOutcomes;
  if (!outcomes || outcomes.length === 0 || outcomes.some((bit) => bit !== 0 && bit !== 1)) {
    return { n: null, hitRate: null, baseRate: null, reliable: null, order: null, note: 'Nachbarn —' };
  }
  const n = outcomes.length;
  const hitRate = outcomes.reduce<number>((sum, bit) => sum + bit, 0) / n;
  if (ups == null || count == null || !(count > 0) || ups < 0 || ups > count || minNeighbors == null || minNeighbors < 1) {
    return { n, hitRate, baseRate: null, reliable: null, order: null, note: 'Basisrate n/a' };
  }
  const baseRate = ups / count;
  const reliable = n >= minNeighbors;
  return {
    n,
    hitRate,
    baseRate,
    reliable,
    order: null,
    note: reliable ? 'neben der Basisrate' : 'n zu klein',
  };
}
