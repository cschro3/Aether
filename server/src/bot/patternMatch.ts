import { dtw, nadarayaWatson, pathStats, standardize } from './dtw.js';
import type { PatternWindow } from '../types.js';

export const PATTERN_SYMBOLS = ['BTC', 'ETH', 'SOL', 'XRP', 'LINK'] as const;
export type PatternSymbol = (typeof PATTERN_SYMBOLS)[number];

export interface WindowSpec {
  id: PatternWindow;
  minutes: number;
  /** Länge des verglichenen Pfads in Minuten (und Anzahl der Returns). */
  elapsed: number;
}

/** Ein Entscheid je Fenster: 5 Minuten vor Schluss bzw. 20 Minuten vor Schluss. */
export const WINDOW_SPECS: WindowSpec[] = [
  { id: '15m', minutes: 15, elapsed: 10 },
  { id: '1h', minutes: 60, elapsed: 40 },
];

/** Feste Vorfilter. Nicht am Testzeitraum justiert. */
export const MATCH_LIMITS = {
  band: 3,
  keep: 60,
  maxScan: 400,
  /** |ln(vol_hist / vol_query)| darf höchstens das sein (Faktor 4). */
  volTol: Math.log(4),
  /** |Abstand zum Open, log| . */
  distTol: 0.02,
  warmupMs: 14 * 24 * 60 * 60 * 1000,
};

export interface PriceSeries {
  t: number[];
  o: number[];
  c: number[];
}

export interface HistWindow {
  start: number;
  end: number;
  up: 0 | 1;
  vol: number;
  dist: number;
  z: Float64Array;
}

export interface RankedMatch {
  d: number;
  up: 0 | 1;
  start: number;
  end: number;
}

export function openContractValue(open: { shares: number; mark: number; ask: number }[]): number {
  let sum = 0;
  for (const bet of open) sum += bet.shares * (bet.mark > 0 ? bet.mark : bet.ask);
  return sum;
}

export function specOf(id: PatternWindow): WindowSpec {
  return WINDOW_SPECS.find((item) => item.id === id)!;
}

export function alignWindow(ts: number, minutes: number): number {
  const ms = minutes * 60_000;
  return Math.floor(ts / ms) * ms;
}

function indexAt(series: PriceSeries, ts: number): number {
  let lo = 0;
  let hi = series.t.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const value = series.t[mid]!;
    if (value === ts) return mid;
    if (value < ts) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

function contiguous(series: PriceSeries, from: number, count: number): boolean {
  if (from < 0 || from + count > series.t.length) return false;
  for (let i = from; i < from + count - 1; i++) {
    if (series.t[i + 1]! - series.t[i]! !== 60_000) return false;
  }
  return true;
}

/** Pfad bis zum Checkpoint und das Ergebnis des ganzen Fensters, nur aus der Vergangenheit. Nur uhrzeit-ausgerichtete Fenster. */
export function buildLibrary(series: PriceSeries, spec: WindowSpec): HistWindow[] {
  const out: HistWindow[] = [];
  const span = spec.minutes;
  const spanMs = span * 60_000;
  for (let i = 0; i + span <= series.t.length; ) {
    const start = series.t[i]!;
    if (start % spanMs !== 0 || !contiguous(series, i, span)) {
      i += 1;
      continue;
    }
    const open = series.o[i]!;
    const prices = new Float64Array(spec.elapsed + 1);
    prices[0] = open;
    for (let k = 1; k <= spec.elapsed; k++) prices[k] = series.c[i + k - 1]!;
    const stats = pathStats(prices);
    const z = stats ? standardize(stats.returns) : null;
    if (!stats || !z) {
      i += span;
      continue;
    }
    const close = series.c[i + span - 1]!;
    out.push({
      start,
      end: start + spanMs,
      up: close > open ? 1 : 0,
      vol: stats.vol,
      dist: stats.dist,
      z,
    });
    i += span;
  }
  return out;
}

export function queryAt(series: PriceSeries, start: number, spec: WindowSpec): { vol: number; dist: number; z: Float64Array; open: number } | null {
  const index = indexAt(series, start);
  if (index < 0 || !contiguous(series, index, spec.elapsed)) return null;
  const open = series.o[index]!;
  const prices = new Float64Array(spec.elapsed + 1);
  prices[0] = open;
  for (let k = 1; k <= spec.elapsed; k++) prices[k] = series.c[index + k - 1]!;
  const stats = pathStats(prices);
  if (!stats) return null;
  const z = standardize(stats.returns);
  if (!z) return null;
  return { vol: stats.vol, dist: stats.dist, z, open };
}

/** Anzahl der Bibliotheksfenster, die vor `queryStart` geendet haben. */
export function historyEnd(library: HistWindow[], queryStart: number): number {
  let hi = library.length;
  while (hi > 0 && library[hi - 1]!.end > queryStart) hi -= 1;
  return hi;
}

const scanCheap = new Float64Array(MATCH_LIMITS.maxScan);
const scanAt = new Int32Array(MATCH_LIMITS.maxScan);

function siftUp(size: number): void {
  let i = size;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (scanCheap[parent]! >= scanCheap[i]!) break;
    const cheap = scanCheap[parent]!;
    scanCheap[parent] = scanCheap[i]!;
    scanCheap[i] = cheap;
    const at = scanAt[parent]!;
    scanAt[parent] = scanAt[i]!;
    scanAt[i] = at;
    i = parent;
  }
}

function siftDown(heapSize: number): void {
  let i = 0;
  for (;;) {
    let largest = i;
    const left = i * 2 + 1;
    const right = left + 1;
    if (left < heapSize && scanCheap[left]! > scanCheap[largest]!) largest = left;
    if (right < heapSize && scanCheap[right]! > scanCheap[largest]!) largest = right;
    if (largest === i) break;
    const cheap = scanCheap[i]!;
    scanCheap[i] = scanCheap[largest]!;
    scanCheap[largest] = cheap;
    const at = scanAt[i]!;
    scanAt[i] = scanAt[largest]!;
    scanAt[largest] = at;
    i = largest;
  }
}

export function rankMatches(
  query: { vol: number; dist: number; z: Float64Array },
  past: HistWindow[],
  until = past.length,
  band = MATCH_LIMITS.band,
): RankedMatch[] {
  if (!(query.vol > 0)) return [];
  const stop = Math.min(until, past.length);
  let heapSize = 0;
  for (let i = 0; i < stop; i++) {
    const item = past[i]!;
    if (!(item.vol > 0)) continue;
    const volGap = Math.abs(Math.log(item.vol / query.vol));
    const distGap = Math.abs(item.dist - query.dist);
    if (volGap > MATCH_LIMITS.volTol || distGap > MATCH_LIMITS.distTol) continue;
    const cheap = (volGap / MATCH_LIMITS.volTol) ** 2 + (distGap / MATCH_LIMITS.distTol) ** 2;
    if (heapSize < MATCH_LIMITS.maxScan) {
      scanCheap[heapSize] = cheap;
      scanAt[heapSize] = i;
      siftUp(heapSize);
      heapSize += 1;
    } else if (cheap < scanCheap[0]!) {
      scanCheap[0] = cheap;
      scanAt[0] = i;
      siftDown(heapSize);
    }
  }
  const ranked: RankedMatch[] = [];
  const keep = MATCH_LIMITS.keep;
  for (let i = 0; i < heapSize; i++) {
    const item = past[scanAt[i]!]!;
    const limit = ranked.length >= keep ? ranked[keep - 1]!.d : Number.POSITIVE_INFINITY;
    const distance = dtw(query.z, item.z, band, limit);
    if (!Number.isFinite(distance) || distance > limit) continue;
    let at = ranked.length;
    while (at > 0 && ranked[at - 1]!.d > distance) at -= 1;
    ranked.splice(at, 0, { d: distance, up: item.up, start: item.start, end: item.end });
    if (ranked.length > keep) ranked.length = keep;
  }
  return ranked;
}

export interface ScoredWindow {
  start: number;
  end: number;
  pUp: number;
  nEff: number;
  up: 0 | 1;
  matches: number;
}

/** Walk-forward: nur Fenster, die vor dem Query-Start geendet haben. */
export function walkForward(series: PriceSeries, spec: WindowSpec, bandwidth: number, warmupMs = MATCH_LIMITS.warmupMs): ScoredWindow[] {
  const library = buildLibrary(series, spec);
  if (!series.t.length) return [];
  const first = series.t[0]! + warmupMs;
  const scored: ScoredWindow[] = [];
  let pastEnd = 0;
  for (const item of library) {
    while (pastEnd < library.length && library[pastEnd]!.end <= item.start) pastEnd += 1;
    if (item.start < first) continue;
    const query = queryAt(series, item.start, spec);
    if (!query) continue;
    const matches = rankMatches(query, library, pastEnd);
    if (!matches.length) continue;
    const kernel = nadarayaWatson(matches.map((match) => ({ d: match.d, y: match.up })), bandwidth);
    if (!kernel) continue;
    scored.push({
      start: item.start,
      end: item.end,
      pUp: kernel.pUp,
      nEff: kernel.nEff,
      up: item.up,
      matches: matches.length,
    });
  }
  return scored;
}
