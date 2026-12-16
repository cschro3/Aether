import type { Candle } from '../types.js';
import { num } from '../util.js';

export function parseBinanceKlines(raw: unknown): Candle[] {
  if (!Array.isArray(raw)) return [];
  const out: Candle[] = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const candle = candleFrom(row[0], row[1], row[2], row[3], row[4], row[5]);
    if (candle) out.push(candle);
  }
  return out;
}

export function candleFrom(t: unknown, o: unknown, h: unknown, l: unknown, c: unknown, v: unknown): Candle | null {
  const candle: Candle = { t: num(t), o: num(o), h: num(h), l: num(l), c: num(c), v: num(v) };
  if (![candle.t, candle.o, candle.h, candle.l, candle.c].every((n) => Number.isFinite(n) && n > 0)) return null;
  if (!Number.isFinite(candle.v) || candle.v < 0) candle.v = 0;
  return candle;
}

/** Hängt eine Kerze an oder ersetzt die letzte mit gleicher Öffnungszeit. */
export function upsertCandle(list: Candle[], candle: Candle): { candles: Candle[]; closed: Candle | null } {
  if (!(candle.t > 0) || !(candle.c > 0)) return { candles: list, closed: null };
  if (!list.length) return { candles: [candle], closed: null };
  const last = list[list.length - 1]!;
  if (candle.t < last.t) return { candles: list, closed: null };
  if (candle.t === last.t) {
    const candles = list.slice(0, -1);
    candles.push(candle);
    return { candles, closed: null };
  }
  const candles = list.slice();
  candles.push(candle);
  if (candles.length > 400) candles.shift();
  return { candles, closed: last };
}

export function levels(raw: unknown, descending: boolean): [number, number][] {
  if (!Array.isArray(raw)) return [];
  const out: [number, number][] = [];
  for (const row of raw) {
    if (!Array.isArray(row)) continue;
    const price = num(row[0]);
    const qty = num(row[1]);
    if (price > 0 && qty > 0) out.push([price, qty]);
  }
  out.sort((a, b) => (descending ? b[0] - a[0] : a[0] - b[0]));
  return out.slice(0, 20);
}
