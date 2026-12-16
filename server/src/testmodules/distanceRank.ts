/**
 * Welche Distanz setzt die bekannte Nachbarreihe nach vorn.
 * Idee aus ka5par/dtw (GPL-3.0, archiviert, letzter Stand 2021): DTW, eine
 * Korrelationsdistanz und eine zeichenbasierte Ähnlichkeit als KNN-Abstände,
 * ohne PnL. Deren distance_models.py ist nicht kopiert. DTW ist die eigene
 * Funktion aus dem Muster-Agenten. Kein Handel.
 */
import { dtw } from '../bot/dtw.js';
import { finite } from './finite.js';

export interface SeriesRef {
  id: string;
  values: number[] | null;
}

export interface RankSlot {
  id: string | null;
  distance: number | null;
  tie: boolean;
}

export interface RankReport {
  dtw: RankSlot;
  correlation: RankSlot;
  signLcs: RankSlot;
  order: null;
  note: string;
}

function clean(values: number[] | null): number[] | null {
  if (!values || values.length < 2) return null;
  const out: number[] = [];
  for (const value of values) {
    const n = finite(value);
    if (n == null) return null;
    out.push(n);
  }
  return out;
}

function correlationDistance(a: number[], b: number[]): number | null {
  if (a.length !== b.length) return null;
  const n = a.length;
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < n; i++) {
    meanA += a[i]!;
    meanB += b[i]!;
  }
  meanA /= n;
  meanB /= n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const xa = a[i]! - meanA;
    const xb = b[i]! - meanB;
    num += xa * xb;
    da += xa * xa;
    db += xb * xb;
  }
  if (da === 0 || db === 0) return null;
  return 1 - num / Math.sqrt(da * db);
}

function signs(values: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < values.length; i++) {
    const delta = values[i]! - values[i - 1]!;
    out.push(delta > 0 ? 1 : delta < 0 ? -1 : 0);
  }
  return out;
}

function signLcsDistance(a: number[], b: number[]): number | null {
  const left = signs(a);
  const right = signs(b);
  if (!left.length || !right.length) return null;
  const rows = left.length + 1;
  const cols = right.length + 1;
  const dp = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      dp[i]![j] = left[i - 1] === right[j - 1] ? dp[i - 1]![j - 1]! + 1 : Math.max(dp[i - 1]![j]!, dp[i]![j - 1]!);
    }
  }
  const common = dp[left.length]![right.length]!;
  return 1 - common / Math.min(left.length, right.length);
}

function nearest(query: number[], candidates: Array<{ id: string; values: number[] }>, distance: (a: number[], b: number[]) => number | null): RankSlot {
  let bestId: string | null = null;
  let best = Number.POSITIVE_INFINITY;
  let tie = false;
  for (const candidate of candidates) {
    const value = distance(query, candidate.values);
    if (value == null || !Number.isFinite(value)) continue;
    if (value < best - 1e-12) {
      best = value;
      bestId = candidate.id;
      tie = false;
    } else if (Math.abs(value - best) <= 1e-12) tie = true;
  }
  if (bestId == null) return { id: null, distance: null, tie: false };
  return { id: bestId, distance: best, tie };
}

const empty: RankSlot = { id: null, distance: null, tie: false };

export function rankNeighbors(query: number[] | null, candidates: SeriesRef[]): RankReport {
  const left = clean(query);
  const ready = candidates.flatMap((candidate) => {
    const values = clean(candidate.values);
    return values ? [{ id: candidate.id, values }] : [];
  });
  if (!left || !ready.length) {
    return { dtw: empty, correlation: empty, signLcs: empty, order: null, note: 'Reihe —' };
  }
  const band = Math.max(1, left.length - 1);
  return {
    dtw: nearest(left, ready, (a, b) => {
      const value = dtw(a, b, band);
      return Number.isFinite(value) ? value : null;
    }),
    correlation: nearest(left, ready, correlationDistance),
    signLcs: nearest(left, ready, signLcsDistance),
    order: null,
    note: 'nur ein Rang',
  };
}
