import { parseBinanceKlines } from './candles.js';
import type { PriceSeries } from '../bot/patternMatch.js';
import { coinBySymbol } from '../coins.js';
import { fetchJson, sleep } from '../util.js';
import type { Candle } from '../types.js';

const BINANCE = 'https://data-api.binance.vision';

export async function fetchMinuteCandles(symbol: string, startMs: number, endMs: number): Promise<Candle[]> {
  const coin = coinBySymbol(symbol);
  if (!coin) return [];
  const out: Candle[] = [];
  let cursor = startMs;
  while (cursor < endMs) {
    const url = `${BINANCE}/api/v3/klines?symbol=${coin.binance}&interval=1m&limit=1000&startTime=${cursor}`;
    const batch = parseBinanceKlines(await fetchJson(url, 12_000));
    if (!batch.length) break;
    for (const candle of batch) {
      if (candle.t >= endMs || candle.t + 60_000 > endMs) break;
      if (!out.length || out[out.length - 1]!.t !== candle.t) out.push(candle);
    }
    const last = batch[batch.length - 1]!.t;
    if (last + 60_000 <= cursor) break;
    cursor = last + 60_000;
    if (cursor < endMs) await sleep(40);
  }
  return out;
}

export function toSeries(candles: Candle[]): PriceSeries {
  return {
    t: candles.map((candle) => candle.t),
    o: candles.map((candle) => candle.o),
    c: candles.map((candle) => candle.c),
  };
}

export function upsertSeries(series: PriceSeries, candle: Candle): void {
  const n = series.t.length;
  if (!n) {
    series.t.push(candle.t);
    series.o.push(candle.o);
    series.c.push(candle.c);
    return;
  }
  const last = series.t[n - 1]!;
  if (candle.t < last) return;
  if (candle.t === last) {
    series.o[n - 1] = candle.o;
    series.c[n - 1] = candle.c;
    return;
  }
  series.t.push(candle.t);
  series.o.push(candle.o);
  series.c.push(candle.c);
}
