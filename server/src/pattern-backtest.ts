import fs from 'node:fs';
import path from 'node:path';
import { entryGate } from './bot/dtw.js';
import { PATTERN_SYMBOLS, WINDOW_SPECS, walkForward, type ScoredWindow } from './bot/patternMatch.js';
import type { BacktestFile, CalibrationBin } from './bot/pattern.js';
import { fetchMinuteCandles, toSeries } from './market/history.js';
import type { Candle } from './types.js';

const DAYS = 90;
const WARMUP_DAYS = 14;
const FEE_BPS = 10;
const STAKE = 25;
const BANDWIDTH = 1;
const MIN_NEFF = 25;
const MIN_EDGE = 0.05;
const ENTRIES = [0.5, 0.55];

const cacheDir = path.join('/tmp', 'aether-klines');

async function load(symbol: string, start: number, end: number): Promise<Candle[]> {
  fs.mkdirSync(cacheDir, { recursive: true });
  const cached = fs.readdirSync(cacheDir).filter((name) => name.startsWith(`${symbol}-`) && name.endsWith('.json')).sort();
  const file = cached.length ? path.join(cacheDir, cached[cached.length - 1]!) : path.join(cacheDir, `${symbol}-${start}-${end}.json`);
  if (fs.existsSync(file) && cached.length) {
    console.log(`[backtest] Cache ${symbol}`);
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Candle[];
  }
  console.log(`[backtest] lade ${symbol}`);
  const candles = await fetchMinuteCandles(symbol, start, end);
  fs.writeFileSync(file, JSON.stringify(candles));
  console.log(`[backtest] ${symbol}: ${candles.length} Minuten`);
  return candles;
}

function momentum(candles: Candle[], minutes: number, elapsed: number, entry: number, warmupMs: number): { trades: number; wins: number; pnl: number } {
  let trades = 0;
  let wins = 0;
  let pnl = 0;
  const spanMs = minutes * 60_000;
  if (!candles.length) return { trades, wins, pnl };
  const first = candles[0]!.t + warmupMs;
  for (let i = 0; i + minutes <= candles.length; ) {
    const start = candles[i]!.t;
    if (start % spanMs !== 0) {
      i += 1;
      continue;
    }
    let gap = false;
    for (let k = 0; k < minutes - 1; k++) {
      if (candles[i + k + 1]!.t - candles[i + k]!.t !== 60_000) gap = true;
    }
    if (gap) {
      i += 1;
      continue;
    }
    if (start >= first) {
      const open = candles[i]!.o;
      const mid = candles[i + elapsed - 1]!.c;
      const close = candles[i + minutes - 1]!.c;
      const won = (mid > open) === (close > open);
      const fee = (STAKE * FEE_BPS) / 10_000;
      pnl += (won ? STAKE / entry : 0) - STAKE - fee;
      trades += 1;
      wins += won ? 1 : 0;
    }
    i += minutes;
  }
  return { trades, wins, pnl };
}

function binsFor(rows: ScoredWindow[]): CalibrationBin[] {
  const edges = [0, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 1];
  return edges.slice(0, -1).map((from, index) => {
    const to = edges[index + 1]!;
    const group = rows.filter((row) => row.pUp >= from && (index === edges.length - 2 ? row.pUp <= to : row.pUp < to));
    const n = group.length;
    const predicted = n ? group.reduce((sum, row) => sum + row.pUp, 0) / n : 0;
    const realized = n ? group.reduce((sum, row) => sum + row.up, 0) / n : 0;
    return { from, to, n, predicted, realized };
  });
}

function runEntry(rows: ScoredWindow[], entry: number) {
  const byWindow = new Map<string, { window: string; trades: number; wins: number; pnl: number }>([
    ['15m', { window: '15m', trades: 0, wins: 0, pnl: 0 }],
    ['1h', { window: '1h', trades: 0, wins: 0, pnl: 0 }],
  ]);
  let trades = 0;
  let wins = 0;
  let pnl = 0;
  let fees = 0;
  for (const row of rows) {
    const gate = entryGate({ pUp: row.pUp, nEff: row.nEff, askUp: entry, askDown: entry, minNeff: MIN_NEFF, minEdge: MIN_EDGE });
    if (!gate.traded || !gate.side) continue;
    const won = (gate.side === 'up' && row.up === 1) || (gate.side === 'down' && row.up === 0);
    const shares = STAKE / entry;
    const fee = (STAKE * FEE_BPS) / 10_000;
    const tradePnl = (won ? shares : 0) - STAKE - fee;
    trades += 1;
    wins += won ? 1 : 0;
    pnl += tradePnl;
    fees += fee;
    const window = row.end - row.start === 15 * 60_000 ? '15m' : '1h';
    const bucket = byWindow.get(window)!;
    bucket.trades += 1;
    bucket.wins += won ? 1 : 0;
    bucket.pnl += tradePnl;
    byWindow.set(window, bucket);
  }
  return {
    entry,
    trades,
    wins,
    hitRate: trades ? wins / trades : null,
    pnl,
    fees,
    byWindow: [...byWindow.values()],
  };
}

async function main(): Promise<void> {
  const end = Date.now();
  const start = end - DAYS * 86_400_000;
  const scored: ScoredWindow[] = [];
  const baseline = new Map<string, { window: string; entry: number; trades: number; wins: number; pnl: number }>();
  let dataFrom = Number.POSITIVE_INFINITY;
  let dataTo = 0;
  for (const symbol of PATTERN_SYMBOLS) {
    const candles = await load(symbol, start, end);
    if (candles.length) {
      dataFrom = Math.min(dataFrom, candles[0]!.t);
      dataTo = Math.max(dataTo, candles[candles.length - 1]!.t);
    }
    const series = toSeries(candles);
    for (const spec of WINDOW_SPECS) {
      console.log(`[backtest] ${symbol} ${spec.id}`);
      const rows = walkForward(series, spec, BANDWIDTH);
      scored.push(...rows);
      console.log(`[backtest] ${symbol} ${spec.id}: ${rows.length} bewertet`);
      for (const entry of ENTRIES) {
        const key = `${spec.id}:${entry}`;
        const row = momentum(candles, spec.minutes, spec.elapsed, entry, WARMUP_DAYS * 86_400_000);
        const acc = baseline.get(key) ?? { window: spec.id, entry, trades: 0, wins: 0, pnl: 0 };
        acc.trades += row.trades;
        acc.wins += row.wins;
        acc.pnl += row.pnl;
        baseline.set(key, acc);
      }
    }
  }
  const report: BacktestFile = {
    generatedAt: new Date().toISOString(),
    days: DAYS,
    from: new Date(dataFrom).toISOString(),
    to: new Date(dataTo).toISOString(),
    warmupDays: WARMUP_DAYS,
    feeBps: FEE_BPS,
    stake: STAKE,
    bandwidth: BANDWIDTH,
    minNeff: MIN_NEFF,
    minEdge: MIN_EDGE,
    checkpoints: '15m nach 10 Minuten, 1h nach 40 Minuten. Nur frühere, bereits geschlossene Fenster.',
    note: 'Walk-forward auf Binance-1-Minuten-Kerzen, nur uhrzeit-ausgerichtete Fenster. Die ersten 14 Tage sind nur Bibliothek. h=1, N_eff≥25, Edge≥5 Cent, Band 3, 60 Treffer, höchstens 400 DTW-Kandidaten nach Volatilität und Abstand zum Open. Diese Grenzen standen vor dem Lauf fest und wurden nicht am Testzeitraum angepasst. Einstieg zu festem Preis (dieselbe Ask für Auf und Ab), weil historische Polymarket-Bücher fehlen. Gebühr 10 bp auf den Einsatz. Abrechnung: Binance-Schluss über Open = Auf, sonst Ab. Kein Look-ahead. Kalibrierung über alle bewerteten Fenster, nicht nur die Trades. Der Papiergewinn gilt nur, wenn der Kontrakt nach dem bereits gelaufenen Move noch zum Festpreis zu haben ist. Die Vergleichszeile handelt jedes Fenster in Richtung dieser Bewegung, ohne N_eff und ohne Edge.',
    calibration: binsFor(scored),
    runs: ENTRIES.map((entry) => runEntry(scored, entry)),
    baseline: [...baseline.values()].map((row) => ({
      window: row.window,
      entry: row.entry,
      trades: row.trades,
      wins: row.wins,
      hitRate: row.trades ? row.wins / row.trades : null,
      pnl: row.pnl,
    })),
  };
  const target = path.join(process.cwd(), 'server', 'pattern-backtest.json');
  fs.writeFileSync(target, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report.runs, null, 2));
  console.log('Kalibrierung', JSON.stringify(report.calibration, null, 2));
  console.log(`[backtest] geschrieben ${target}`);
}

const invoked = process.argv[1]?.includes('pattern-backtest');
if (invoked) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
