/**
 * Long-only-Gewichte mit kleinster Varianz bei einer Zielrendite.
 * Idee aus adelshb/quantum-portfolio-optimization: klassisches
 * Mean-Variance neben einer binären Auswahl. Die LICENSE-Datei ist Apache-2.0,
 * GitHubs Lizenzfeld war leer, letzter Push 2022-04-15. VQE und CVXPY sind
 * nicht übernommen. Trifft kein Rasterpunkt die Zielrendite, bleibt das
 * Ergebnis leer. Kein Handel, kein Quanten-Kern.
 */
import { finite } from './finite.js';

export interface FrontierReport {
  weights: number[] | null;
  variance: number | null;
  achievedReturn: number | null;
  order: null;
  note: string;
}

function varianceOf(cov: number[][], weights: number[]): number {
  let value = 0;
  for (let i = 0; i < weights.length; i++) {
    for (let j = 0; j < weights.length; j++) value += weights[i]! * cov[i]![j]! * weights[j]!;
  }
  return value;
}

export function minVarianceLongOnly(mu: number[] | null, cov: number[][] | null, target: number | null, step: number | null): FrontierReport {
  const goal = finite(target);
  const grid = finite(step);
  if (!mu || !cov || goal == null || grid == null || grid <= 0 || grid > 1) {
    return { weights: null, variance: null, achievedReturn: null, order: null, note: 'Daten n/a' };
  }
  const n = mu.length;
  const units = Math.round(1 / grid);
  if (n < 1 || n > 4 || Math.abs(units * grid - 1) > 1e-9) {
    return { weights: null, variance: null, achievedReturn: null, order: null, note: 'Raster n/a' };
  }
  const cleanMu: number[] = [];
  for (const value of mu) {
    const item = finite(value);
    if (item == null) return { weights: null, variance: null, achievedReturn: null, order: null, note: 'Rendite —' };
    cleanMu.push(item);
  }
  const cleanCov: number[][] = [];
  for (let i = 0; i < n; i++) {
    const row = cov[i];
    if (!row || row.length !== n) return { weights: null, variance: null, achievedReturn: null, order: null, note: 'Kovarianz —' };
    const cleanRow: number[] = [];
    for (let j = 0; j < n; j++) {
      const item = finite(row[j]);
      if (item == null) return { weights: null, variance: null, achievedReturn: null, order: null, note: 'Kovarianz —' };
      cleanRow.push(item);
    }
    cleanCov.push(cleanRow);
  }

  let best: number[] | null = null;
  let bestVariance = Number.POSITIVE_INFINITY;
  let bestReturn = 0;
  const weights = new Array<number>(n).fill(0);
  const walk = (index: number, left: number) => {
    if (index === n - 1) {
      weights[index] = left * grid;
      let ret = 0;
      for (let i = 0; i < n; i++) ret += weights[i]! * cleanMu[i]!;
      if (ret + 1e-9 >= goal) {
        const variance = varianceOf(cleanCov, weights);
        if (variance < bestVariance) {
          bestVariance = variance;
          bestReturn = ret;
          best = weights.slice();
        }
      }
      return;
    }
    for (let unit = 0; unit <= left; unit++) {
      weights[index] = unit * grid;
      walk(index + 1, left - unit);
    }
  };
  walk(0, units);
  if (!best) return { weights: null, variance: null, achievedReturn: null, order: null, note: 'kein Portfolio trifft die Zielrendite' };
  return { weights: best, variance: bestVariance, achievedReturn: bestReturn, order: null, note: 'Papier-Raster, keine Order' };
}
