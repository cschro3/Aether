/**
 * Dynamic Time Warping und Nadaraya-Watson für den Muster-Agenten.
 *
 * Pfade sind standardisierte Log-Returns. Die DTW-Kosten sind
 *   D(a,b) = (x_a − y_b)² + min[D(a−1,b), D(a,b−1), D(a−1,b−1)]
 * mit Sakoe-Chiba-Band |a−b| ≤ band (Standard 3).
 * Gewichte: w_j = exp[−(D_j − D_min) / h].
 * N_eff = (Σw)² / Σ(w²).
 */

export interface WeightedMatch {
  d: number;
  y: 0 | 1;
}

export function standardize(values: ArrayLike<number>): Float64Array | null {
  const n = values.length;
  if (n < 2) return null;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += values[i]!;
  mean /= n;
  let acc = 0;
  for (let i = 0; i < n; i++) {
    const d = values[i]! - mean;
    acc += d * d;
  }
  const std = Math.sqrt(acc / n);
  if (!(std > 1e-12)) return null;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = (values[i]! - mean) / std;
  return out;
}

/** Log-Returns ln(S_t / S_{t−1}). */
export function logReturns(prices: ArrayLike<number>): number[] | null {
  if (prices.length < 2) return null;
  const out: number[] = [];
  for (let i = 1; i < prices.length; i++) {
    const prev = prices[i - 1]!;
    const cur = prices[i]!;
    if (!(prev > 0) || !(cur > 0)) return null;
    out.push(Math.log(cur / prev));
  }
  return out;
}

export function pathStats(prices: ArrayLike<number>): { returns: number[]; vol: number; dist: number } | null {
  const returns = logReturns(prices);
  if (!returns || returns.length < 2) return null;
  const z = standardize(returns);
  if (!z) return null;
  let acc = 0;
  for (const value of returns) acc += value * value;
  const vol = Math.sqrt(acc / returns.length);
  const dist = Math.log(prices[prices.length - 1]! / prices[0]!);
  return { returns, vol, dist };
}

const DTW_BUF = 128;
const dtwPrev = new Float64Array(DTW_BUF);
const dtwCur = new Float64Array(DTW_BUF);

/**
 * DTW-Distanz zweier gleich langer Reihen. Unendlich, wenn das Band
 * den Endpunkt nicht erreicht oder eine Reihe leer ist.
 * `limit` bricht ab, sobald jede Fortsetzung teurer wäre (Kosten sind ≥ 0).
 * Die Puffer sind nicht reentrant.
 */
export function dtw(x: ArrayLike<number>, y: ArrayLike<number>, band = 3, limit = Number.POSITIVE_INFINITY): number {
  const n = x.length;
  if (n !== y.length || n === 0 || band < 0) return Number.POSITIVE_INFINITY;
  const prev = n + 1 <= DTW_BUF ? dtwPrev : new Float64Array(n + 1);
  const cur = n + 1 <= DTW_BUF ? dtwCur : new Float64Array(n + 1);
  prev.fill(Number.POSITIVE_INFINITY, 0, n + 1);
  prev[0] = 0;
  for (let a = 1; a <= n; a++) {
    cur.fill(Number.POSITIVE_INFINITY, 0, n + 1);
    const lo = Math.max(1, a - band);
    const hi = Math.min(n, a + band);
    const xa = x[a - 1]!;
    let rowMin = Number.POSITIVE_INFINITY;
    for (let b = lo; b <= hi; b++) {
      const cost = (xa - y[b - 1]!) ** 2;
      const best = Math.min(prev[b]!, prev[b - 1]!, cur[b - 1]!);
      const next = cost + best;
      cur[b] = next;
      if (next < rowMin) rowMin = next;
    }
    prev.set(cur.subarray(0, n + 1));
    if (rowMin > limit) return Number.POSITIVE_INFINITY;
  }
  return prev[n]!;
}

export function nadarayaWatson(matches: WeightedMatch[], bandwidth: number): { pUp: number; nEff: number; weights: number[] } | null {
  if (!matches.length || !(bandwidth > 0)) return null;
  let dMin = matches[0]!.d;
  for (const match of matches) if (match.d < dMin) dMin = match.d;
  if (!Number.isFinite(dMin)) return null;
  const weights = new Array<number>(matches.length);
  let sumW = 0;
  let sumWY = 0;
  let sumW2 = 0;
  for (let i = 0; i < matches.length; i++) {
    const weight = Math.exp(-(matches[i]!.d - dMin) / bandwidth);
    weights[i] = weight;
    sumW += weight;
    sumWY += weight * matches[i]!.y;
    sumW2 += weight * weight;
  }
  if (!(sumW > 0) || !(sumW2 > 0)) return null;
  return { pUp: sumWY / sumW, nEff: (sumW * sumW) / sumW2, weights };
}

export interface GateInput {
  pUp: number;
  nEff: number;
  askUp: number;
  askDown: number;
  minNeff: number;
  minEdge: number;
}

export interface GateResult {
  traded: boolean;
  side: 'up' | 'down' | null;
  edge: number | null;
  reason: string;
}

function num(value: number, digits: number): string {
  return value.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** Einstieg nur bei genug effektiver Stichprobe und Edge über dem Ask. */
export function entryGate(input: GateInput): GateResult {
  if (!(input.nEff >= input.minNeff)) {
    return {
      traded: false,
      side: null,
      edge: null,
      reason: `N_eff ${num(input.nEff, 2)} < ${num(input.minNeff, 0)} – übersprungen`,
    };
  }
  const edgeUp = input.pUp - input.askUp;
  const edgeDown = 1 - input.pUp - input.askDown;
  const upOk = edgeUp >= input.minEdge;
  const downOk = edgeDown >= input.minEdge;
  if (!upOk && !downOk) {
    const best = Math.max(edgeUp, edgeDown);
    return {
      traded: false,
      side: null,
      edge: best,
      reason: `Edge ${num(best * 100, 2)} % < ${num(input.minEdge * 100, 2)} % – übersprungen`,
    };
  }
  const side = upOk && (!downOk || edgeUp >= edgeDown) ? 'up' : 'down';
  const edge = side === 'up' ? edgeUp : edgeDown;
  const name = side === 'up' ? 'Auf' : 'Ab';
  return {
    traded: true,
    side,
    edge,
    reason: `${name} · p ${num(input.pUp * 100, 2)} % · Edge ${num(edge * 100, 2)} %`,
  };
}
