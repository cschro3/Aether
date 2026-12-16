import fs from 'node:fs';
import path from 'node:path';
import { equityOf, patternEntry, patternSettlement, pushLog } from './accounting.js';
import { sizeWeight } from './quantum.js';
import { SIM_MODES, shadowPatternBuy, shadowPatternSettle } from './shadow.js';
import { effectiveSimMode, gateLine, judgeBinary, modeDecisions, noteExecution, noteSimulation, seedFrom } from './simulate.js';
import { entryGate, nadarayaWatson } from './dtw.js';
import {
  PATTERN_SYMBOLS,
  WINDOW_SPECS,
  alignWindow,
  buildLibrary,
  historyEnd,
  openContractValue,
  queryAt,
  rankMatches,
  type HistWindow,
  type PriceSeries,
  type WindowSpec,
} from './patternMatch.js';
import type { Store } from './store.js';
import { fetchMinuteCandles, toSeries, upsertSeries } from '../market/history.js';
import { binaryQuote, sourceLabel } from '../market/polymarket.js';
import type { Candle, PatternBet, PatternBook, PatternConfig, PatternDecision, PatternWindow } from '../types.js';
import { fmt, fmtPx } from '../format.js';
import { nid, redact } from '../util.js';

export { openContractValue };

const HISTORY_DAYS = 90;
const AGENT = 'muster-agent';

export const patternStatus = {
  ready: false,
  loading: false,
  bars: 0,
  error: null as string | null,
};

export interface BacktestRun {
  entry: number;
  trades: number;
  wins: number;
  hitRate: number | null;
  pnl: number;
  fees: number;
  byWindow: { window: string; trades: number; wins: number; pnl: number }[];
}

export interface CalibrationBin {
  from: number;
  to: number;
  n: number;
  predicted: number;
  realized: number;
}

export interface BaselineRun {
  window: string;
  entry: number;
  trades: number;
  wins: number;
  hitRate: number | null;
  pnl: number;
}

export interface BacktestFile {
  generatedAt: string;
  days: number;
  from: string;
  to: string;
  warmupDays: number;
  feeBps: number;
  stake: number;
  bandwidth: number;
  minNeff: number;
  minEdge: number;
  checkpoints: string;
  note: string;
  calibration: CalibrationBin[];
  runs: BacktestRun[];
  baseline?: BaselineRun[];
}

let backtestMtime = -1;
let backtestCache: BacktestFile | null = null;

export function loadBacktest(): BacktestFile | null {
  const file = path.join(process.cwd(), 'server', 'pattern-backtest.json');
  try {
    const mtime = fs.statSync(file).mtimeMs;
    if (mtime === backtestMtime) return backtestCache;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as BacktestFile;
    if (!parsed || !Array.isArray(parsed.runs)) return backtestCache;
    backtestMtime = mtime;
    backtestCache = parsed;
    return parsed;
  } catch {
    return backtestCache;
  }
}

function stakeFor(cfg: PatternConfig, cash: number, maxOrder: number, probability: number, ask: number): number {
  const cap = Math.min(cfg.maxStake, maxOrder);
  if (cfg.sizing === 'kelly') {
    const fraction = ((probability - ask) / (1 - ask)) * cfg.kellyFraction;
    if (!(fraction > 0)) return 0;
    return Math.min(cap, cash * fraction);
  }
  return Math.min(cap, cfg.fixedStake);
}

function remember(book: PatternBook, key: string): void {
  book.seen.push(key);
  if (book.seen.length > 400) book.seen.splice(0, book.seen.length - 400);
}

function pushDecision(book: PatternBook, decision: PatternDecision): void {
  book.decisions.push(decision);
  if (book.decisions.length > 40) book.decisions.splice(0, book.decisions.length - 40);
}

/**
 * Papierhandel auf binären Up/Down-Fenstern. Es werden nie Orders an Polymarket geschickt.
 * Die Abrechnung nutzt den Binance-Schluss gegen den Open, nicht die Polymarket-Resolution.
 */
export class PatternService {
  private readonly series = new Map<string, PriceSeries>();
  private readonly library = new Map<string, HistWindow[]>();
  private readonly libAt = new Map<string, number>();

  constructor(private readonly store: Store) {}

  ingest(symbol: string, candle: Candle): void {
    if (!PATTERN_SYMBOLS.includes(symbol as (typeof PATTERN_SYMBOLS)[number])) return;
    const series = this.series.get(symbol) ?? { t: [], o: [], c: [] };
    upsertSeries(series, candle);
    this.series.set(symbol, series);
    patternStatus.bars = Math.max(patternStatus.bars, series.t.length);
  }

  async loadHistory(days = HISTORY_DAYS): Promise<void> {
    patternStatus.loading = true;
    const end = Date.now();
    const start = end - days * 86_400_000;
    try {
      for (const symbol of PATTERN_SYMBOLS) {
        const candles = await fetchMinuteCandles(symbol, start, end);
        const series = toSeries(candles);
        const live = this.series.get(symbol);
        if (live) {
          for (let i = 0; i < live.t.length; i++) {
            upsertSeries(series, { t: live.t[i]!, o: live.o[i]!, h: live.c[i]!, l: live.c[i]!, c: live.c[i]!, v: 0 });
          }
        }
        this.series.set(symbol, series);
        patternStatus.bars = Math.max(patternStatus.bars, series.t.length);
        console.log(`[aether] Muster-Historie ${symbol}: ${series.t.length} Minuten`);
      }
      patternStatus.ready = PATTERN_SYMBOLS.every((symbol) => (this.series.get(symbol)?.t.length ?? 0) > 1_000);
      patternStatus.error = patternStatus.ready ? null : 'Historie unvollständig.';
    } catch (error) {
      patternStatus.error = redact(error instanceof Error ? error.message : 'Historie fehlgeschlagen');
      console.error('[aether] Muster-Historie:', patternStatus.error);
    } finally {
      patternStatus.loading = false;
    }
  }

  /** Abrechnung und höchstens ein Entscheid je Fenster. Aufruf nur aus der Engine-Warteschlange. */
  async onMinute(symbol: string, now: number): Promise<void> {
    if (!PATTERN_SYMBOLS.includes(symbol as (typeof PATTERN_SYMBOLS)[number])) return;
    this.settle(symbol, now);
    const cfg = this.store.state.config.pattern;
    if (!cfg?.enabled || this.store.state.halted || this.store.state.mode !== 'paper' || !patternStatus.ready) return;
    for (const spec of WINDOW_SPECS) await this.maybeDecide(symbol, spec, now);
  }

  settleAll(now: number): void {
    for (const symbol of PATTERN_SYMBOLS) this.settle(symbol, now);
  }

  private libraryFor(symbol: string, spec: WindowSpec): HistWindow[] {
    const series = this.series.get(symbol);
    if (!series) return [];
    const key = `${symbol}:${spec.id}`;
    const last = series.t[series.t.length - 1] ?? 0;
    const built = this.libAt.get(key) ?? 0;
    if (!this.library.has(key) || last - built >= spec.minutes * 60_000) {
      this.library.set(key, buildLibrary(series, spec));
      this.libAt.set(key, last);
    }
    return this.library.get(key)!;
  }

  private async maybeDecide(symbol: string, spec: WindowSpec, now: number): Promise<void> {
    const series = this.series.get(symbol);
    if (!series?.t.length) return;
    const candleT = series.t[series.t.length - 1]!;
    const start = alignWindow(candleT, spec.minutes);
    const end = start + spec.minutes * 60_000;
    const checkpoint = start + (spec.elapsed - 1) * 60_000;
    if (candleT < checkpoint || candleT >= end) return;
    const key = `${symbol}:${spec.id}:${start}`;
    const book = this.store.state.pattern;
    if (book.seen.includes(key) || book.open.some((bet) => bet.symbol === symbol && bet.window === spec.id && bet.windowStart === start)) return;
    const paper = this.store.state.paper;
    if (paper.dailyHalt) return;

    const query = queryAt(series, start, spec);
    if (!query) {
      this.finish(book, key, decisionShell(symbol, spec, start, end, now, 'Zu wenig lückenlose Minuten für den Pfad.', 'keins'));
      return;
    }
    const library = this.libraryFor(symbol, spec);
    const matches = rankMatches(query, library, historyEnd(library, start));
    if (matches.length < 5) {
      this.finish(book, key, decisionShell(symbol, spec, start, end, now, `Nur ${matches.length} ähnliche Pfade – übersprungen`, 'keins', matches));
      return;
    }
    const cfg = this.store.state.config.pattern;
    const kernel = nadarayaWatson(matches.map((match) => ({ d: match.d, y: match.up })), cfg.bandwidth);
    if (!kernel) {
      this.finish(book, key, decisionShell(symbol, spec, start, end, now, 'Keine Gewichte – übersprungen', 'keins', matches));
      return;
    }
    const quote = await binaryQuote(symbol, spec.id, start, now);
    const gate = entryGate({
      pUp: kernel.pUp,
      nEff: kernel.nEff,
      askUp: quote.askUp,
      askDown: quote.askDown,
      minNeff: cfg.minNeff,
      minEdge: cfg.minEdge,
    });
    const top = matches.slice(0, 8).map((match) => ({ d: match.d, up: match.up === 1 }));
    const base: PatternDecision = {
      id: nid('pat'),
      ts: now,
      symbol,
      window: spec.id,
      windowStart: start,
      windowEnd: end,
      pUp: kernel.pUp,
      nEff: kernel.nEff,
      askUp: quote.askUp,
      askDown: quote.askDown,
      edge: gate.edge,
      side: gate.side,
      traded: false,
      reason: `${gate.reason} · ${sourceLabel(quote.source)}`,
      source: quote.source,
      matches: top,
    };
    if (!gate.traded || !gate.side) {
      this.finish(book, key, base);
      pushLog(paper, 'info', `Muster ${symbol} ${spec.id}: ${base.reason}`, now);
      this.store.saveSoon();
      return;
    }
    const ask = gate.side === 'up' ? quote.askUp : quote.askDown;
    const probability = gate.side === 'up' ? kernel.pUp : 1 - kernel.pUp;
    const quantum = this.store.state.config.quantum;
    const weight = sizeWeight(quantum?.enabled ?? false, this.store.state.quantum?.latest ?? null, symbol, quantum?.tilt ?? 1);
    const stake = stakeFor(cfg, paper.cash, this.store.state.config.maxOrderNotional, probability, ask) * weight;
    const sim = this.store.state.config.sim;
    if (sim?.enabled && stake >= 1 && ask > 0 && ask < 1) {
      const equity = equityOf(paper, {}, this.store.state.config.feeBps, this.store.state.config.slippageBps) + openContractValue(book.open);
      const judged = judgeBinary({
        pWin: probability,
        nEff: kernel.nEff,
        ask,
        stake,
        equity,
        feeBps: this.store.state.config.feeBps,
        paths: sim.paths,
        seed: seedFrom([start, symbol, spec.id, Math.round(stake * 100)]),
        minWinRate: sim.minWinRate,
        minEv: sim.minEv,
        maxDrawdownPct: sim.maxDrawdownPct,
        symbol,
        agentId: AGENT,
        strategy: 'pattern',
        at: now,
      });
      const decisions = modeDecisions(judged, stake, sim);
      const active = effectiveSimMode(sim.mode, this.store.state.mode);
      judged.verdict = decisions[active];
      judged.reason = gateLine(symbol, judged.ev, active, decisions);
      noteSimulation(this.store.state.simulation, judged, now);
      const openPx = series.o[series.t.indexOf(start)] ?? query.open;
      const shadow = this.store.state.shadow;
      if (shadow && openPx > 0) {
        shadow.seen += 1;
        for (const mode of SIM_MODES) {
          if (decisions[mode] !== 'pass') continue;
          shadowPatternBuy(shadow, mode, {
            symbol,
            ask,
            stake,
            feeBps: this.store.state.config.feeBps,
            maxOrder: this.store.state.config.maxOrderNotional,
            now,
            reason: `Muster ${symbol} ${spec.id}`,
            windowStart: start,
            windowEnd: end,
            side: gate.side,
            openPx,
          });
        }
      }
      if (judged.verdict === 'reject') {
        base.reason = `${judged.reason} · ${sourceLabel(quote.source)}`;
        base.traded = false;
        this.finish(book, key, base);
        pushLog(paper, 'risk', `Muster ${symbol} ${spec.id}: ${judged.reason}`, now);
        this.store.saveSoon();
        return;
      }
      pushLog(paper, 'info', `Muster ${symbol} ${spec.id}: ${judged.reason}`, now);
    }
    const openPx = series.o[series.t.indexOf(start)] ?? query.open;
    const reason = `Muster ${symbol} ${labelOf(spec.id)} ${gate.side === 'up' ? 'Auf' : 'Ab'} @ ${fmt(ask, 2)} · p ${fmt(kernel.pUp * 100, 2)} % · N_eff ${fmt(kernel.nEff, 2)} · Edge ${fmt((gate.edge ?? 0) * 100, 2)} % · ${sourceLabel(quote.source)}`;
    const filled = patternEntry(paper, {
      symbol,
      ask,
      stake,
      feeBps: this.store.state.config.feeBps,
      maxOrder: this.store.state.config.maxOrderNotional,
      now,
      reason,
    });
    if (!filled.ok) {
      base.reason = `${filled.error} – übersprungen`;
      this.finish(book, key, base);
      pushLog(paper, 'risk', `Muster ${symbol} ${spec.id}: ${base.reason}`, now);
      this.store.saveSoon();
      return;
    }
    book.open.push({
      id: nid('bet'),
      symbol,
      window: spec.id,
      windowStart: start,
      windowEnd: end,
      side: gate.side,
      ask,
      shares: filled.shares,
      cost: filled.cost,
      fee: filled.fee,
      pUp: kernel.pUp,
      nEff: kernel.nEff,
      edge: gate.edge ?? 0,
      source: quote.source,
      openedAt: now,
      openPx,
      mark: ask,
    });
    base.traded = true;
    base.reason = reason;
    if (this.store.state.config.sim?.enabled) noteExecution(this.store.state.simulation, now);
    this.finish(book, key, base);
    pushLog(paper, 'trade', reason, now);
    this.store.saveSoon();
  }

  private finish(book: PatternBook, key: string, decision: PatternDecision): void {
    remember(book, key);
    pushDecision(book, decision);
    this.store.saveSoon();
  }

  private settle(symbol: string, now: number): void {
    const series = this.series.get(symbol);
    const book = this.store.state.pattern;
    if (!series) return;
    this.settleShadows(symbol, series, now);
    if (!book.open.length) return;
    const paper = this.store.state.paper;
    const stay: PatternBet[] = [];
    let changed = false;
    for (const bet of book.open) {
      if (bet.symbol !== symbol) {
        stay.push(bet);
        continue;
      }
      if (now < bet.windowEnd) {
        stay.push(bet);
        continue;
      }
      const lastT = bet.windowEnd - 60_000;
      const index = series.t.indexOf(lastT);
      const openIndex = series.t.indexOf(bet.windowStart);
      if (index < 0 || openIndex < 0) {
        stay.push(bet);
        continue;
      }
      const open = series.o[openIndex]!;
      const close = series.c[index]!;
      const up = close > open;
      const won = (up && bet.side === 'up') || (!up && bet.side === 'down');
      const pnl = patternSettlement(paper, {
        symbol,
        shares: bet.shares,
        cost: bet.cost,
        fee: bet.fee,
        won,
        now,
        reason: `Muster ${symbol} ${labelOf(bet.window)} Abrechnung ${up ? 'Auf' : 'Ab'} · Open ${fmtPx(open)} · Schluss ${fmtPx(close)}`,
      });
      pushLog(paper, 'trade', `Muster ${symbol} ${labelOf(bet.window)} ${won ? 'getroffen' : 'verloren'} · ${fmt(pnl, 2)} · Binance-Schluss`, now);
      changed = true;
    }
    book.open = stay;
    if (changed) this.store.saveSoon();
  }

  private settleShadows(symbol: string, series: PriceSeries, now: number): void {
    const shadow = this.store.state.shadow;
    if (!shadow) return;
    let changed = false;
    for (const mode of SIM_MODES) {
      const stay = [];
      for (const bet of [...shadow[mode].bets]) {
        if (bet.symbol !== symbol || now < bet.windowEnd) {
          stay.push(bet);
          continue;
        }
        const lastT = bet.windowEnd - 60_000;
        const index = series.t.indexOf(lastT);
        const openIndex = series.t.indexOf(bet.windowStart);
        if (index < 0 || openIndex < 0) {
          stay.push(bet);
          continue;
        }
        const open = series.o[openIndex]!;
        const close = series.c[index]!;
        const up = close > open;
        const won = (up && bet.side === 'up') || (!up && bet.side === 'down');
        shadowPatternSettle(
          shadow,
          mode,
          bet,
          won,
          now,
          `Muster ${symbol} Abrechnung ${up ? 'Auf' : 'Ab'}`,
        );
        changed = true;
      }
      shadow[mode].bets = stay;
    }
    if (changed) this.store.saveSoon();
  }
}

function labelOf(window: PatternWindow): string {
  return window === '15m' ? '15m' : '1h';
}

function decisionShell(
  symbol: string,
  spec: WindowSpec,
  start: number,
  end: number,
  now: number,
  reason: string,
  source: PatternDecision['source'],
  matches: { d: number; up: 0 | 1 }[] = [],
): PatternDecision {
  return {
    id: nid('pat'),
    ts: now,
    symbol,
    window: spec.id,
    windowStart: start,
    windowEnd: end,
    pUp: null,
    nEff: null,
    askUp: null,
    askDown: null,
    edge: null,
    side: null,
    traded: false,
    reason,
    source,
    matches: matches.slice(0, 8).map((match) => ({ d: match.d, up: match.up === 1 })),
  };
}

export { AGENT };
