import { fmt, fmtSigned } from '../format.js';
import { flow } from '../flow.js';
import type { Candle, SimMode, SimulationBook, SimulationRun, StrategyId } from '../types.js';
import { nid, utcDay } from '../util.js';

/**
 * Vorprüfung jedes neuen Kaufs.
 * Spot: Block-Bootstrap der letzten Log-Returns, Ausstieg an Stop, Ziel oder Horizont.
 * Binär: Ziehung aus der Analog-Wahrscheinlichkeit, gestreut mit Varianz p(1−p)/N_eff.
 * Zweitausend Pfade bleiben im Millisekundenbereich und laufen deshalb synchron
 * in der bestehenden Aufgabenkette, nicht im Kurstick.
 */

const MIN_RETURNS = 30;
/** Locker lässt einen Erwartungswert bis −0,05 % des Einsatzes zu. Unabhängig von der Ordergröße. */
export const LOCKER_EV_FRACTION = 0.0005;
export const LOCKER_WIN_RATE = 0.45;

export interface GateMetrics {
  ev: number | null;
  winRate: number | null;
  tailEv: number | null;
  worstDrawdownPct: number | null;
}

export function effectiveSimMode(mode: SimMode, trading: 'paper' | 'live'): SimMode {
  if (trading === 'live' && mode === 'anzeigen') return 'streng';
  return mode;
}

export function simModeLabel(mode: SimMode): string {
  if (mode === 'streng') return 'Streng';
  if (mode === 'locker') return 'Locker';
  return 'Nur anzeigen';
}

export function decideMode(
  metrics: GateMetrics,
  mode: SimMode,
  notional: number,
  limits: { minEv: number; minWinRate: number; maxDrawdownPct: number },
): 'pass' | 'reject' {
  if (mode === 'anzeigen') return 'pass';
  const { ev, winRate, tailEv, worstDrawdownPct } = metrics;
  if (mode === 'locker') {
    const floor = -Math.abs(notional) * LOCKER_EV_FRACTION;
    if (ev == null || !(ev >= floor)) return 'reject';
    if (winRate == null || winRate < LOCKER_WIN_RATE) return 'reject';
    if (tailEv != null && !(tailEv >= floor)) return 'reject';
    if (worstDrawdownPct != null && worstDrawdownPct > limits.maxDrawdownPct) return 'reject';
    return 'pass';
  }
  if (ev == null || !(ev > limits.minEv)) return 'reject';
  if (winRate == null || winRate < limits.minWinRate) return 'reject';
  if (tailEv != null && !(tailEv > limits.minEv)) return 'reject';
  if (worstDrawdownPct != null && worstDrawdownPct > limits.maxDrawdownPct) return 'reject';
  return 'pass';
}

export function modeDecisions(
  metrics: GateMetrics,
  notional: number,
  limits: { minEv: number; minWinRate: number; maxDrawdownPct: number },
): Record<SimMode, 'pass' | 'reject'> {
  return {
    streng: decideMode(metrics, 'streng', notional, limits),
    locker: decideMode(metrics, 'locker', notional, limits),
    anzeigen: decideMode(metrics, 'anzeigen', notional, limits),
  };
}

export function gateLine(symbol: string, ev: number | null, active: SimMode, decisions: Record<SimMode, 'pass' | 'reject'>): string {
  const head = ev == null ? `${symbol}: Simulation zu wenig Kurse` : `${symbol}: Simulation EV ${fmtSigned(ev)}`;
  const acted = decisions[active] === 'pass' ? 'gehandelt' : 'verworfen';
  const differ = (['streng', 'locker', 'anzeigen'] as const).filter((mode) => mode !== active && decisions[mode] !== decisions[active]);
  if (!differ.length) return `${head} → ${simModeLabel(active)}: ${acted}`;
  const who = differ.map(simModeLabel).join(' und ');
  const plural = differ.length > 1;
  const verb = decisions[active] === 'pass' ? (plural ? 'hätten verworfen' : 'hätte verworfen') : plural ? 'hätten gehandelt' : 'hätte gehandelt';
  return `${head} → ${simModeLabel(active)}: ${acted} (${who} ${verb})`;
}
const FAN = 36;
const BINS = 12;

export interface SpotSimInput {
  returns: number[];
  entry: number;
  notional: number;
  equity: number;
  feeBps: number;
  slippageBps: number;
  stopPct: number;
  takePct: number;
  horizon: number;
  paths: number;
  seed: number;
  minWinRate: number;
  minEv: number;
  maxDrawdownPct: number;
  symbol: string;
  agentId: string;
  strategy: StrategyId;
  at: number;
}

export interface BinarySimInput {
  pWin: number;
  nEff: number;
  ask: number;
  stake: number;
  equity: number;
  feeBps: number;
  paths: number;
  seed: number;
  minWinRate: number;
  minEv: number;
  maxDrawdownPct: number;
  symbol: string;
  agentId: string;
  strategy: StrategyId;
  at: number;
}

export function emptySimulation(now = Date.now()): SimulationBook {
  return { day: utcDay(now), simulated: 0, executed: 0, rejected: 0, latest: null };
}

export function logReturns(candles: Candle[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const prev = candles[i - 1]!.c;
    const next = candles[i]!.c;
    if (prev > 0 && next > 0) out.push(Math.log(next / prev));
  }
  return out;
}

/** FNV-1a über die übergebenen Teile. Gleicher Seed, gleiche Pfade. */
export function seedFrom(parts: (string | number)[]): number {
  let hash = 2166136261;
  for (const part of parts) {
    const text = String(part);
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
  }
  return (hash >>> 0) || 1;
}

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function judgeSpot(input: SpotSimInput): SimulationRun {
  const shell = blank(input, 'spot', input.horizon);
  if (!(input.entry > 0) || !(input.notional > 0)) {
    return finish(shell, 'Simulation: Preis fehlt → verworfen');
  }
  if (!(input.equity > 0)) return finish(shell, 'Simulation: kein Eigenkapital → verworfen');
  const horizon = Math.min(Math.max(1, Math.round(input.horizon)), input.returns.length);
  if (input.returns.length < MIN_RETURNS || horizon < 5) {
    return finish(shell, 'Simulation: zu wenig Kurse → verworfen');
  }
  const paths = clampPaths(input.paths);
  const rng = mulberry32(input.seed);
  const slip = input.slippageBps / 10_000;
  const fee = input.feeBps / 10_000;
  const fill = input.entry * (1 + slip);
  const qty = input.notional / fill;
  const cost = input.notional + input.notional * fee;
  const stopPx = fill * (1 - input.stopPct / 100);
  const takePx = fill * (1 + input.takePct / 100);
  const span = input.returns.length - horizon + 1;
  const pnls = new Float64Array(paths);
  const maes = new Float64Array(paths);
  for (let i = 0; i < paths; i++) {
    const start = Math.floor(rng() * span);
    let price = fill;
    let mae = 0;
    let exitPx = 0;
    let closed = false;
    for (let step = 0; step < horizon; step++) {
      price *= Math.exp(input.returns[start + step]!);
      const marked = qty * price * (1 - slip) * (1 - fee) - cost;
      if (marked < mae) mae = marked;
      if (price <= stopPx) {
        exitPx = Math.min(price, stopPx) * (1 - slip);
        closed = true;
        break;
      }
      if (price >= takePx) {
        exitPx = takePx * (1 - slip);
        closed = true;
        break;
      }
    }
    if (!closed) exitPx = price * (1 - slip);
    pnls[i] = qty * exitPx * (1 - fee) - cost;
    maes[i] = mae;
  }
  return score(shell, pnls, maes, null, input);
}

export function judgeBinary(input: BinarySimInput): SimulationRun {
  const shell = blank(input, 'binary', null);
  if (!(input.ask > 0) || input.ask >= 1 || !(input.stake > 0)) {
    return finish(shell, 'Simulation: Preis fehlt → verworfen');
  }
  if (!(input.equity > 0)) return finish(shell, 'Simulation: kein Eigenkapital → verworfen');
  if (!(input.pWin > 0) || input.pWin >= 1 || !(input.nEff > 0)) {
    return finish(shell, 'Simulation: zu wenig Kurse → verworfen');
  }
  const paths = clampPaths(input.paths);
  const rng = mulberry32(input.seed);
  const p = Math.min(1 - 1e-4, Math.max(1e-4, input.pWin));
  const sd = Math.sqrt((p * (1 - p)) / input.nEff);
  const shares = input.stake / input.ask;
  const fee = input.stake * (input.feeBps / 10_000);
  const pnls = new Float64Array(paths);
  const maes = new Float64Array(paths);
  const tails = new Float64Array(paths);
  for (let i = 0; i < paths; i++) {
    const pStar = Math.min(1 - 1e-4, Math.max(1e-4, p + sd * normal(rng)));
    const win = rng() < pStar;
    pnls[i] = win ? shares - input.stake - fee : -input.stake - fee;
    maes[i] = win ? -fee : -(input.stake + fee);
    tails[i] = shares * pStar - input.stake - fee;
  }
  return score(shell, pnls, maes, percentile(sortedCopy(tails), 0.05), input);
}

export function noteSimulation(book: SimulationBook, run: SimulationRun, now: number): void {
  roll(book, now);
  book.simulated += 1;
  if (run.verdict === 'reject') book.rejected += 1;
  book.latest = run;
  flow.sim(run.symbol, now);
}

export function noteExecution(book: SimulationBook, now: number): void {
  roll(book, now);
  book.executed += 1;
}

export function simulationToday(book: SimulationBook, now: number): Pick<SimulationBook, 'simulated' | 'executed' | 'rejected'> {
  if (book.day !== utcDay(now)) return { simulated: 0, executed: 0, rejected: 0 };
  return { simulated: book.simulated, executed: book.executed, rejected: book.rejected };
}

function roll(book: SimulationBook, now: number): void {
  const day = utcDay(now);
  if (book.day === day) return;
  book.day = day;
  book.simulated = 0;
  book.executed = 0;
  book.rejected = 0;
}

function blank(
  input: { symbol: string; agentId: string; strategy: StrategyId; at: number; paths: number },
  kind: SimulationRun['kind'],
  horizonMin: number | null,
): SimulationRun {
  return {
    id: nid('sim'),
    at: input.at,
    symbol: input.symbol,
    agentId: input.agentId,
    strategy: input.strategy,
    kind,
    paths: 0,
    horizonMin,
    winRate: null,
    ev: null,
    p5: null,
    p50: null,
    p95: null,
    worstDrawdown: null,
    worstDrawdownPct: null,
    tailEv: null,
    verdict: 'reject',
    reason: '',
    bins: [],
    binMin: null,
    binMax: null,
    fan: [],
  };
}

function finish(run: SimulationRun, reason: string): SimulationRun {
  run.reason = reason;
  return run;
}

function score(
  run: SimulationRun,
  pnls: Float64Array,
  maes: Float64Array,
  tailEv: number | null,
  gate: { equity: number; minWinRate: number; minEv: number; maxDrawdownPct: number; paths: number },
): SimulationRun {
  const paths = pnls.length;
  let wins = 0;
  let sum = 0;
  for (let i = 0; i < paths; i++) {
    sum += pnls[i]!;
    if (pnls[i]! > 0) wins += 1;
  }
  const ordered = sortedCopy(pnls);
  const draw = sortedCopy(maes);
  const ev = sum / paths;
  const winRate = wins / paths;
  const p5 = percentile(ordered, 0.05);
  const p50 = percentile(ordered, 0.5);
  const p95 = percentile(ordered, 0.95);
  const worst = percentile(draw, 0.05);
  const worstPct = gate.equity > 0 ? (Math.abs(Math.min(0, worst)) / gate.equity) * 100 : null;
  const hist = histogram(pnls, BINS);
  const fan: number[] = [];
  const step = Math.max(1, Math.floor(paths / FAN));
  for (let i = 0; i < paths && fan.length < FAN; i += step) fan.push(pnls[i]!);
  run.paths = paths;
  run.winRate = winRate;
  run.ev = ev;
  run.p5 = p5;
  run.p50 = p50;
  run.p95 = p95;
  run.worstDrawdown = worst;
  run.worstDrawdownPct = worstPct;
  run.tailEv = tailEv;
  run.bins = hist.bins;
  run.binMin = hist.min;
  run.binMax = hist.max;
  run.fan = fan;
  run.verdict = 'pass';
  run.reason = `Simulation: freigegeben · EV ${fmtSigned(ev)} · Treffer ${fmt(winRate * 100, 1)} %`;
  if (!(ev > gate.minEv)) {
    run.verdict = 'reject';
    run.reason = `Simulation: EV ${fmtSigned(ev)} → verworfen`;
  } else if (winRate < gate.minWinRate) {
    run.verdict = 'reject';
    run.reason = `Simulation: Treffer ${fmt(winRate * 100, 1)} % < ${fmt(gate.minWinRate * 100, 1)} % → verworfen`;
  } else if (tailEv != null && !(tailEv > gate.minEv)) {
    run.verdict = 'reject';
    run.reason = `Simulation: EV ${fmtSigned(tailEv)} → verworfen`;
  } else if (worstPct != null && worstPct > gate.maxDrawdownPct) {
    run.verdict = 'reject';
    run.reason = `Simulation: Drawdown ${fmt(worstPct, 2)} % → verworfen`;
  }
  return run;
}

function clampPaths(paths: number): number {
  if (!Number.isFinite(paths)) return 2000;
  return Math.max(200, Math.min(4000, Math.round(paths)));
}

function normal(rng: () => number): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(Math.PI * 2 * v);
}

function sortedCopy(values: Float64Array): number[] {
  const copy = Array.from(values);
  copy.sort((a, b) => a - b);
  return copy;
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const index = (sorted.length - 1) * p;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  if (lo === hi) return sorted[lo]!;
  const weight = index - lo;
  return sorted[lo]! * (1 - weight) + sorted[hi]! * weight;
}

function histogram(values: Float64Array, bins: number): { bins: number[]; min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const value = values[i]!;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const counts = Array.from({ length: bins }, () => 0);
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { bins: counts, min: 0, max: 0 };
  if (min === max) {
    counts[Math.floor(bins / 2)] = values.length;
    return { bins: counts, min, max };
  }
  const span = max - min;
  for (let i = 0; i < values.length; i++) {
    let bin = Math.floor(((values[i]! - min) / span) * bins);
    if (bin >= bins) bin = bins - 1;
    counts[bin]! += 1;
  }
  return { bins: counts, min, max };
}
