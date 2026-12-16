import { COINS } from '../coins.js';
import type { AgentConfig, AgentParams, BotConfig, PatternConfig, QuantumConfig, SimConfig, SimMode, StrategyId } from '../types.js';

const STRATEGIES: StrategyId[] = ['ma_cross', 'mean_reversion', 'grid'];

export function defaultParams(): AgentParams {
  return { fast: 8, slow: 21, lookback: 20, bandK: 1.6, stepPct: 0.35, levels: 4 };
}

function agent(
  symbol: string,
  strategy: StrategyId,
  positionPct: number,
  stopLossPct: number,
  takeProfitPct: number,
  params: Partial<AgentParams>,
): AgentConfig {
  return {
    id: `agent-${symbol.toLowerCase()}`,
    symbol,
    strategy,
    enabled: true,
    positionPct,
    stopLossPct,
    takeProfitPct,
    params: { ...defaultParams(), ...params },
  };
}

export function defaultPattern(): PatternConfig {
  return {
    enabled: true,
    bandwidth: 1,
    minNeff: 25,
    minEdge: 0.05,
    sizing: 'fixed',
    fixedStake: 25,
    kellyFraction: 0.25,
    maxStake: 100,
  };
}

export function defaultSim(): SimConfig {
  return {
    enabled: true,
    paths: 2000,
    horizonMin: 30,
    recentBars: 180,
    minWinRate: 0.52,
    minEv: 0,
    maxDrawdownPct: 1.5,
    mode: 'anzeigen',
  };
}

export function defaultQuantum(): QuantumConfig {
  return {
    enabled: true,
    depth: 2,
    budget: 2,
    risk: 1,
    lookback: 120,
    intervalMin: 5,
    tilt: 0.4,
  };
}

export function defaultConfig(): BotConfig {
  return {
    initialCash: 10_000,
    feeBps: 10,
    slippageBps: 5,
    maxOrderNotional: 1000,
    maxDailyLoss: 400,
    liveBudget: 1000,
    sim: defaultSim(),
    quantum: defaultQuantum(),
    pattern: defaultPattern(),
    agents: [
      agent('BTC', 'ma_cross', 8, 0.9, 1.4, { fast: 8, slow: 21 }),
      agent('ETH', 'ma_cross', 8, 1.0, 1.5, { fast: 8, slow: 21 }),
      agent('SOL', 'mean_reversion', 6, 1.3, 1.1, { lookback: 20, bandK: 1.6 }),
      agent('XRP', 'mean_reversion', 6, 1.3, 1.1, { lookback: 20, bandK: 1.6 }),
      agent('ADA', 'grid', 4, 2.5, 3, { stepPct: 0.35, levels: 4 }),
      agent('LINK', 'grid', 4, 2.5, 3, { stepPct: 0.4, levels: 4 }),
    ],
  };
}

function numField(value: unknown, label: string, min: number, max: number): { ok: true; value: number } | { ok: false; error: string } {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(n)) return { ok: false, error: `${label} ist keine Zahl.` };
  if (n < min || n > max) return { ok: false, error: `${label} muss zwischen ${min} und ${max} liegen.` };
  return { ok: true, value: n };
}

function intField(value: unknown, label: string, min: number, max: number) {
  const parsed = numField(value, label, min, max);
  if (!parsed.ok) return parsed;
  return { ok: true as const, value: Math.round(parsed.value) };
}

export function sanitizeConfig(input: unknown): { ok: true; config: BotConfig } | { ok: false; error: string } {
  if (!input || typeof input !== 'object') return { ok: false, error: 'Konfiguration fehlt.' };
  const raw = input as Partial<BotConfig>;
  const initialCash = numField(raw.initialCash, 'Startkapital', 100, 100_000_000);
  if (!initialCash.ok) return initialCash;
  const feeBps = numField(raw.feeBps, 'Gebühr', 0, 50);
  if (!feeBps.ok) return feeBps;
  const slippageBps = numField(raw.slippageBps, 'Schlupf', 0, 100);
  if (!slippageBps.ok) return slippageBps;
  const maxOrderNotional = numField(raw.maxOrderNotional, 'Maximale Order', 10, 1_000_000);
  if (!maxOrderNotional.ok) return maxOrderNotional;
  const maxDailyLoss = numField(raw.maxDailyLoss, 'Tagesverlust-Limit', 10, 10_000_000);
  if (!maxDailyLoss.ok) return maxDailyLoss;
  const liveBudget = numField(raw.liveBudget, 'Live-Budget', 20, 1_000_000);
  if (!liveBudget.ok) return liveBudget;
  const pattern = sanitizePattern(raw.pattern);
  if (!pattern.ok) return pattern;
  const sim = sanitizeSim(raw.sim);
  if (!sim.ok) return sim;
  const quantum = sanitizeQuantum(raw.quantum);
  if (!quantum.ok) return quantum;
  if (!Array.isArray(raw.agents) || raw.agents.length < 1 || raw.agents.length > 12) {
    return { ok: false, error: 'Es sind 1 bis 12 Agenten erlaubt.' };
  }

  const universe = new Set(COINS.map((c) => c.symbol));
  const seenId = new Set<string>();
  const seenSymbol = new Set<string>();
  const agents: AgentConfig[] = [];

  for (const item of raw.agents) {
    if (!item || typeof item !== 'object') return { ok: false, error: 'Agent ist ungültig.' };
    const a = item as Partial<AgentConfig>;
    const id = typeof a.id === 'string' ? a.id.trim() : '';
    if (!/^[a-z0-9-]{3,40}$/.test(id)) return { ok: false, error: 'Agenten-ID ist ungültig.' };
    if (seenId.has(id)) return { ok: false, error: `Agent ${id} ist doppelt.` };
    seenId.add(id);
    const symbol = typeof a.symbol === 'string' ? a.symbol.toUpperCase() : '';
    if (!universe.has(symbol)) return { ok: false, error: `Unbekanntes Paar ${symbol}.` };
    if (seenSymbol.has(symbol)) return { ok: false, error: `Nur ein Agent je Münze (${symbol}).` };
    seenSymbol.add(symbol);
    if (!STRATEGIES.includes(a.strategy as StrategyId)) return { ok: false, error: 'Unbekannte Strategie.' };
    const strategy = a.strategy as StrategyId;
    const positionPct = numField(a.positionPct, 'Positionsgröße', 1, 50);
    if (!positionPct.ok) return positionPct;
    const stopLossPct = numField(a.stopLossPct, 'Stop-Loss', 0.1, 20);
    if (!stopLossPct.ok) return stopLossPct;
    const takeProfitPct = numField(a.takeProfitPct, 'Take-Profit', 0.1, 50);
    if (!takeProfitPct.ok) return takeProfitPct;
    const p = (a.params ?? {}) as Partial<AgentParams>;
    const fast = intField(p.fast ?? 8, 'Schneller GD', 2, 40);
    if (!fast.ok) return fast;
    const slow = intField(p.slow ?? 21, 'Langsamer GD', 5, 200);
    if (!slow.ok) return slow;
    if (strategy === 'ma_cross' && fast.value >= slow.value) {
      return { ok: false, error: 'Der schnelle GD muss kürzer sein als der langsame.' };
    }
    const lookback = intField(p.lookback ?? 20, 'Fenster', 5, 120);
    if (!lookback.ok) return lookback;
    const bandK = numField(p.bandK ?? 1.6, 'Band k', 0.8, 4);
    if (!bandK.ok) return bandK;
    const stepPct = numField(p.stepPct ?? 0.35, 'Rasterstufe', 0.05, 3);
    if (!stepPct.ok) return stepPct;
    const levels = intField(p.levels ?? 4, 'Stufen', 1, 6);
    if (!levels.ok) return levels;
    agents.push({
      id,
      symbol,
      strategy,
      enabled: Boolean(a.enabled),
      positionPct: positionPct.value,
      stopLossPct: stopLossPct.value,
      takeProfitPct: takeProfitPct.value,
      params: {
        fast: fast.value,
        slow: slow.value,
        lookback: lookback.value,
        bandK: bandK.value,
        stepPct: stepPct.value,
        levels: levels.value,
      },
    });
  }

  return {
    ok: true,
    config: {
      initialCash: initialCash.value,
      feeBps: feeBps.value,
      slippageBps: slippageBps.value,
      maxOrderNotional: maxOrderNotional.value,
      maxDailyLoss: maxDailyLoss.value,
      liveBudget: liveBudget.value,
      sim: sim.value,
      quantum: quantum.value,
      pattern: pattern.value,
      agents,
    },
  };
}

function sanitizeSim(input: unknown): { ok: true; value: SimConfig } | { ok: false; error: string } {
  const base = defaultSim();
  if (input == null) return { ok: true, value: base };
  if (typeof input !== 'object') return { ok: false, error: 'Simulation ist ungültig.' };
  const raw = input as Partial<SimConfig>;
  const paths = intField(raw.paths ?? base.paths, 'Simulationspfade', 200, 4000);
  if (!paths.ok) return paths;
  const horizonMin = intField(raw.horizonMin ?? base.horizonMin, 'Simulationshorizont', 5, 120);
  if (!horizonMin.ok) return horizonMin;
  const recentBars = intField(raw.recentBars ?? base.recentBars, 'Jüngste Kurse', 30, 2000);
  if (!recentBars.ok) return recentBars;
  const minWinRate = numField(raw.minWinRate ?? base.minWinRate, 'Mindest-Treffer', 0, 0.95);
  if (!minWinRate.ok) return minWinRate;
  const minEv = numField(raw.minEv ?? base.minEv, 'Mindest-EV', -100_000, 100_000);
  if (!minEv.ok) return minEv;
  const maxDrawdownPct = numField(raw.maxDrawdownPct ?? base.maxDrawdownPct, 'Maximaler Drawdown', 0.05, 25);
  if (!maxDrawdownPct.ok) return maxDrawdownPct;
  return {
    ok: true,
    value: {
      enabled: raw.enabled == null ? base.enabled : Boolean(raw.enabled),
      paths: paths.value,
      horizonMin: horizonMin.value,
      recentBars: recentBars.value,
      minWinRate: minWinRate.value,
      minEv: minEv.value,
      maxDrawdownPct: maxDrawdownPct.value,
      mode: simMode(raw.mode),
    },
  };
}

function simMode(value: unknown): SimMode {
  if (value === 'streng' || value === 'locker' || value === 'anzeigen') return value;
  return 'anzeigen';
}

function sanitizeQuantum(input: unknown): { ok: true; value: QuantumConfig } | { ok: false; error: string } {
  const base = defaultQuantum();
  if (input == null) return { ok: true, value: base };
  if (typeof input !== 'object') return { ok: false, error: 'Quanten-Kern ist ungültig.' };
  const raw = input as Partial<QuantumConfig>;
  const depth = intField(raw.depth ?? base.depth, 'QAOA-Tiefe', 1, 3);
  if (!depth.ok) return depth;
  const budget = intField(raw.budget ?? base.budget, 'Quanten-Budget', 1, 5);
  if (!budget.ok) return budget;
  const risk = numField(raw.risk ?? base.risk, 'Risikogewicht', 0, 50);
  if (!risk.ok) return risk;
  const lookback = intField(raw.lookback ?? base.lookback, 'Quanten-Fenster', 30, 360);
  if (!lookback.ok) return lookback;
  const intervalMin = intField(raw.intervalMin ?? base.intervalMin, 'Quanten-Intervall', 1, 60);
  if (!intervalMin.ok) return intervalMin;
  const tilt = numField(raw.tilt ?? base.tilt, 'Neigung', 0, 1);
  if (!tilt.ok) return tilt;
  return {
    ok: true,
    value: {
      enabled: raw.enabled == null ? base.enabled : Boolean(raw.enabled),
      depth: depth.value,
      budget: budget.value,
      risk: risk.value,
      lookback: lookback.value,
      intervalMin: intervalMin.value,
      tilt: tilt.value,
    },
  };
}

function sanitizePattern(input: unknown): { ok: true; value: PatternConfig } | { ok: false; error: string } {
  const base = defaultPattern();
  if (input == null) return { ok: true, value: base };
  if (typeof input !== 'object') return { ok: false, error: 'Muster-Agent ist ungültig.' };
  const raw = input as Partial<PatternConfig>;
  const bandwidth = numField(raw.bandwidth ?? base.bandwidth, 'Bandbreite h', 0.05, 20);
  if (!bandwidth.ok) return bandwidth;
  const minNeff = numField(raw.minNeff ?? base.minNeff, 'N_eff-Minimum', 1, 60);
  if (!minNeff.ok) return minNeff;
  const minEdge = numField(raw.minEdge ?? base.minEdge, 'Mindest-Edge', 0, 0.5);
  if (!minEdge.ok) return minEdge;
  const fixedStake = numField(raw.fixedStake ?? base.fixedStake, 'Fester Einsatz', 1, 10_000);
  if (!fixedStake.ok) return fixedStake;
  const kellyFraction = numField(raw.kellyFraction ?? base.kellyFraction, 'Kelly-Anteil', 0.05, 1);
  if (!kellyFraction.ok) return kellyFraction;
  const maxStake = numField(raw.maxStake ?? base.maxStake, 'Maximaler Mustereinsatz', 1, 10_000);
  if (!maxStake.ok) return maxStake;
  const sizing = raw.sizing === 'kelly' ? 'kelly' : 'fixed';
  return {
    ok: true,
    value: {
      enabled: raw.enabled == null ? base.enabled : Boolean(raw.enabled),
      bandwidth: bandwidth.value,
      minNeff: minNeff.value,
      minEdge: minEdge.value,
      sizing,
      fixedStake: fixedStake.value,
      kellyFraction: kellyFraction.value,
      maxStake: maxStake.value,
    },
  };
}

export function strategyLabel(id: StrategyId): string {
  if (id === 'ma_cross') return 'Momentum';
  if (id === 'mean_reversion') return 'Mittelwert';
  if (id === 'pattern') return 'Muster';
  return 'Raster';
}
