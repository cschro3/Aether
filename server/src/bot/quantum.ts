import type { Candle, QuantumRun } from '../types.js';

const SQRT2 = Math.SQRT1_2;

/**
 * Zustandsvektor auf diesem Rechner. 6 Qubits sind 64 Amplituden.
 * Das ist kein Quantencomputer.
 */
export class StateVector {
  readonly n: number;
  readonly size: number;
  readonly re: Float64Array;
  readonly im: Float64Array;

  constructor(n: number) {
    if (!Number.isInteger(n) || n < 1 || n > 8) throw new Error('Qubit-Zahl muss zwischen 1 und 8 liegen.');
    this.n = n;
    this.size = 1 << n;
    this.re = new Float64Array(this.size);
    this.im = new Float64Array(this.size);
  }

  static basis(n: number, index = 0): StateVector {
    const state = new StateVector(n);
    state.re[index] = 1;
    return state;
  }

  /** |+⟩ hoch n. */
  static plus(n: number): StateVector {
    const state = StateVector.basis(n, 0);
    for (let q = 0; q < n; q++) state.h(q);
    return state;
  }

  resetPlus(): void {
    this.re.fill(0);
    this.im.fill(0);
    this.re[0] = 1;
    for (let q = 0; q < this.n; q++) this.h(q);
  }

  norm(): number {
    let sum = 0;
    for (let i = 0; i < this.size; i++) sum += this.re[i]! * this.re[i]! + this.im[i]! * this.im[i]!;
    return Math.sqrt(sum);
  }

  probabilities(): Float64Array {
    const out = new Float64Array(this.size);
    for (let i = 0; i < this.size; i++) out[i] = this.re[i]! * this.re[i]! + this.im[i]! * this.im[i]!;
    return out;
  }

  h(q: number): void {
    const bit = 1 << q;
    const step = bit << 1;
    for (let base = 0; base < this.size; base += step) {
      for (let k = 0; k < bit; k++) {
        const i0 = base + k;
        const i1 = i0 + bit;
        const r0 = this.re[i0]!;
        const m0 = this.im[i0]!;
        const r1 = this.re[i1]!;
        const m1 = this.im[i1]!;
        this.re[i0] = SQRT2 * (r0 + r1);
        this.im[i0] = SQRT2 * (m0 + m1);
        this.re[i1] = SQRT2 * (r0 - r1);
        this.im[i1] = SQRT2 * (m0 - m1);
      }
    }
  }

  x(q: number): void {
    const bit = 1 << q;
    const step = bit << 1;
    for (let base = 0; base < this.size; base += step) {
      for (let k = 0; k < bit; k++) {
        const i0 = base + k;
        const i1 = i0 + bit;
        const r = this.re[i0]!;
        const m = this.im[i0]!;
        this.re[i0] = this.re[i1]!;
        this.im[i0] = this.im[i1]!;
        this.re[i1] = r;
        this.im[i1] = m;
      }
    }
  }

  /** exp(−i θ X / 2). */
  rx(q: number, theta: number): void {
    const c = Math.cos(theta / 2);
    const s = Math.sin(theta / 2);
    const bit = 1 << q;
    const step = bit << 1;
    for (let base = 0; base < this.size; base += step) {
      for (let k = 0; k < bit; k++) {
        const i0 = base + k;
        const i1 = i0 + bit;
        const r0 = this.re[i0]!;
        const m0 = this.im[i0]!;
        const r1 = this.re[i1]!;
        const m1 = this.im[i1]!;
        this.re[i0] = c * r0 + s * m1;
        this.im[i0] = c * m0 - s * r1;
        this.re[i1] = s * m0 + c * r1;
        this.im[i1] = -s * r0 + c * m1;
      }
    }
  }

  cnot(control: number, target: number): void {
    if (control === target) throw new Error('CNOT braucht zwei Qubits.');
    const cBit = 1 << control;
    const tBit = 1 << target;
    for (let i = 0; i < this.size; i++) {
      if ((i & cBit) === 0 || (i & tBit) !== 0) continue;
      const j = i | tBit;
      const r = this.re[i]!;
      const m = this.im[i]!;
      this.re[i] = this.re[j]!;
      this.im[i] = this.im[j]!;
      this.re[j] = r;
      this.im[j] = m;
    }
  }

  /** Multipliziert |x⟩ mit exp(−i φ(x)). */
  phaseBy(phi: (index: number) => number): void {
    for (let i = 0; i < this.size; i++) {
      const p = phi(i);
      const c = Math.cos(p);
      const s = Math.sin(p);
      const r = this.re[i]!;
      const m = this.im[i]!;
      this.re[i] = r * c + m * s;
      this.im[i] = m * c - r * s;
    }
  }
}

export interface QaoaSolve {
  probabilities: number[];
  /** Index mit der höchsten Messwahrscheinlichkeit. Gleichstand: besserer Score, dann kleinerer Index. */
  chosen: number;
  chosenProbability: number;
  optimal: number[];
  optimalScore: number;
  worstScore: number;
  hit: boolean;
  /** (<f> − f_min) / (f_max − f_min). null, wenn alle Bewertungen gleich sind. */
  approximationRatio: number | null;
  expectation: number;
  depth: number;
  iterations: number;
  gammas: number[];
  betas: number[];
}

function expectationOf(probs: ArrayLike<number>, scores: ArrayLike<number>): number {
  let value = 0;
  for (let i = 0; i < probs.length; i++) value += probs[i]! * scores[i]!;
  return value;
}

function pickMode(probs: ArrayLike<number>, scores: ArrayLike<number>): { index: number; probability: number } {
  let index = 0;
  let probability = -1;
  let score = -Infinity;
  for (let i = 0; i < probs.length; i++) {
    const p = probs[i]!;
    const s = scores[i]!;
    if (p > probability + 1e-12 || (Math.abs(p - probability) <= 1e-12 && (s > score + 1e-12 || (Math.abs(s - score) <= 1e-12 && i < index)))) {
      index = i;
      probability = p;
      score = s;
    }
  }
  return { index, probability };
}

function brute(scores: Float64Array): { optimal: number[]; optimalScore: number; worstScore: number } {
  let optimalScore = -Infinity;
  let worstScore = Infinity;
  const optimal: number[] = [];
  for (let i = 0; i < scores.length; i++) {
    const value = scores[i]!;
    if (value > optimalScore + 1e-9) {
      optimalScore = value;
      optimal.length = 0;
      optimal.push(i);
    } else if (Math.abs(value - optimalScore) <= 1e-9) {
      optimal.push(i);
    }
    if (value < worstScore) worstScore = value;
  }
  return { optimal, optimalScore, worstScore };
}

function applyQaoa(state: StateVector, scores: Float64Array, gammas: number[], betas: number[]): void {
  state.resetPlus();
  for (let layer = 0; layer < gammas.length; layer++) {
    const gamma = gammas[layer]!;
    const beta = betas[layer]!;
    state.phaseBy((index) => -gamma * -scores[index]!);
    for (let q = 0; q < state.n; q++) state.rx(q, 2 * beta);
  }
}

/**
 * QAOA für eine diagonale Kostenfunktion. Maximiert den Erwartungswert von `score`.
 * Die Winkel werden auf diesem Rechner gesucht. Deterministisch, ohne Zufallszahlen.
 */
export function qaoaSolve(scoresIn: ArrayLike<number>, depth: number): QaoaSolve {
  const scores = Float64Array.from(scoresIn);
  const n = Math.round(Math.log2(scores.length));
  if (1 << n !== scores.length) throw new Error('Score-Liste muss eine Zweierpotenz sein.');
  if (depth < 1 || depth > 3) throw new Error('QAOA-Tiefe muss 1, 2 oder 3 sein.');
  const state = new StateVector(n);
  let iterations = 0;
  const evalAngles = (gammas: number[], betas: number[]): { value: number; probs: Float64Array } => {
    applyQaoa(state, scores, gammas, betas);
    iterations += 1;
    const probs = state.probabilities();
    return { value: expectationOf(probs, scores), probs };
  };

  let gammas: number[] = [];
  let betas: number[] = [];
  let bestValue = -Infinity;
  let bestProbs: ArrayLike<number> = new Float64Array(scores.length);
  const gammaGrid = 28;
  const betaGrid = 16;
  for (let layer = 0; layer < depth; layer++) {
    const frozenG = gammas.slice();
    const frozenB = betas.slice();
    let layerGamma = Math.PI / 2;
    let layerBeta = Math.PI / 8;
    let layerValue = -Infinity;
    let layerProbs: ArrayLike<number> = bestProbs;
    for (let gi = 0; gi < gammaGrid; gi++) {
      const gamma = (gi / (gammaGrid - 1)) * Math.PI;
      for (let bi = 0; bi < betaGrid; bi++) {
        const beta = (bi / (betaGrid - 1)) * (Math.PI / 2);
        const found = evalAngles([...frozenG, gamma], [...frozenB, beta]);
        if (found.value > layerValue) {
          layerValue = found.value;
          layerGamma = gamma;
          layerBeta = beta;
          layerProbs = found.probs;
        }
      }
    }
    gammas = [...frozenG, layerGamma];
    betas = [...frozenB, layerBeta];
    bestValue = layerValue;
    bestProbs = layerProbs;
    let step = 0.22;
    for (let round = 0; round < 4; round++) {
      for (let k = 0; k < gammas.length; k++) {
        for (const delta of [step, -step]) {
          const trialG = gammas.slice();
          trialG[k] = trialG[k]! + delta;
          const found = evalAngles(trialG, betas);
          if (found.value > bestValue + 1e-12) {
            bestValue = found.value;
            bestProbs = found.probs;
            gammas = trialG;
          }
        }
        for (const delta of [step, -step]) {
          const trialB = betas.slice();
          trialB[k] = trialB[k]! + delta;
          const found = evalAngles(gammas, trialB);
          if (found.value > bestValue + 1e-12) {
            bestValue = found.value;
            bestProbs = found.probs;
            betas = trialB;
          }
        }
      }
      step *= 0.45;
    }
  }

  const { optimal, optimalScore, worstScore } = brute(scores);
  const mode = pickMode(bestProbs, scores);
  const span = optimalScore - worstScore;
  const expectation = expectationOf(bestProbs, scores);
  return {
    probabilities: Array.from(bestProbs),
    chosen: mode.index,
    chosenProbability: mode.probability,
    optimal,
    optimalScore,
    worstScore,
    hit: optimal.includes(mode.index),
    approximationRatio: span < 1e-15 ? null : (expectation - worstScore) / span,
    expectation,
    depth,
    iterations,
    gammas,
    betas,
  };
}

export interface SeriesInput {
  symbol: string;
  candles: Candle[];
}

/** Gemeinsame 1-Minuten-Log-Returns. null, wenn weniger als 30 Minuten für alle Münzen da sind. */
export function alignReturns(series: SeriesInput[], lookback: number): { symbols: string[]; columns: number[][] } | null {
  if (series.length < 2) return null;
  const maps = series.map((item) => {
    const map = new Map<number, number>();
    const candles = item.candles;
    for (let i = 1; i < candles.length; i++) {
      const prev = candles[i - 1]!;
      const cur = candles[i]!;
      if (!(prev.c > 0) || !(cur.c > 0)) continue;
      if (cur.t - prev.t !== 60_000) continue;
      const value = Math.log(cur.c / prev.c);
      if (Number.isFinite(value)) map.set(cur.t, value);
    }
    return map;
  });
  let times: number[] | null = null;
  for (const map of maps) {
    const keys = [...map.keys()];
    times = times == null ? keys : times.filter((t) => map.has(t));
  }
  if (!times || times.length < 30) return null;
  times.sort((a, b) => a - b);
  const used = times.slice(-Math.max(30, lookback));
  if (used.length < 30) return null;
  return {
    symbols: series.map((item) => item.symbol),
    columns: maps.map((map) => used.map((t) => map.get(t)!)),
  };
}

export function meanOf(values: number[]): number {
  let sum = 0;
  for (const value of values) sum += value;
  return sum / values.length;
}

export function covariance(columns: number[][]): { mu: number[]; cov: number[][] } {
  const mu = columns.map(meanOf);
  const width = columns[0]?.length ?? 0;
  const den = width - 1;
  const cov = columns.map(() => columns.map(() => 0));
  if (den <= 0) return { mu, cov };
  for (let i = 0; i < columns.length; i++) {
    for (let j = i; j < columns.length; j++) {
      let sum = 0;
      for (let t = 0; t < width; t++) sum += (columns[i]![t]! - mu[i]!) * (columns[j]![t]! - mu[j]!);
      const value = sum / den;
      cov[i]![j] = value;
      cov[j]![i] = value;
    }
  }
  return { mu, cov };
}

/** Zu maximieren: Ertrag minus Risiko minus Strafe, wenn die Anzahl nicht dem Budget entspricht. */
export function portfolioScores(mu: number[], cov: number[][], budget: number, risk: number): Float64Array {
  const n = mu.length;
  const scores = new Float64Array(1 << n);
  const swing = mu.reduce((sum, value) => sum + Math.abs(value), 0);
  const penalty = swing * 4 + 1e-12;
  for (let bits = 0; bits < scores.length; bits++) {
    let ret = 0;
    let variance = 0;
    let count = 0;
    for (let i = 0; i < n; i++) {
      if ((bits & (1 << i)) === 0) continue;
      count += 1;
      ret += mu[i]!;
      for (let j = 0; j < n; j++) {
        if ((bits & (1 << j)) === 0) continue;
        variance += cov[i]![j]!;
      }
    }
    const gap = count - budget;
    scores[bits] = ret - risk * variance - penalty * gap * gap;
  }
  return scores;
}

export function bitString(index: number, n: number): string {
  let text = '';
  for (let i = 0; i < n; i++) text += index & (1 << i) ? '1' : '0';
  return text;
}

export function symbolsOf(index: number, symbols: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < symbols.length; i++) if (index & (1 << i)) out.push(symbols[i]!);
  return out;
}

function marginals(probs: ArrayLike<number>, n: number): number[] {
  const out = Array.from({ length: n }, () => 0);
  for (let bits = 0; bits < probs.length; bits++) {
    const p = probs[bits]!;
    for (let i = 0; i < n; i++) if (bits & (1 << i)) out[i] += p;
  }
  return out;
}

function correlations(probs: ArrayLike<number>, n: number, mean: number[]): (number | null)[][] {
  const matrix: (number | null)[][] = mean.map(() => mean.map(() => null));
  for (let i = 0; i < n; i++) {
    matrix[i]![i] = 1;
    for (let j = i + 1; j < n; j++) {
      let both = 0;
      for (let bits = 0; bits < probs.length; bits++) {
        if ((bits & (1 << i)) !== 0 && (bits & (1 << j)) !== 0) both += probs[bits]!;
      }
      const vi = mean[i]! * (1 - mean[i]!);
      const vj = mean[j]! * (1 - mean[j]!);
      const value = vi > 1e-12 && vj > 1e-12 ? (both - mean[i]! * mean[j]!) / Math.sqrt(vi * vj) : null;
      matrix[i]![j] = value != null && Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : null;
      matrix[j]![i] = matrix[i]![j]!;
    }
  }
  return matrix;
}

export function signKey(mu: number[]): string {
  return mu.map((value) => (value > 0 ? '+' : value < 0 ? '-' : '0')).join('');
}

export function solvePortfolio(input: {
  symbols: string[];
  columns: number[][];
  budget: number;
  risk: number;
  depth: number;
  at: number;
}): QuantumRun {
  const started = performance.now();
  const { mu, cov } = covariance(input.columns);
  const raw = portfolioScores(mu, cov, input.budget, input.risk);
  let min = Infinity;
  let max = -Infinity;
  for (const value of raw) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const span = max - min;
  const scaled = span < 1e-18 ? raw : Float64Array.from(raw, (value) => (value - min) / span);
  const solved = qaoaSolve(scaled, input.depth);
  const n = input.symbols.length;
  const order = [...solved.probabilities.keys()].sort((a, b) => solved.probabilities[b]! - solved.probabilities[a]! || a - b);
  const top = order.slice(0, 5).map((index) => ({
    bits: bitString(index, n),
    symbols: symbolsOf(index, input.symbols),
    probability: solved.probabilities[index]!,
  }));
  const marginal = marginals(solved.probabilities, n);
  const representative = solved.optimal[0] ?? 0;
  return {
    at: input.at,
    symbols: input.symbols.slice(),
    mu,
    signKey: signKey(mu),
    budget: input.budget,
    risk: input.risk,
    p: solved.depth,
    iterations: solved.iterations,
    elapsedMs: Math.max(0, Math.round(performance.now() - started)),
    chosenBits: bitString(solved.chosen, n),
    chosenSymbols: symbolsOf(solved.chosen, input.symbols),
    chosenProbability: solved.chosenProbability,
    optimalBits: bitString(representative, n),
    optimalSymbols: symbolsOf(representative, input.symbols),
    hit: solved.hit,
    approximationRatio: solved.approximationRatio,
    top,
    marginal,
    correlation: correlations(solved.probabilities, n, marginal),
  };
}

/** 1 für gewählte Münzen und wenn kein Lauf da ist. Sonst die Neigung aus den Einstellungen. */
export function sizeWeight(enabled: boolean, run: { symbols: string[]; chosenSymbols: string[] } | null, symbol: string, tilt: number): number {
  if (!enabled || !run) return 1;
  if (!run.symbols.includes(symbol)) return 1;
  return run.chosenSymbols.includes(symbol) ? 1 : tilt;
}
