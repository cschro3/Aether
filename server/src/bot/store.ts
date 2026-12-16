import fs from 'node:fs';
import path from 'node:path';
import { emptyLedger, pushLog } from './accounting.js';
import { defaultConfig, sanitizeConfig } from './config.js';
import { emptyShadow } from './shadow.js';
import { emptySimulation } from './simulate.js';
import type { BotConfig, Ledger, PatternBook, PatternDecision, PatternBet, PendingLive, PersistedState, QuantumBook, QuantumRun, ShadowAccount, ShadowBet, ShadowBook, SimulationBook, SimulationRun } from '../types.js';

function defaultState(now = Date.now()): PersistedState {
  const config = defaultConfig();
  return {
    version: 1,
    mode: 'paper',
    halted: false,
    replayed: false,
    liveInitialized: false,
    pendingLive: null,
    config,
    paper: emptyLedger(config.initialCash, now),
    live: emptyLedger(config.liveBudget, now),
    pattern: emptyPattern(),
    simulation: emptySimulation(now),
    quantum: emptyQuantum(),
    shadow: emptyShadow(config.initialCash),
  };
}

export function emptyQuantum(): QuantumBook {
  return { latest: null };
}

export function emptyPattern(): PatternBook {
  return { open: [], decisions: [], seen: [] };
}

function asLedger(raw: unknown, fallback: Ledger): Ledger {
  if (!raw || typeof raw !== 'object') return fallback;
  const r = raw as Partial<Ledger>;
  if (typeof r.cash !== 'number' || !Number.isFinite(r.cash)) return fallback;
  return {
    ...fallback,
    baseline: finite(r.baseline, fallback.baseline),
    cash: r.cash,
    positions: r.positions && typeof r.positions === 'object' ? r.positions : {},
    orders: Array.isArray(r.orders) ? r.orders.slice(-80) : [],
    fills: Array.isArray(r.fills) ? r.fills.slice(-400) : [],
    wins: finite(r.wins, 0),
    losses: finite(r.losses, 0),
    realizedPnl: finite(r.realizedPnl, 0),
    realizedByAgent: r.realizedByAgent && typeof r.realizedByAgent === 'object' ? r.realizedByAgent : {},
    feesPaid: finite(r.feesPaid, 0),
    equityCurve: Array.isArray(r.equityCurve) ? r.equityCurve.slice(-720) : fallback.equityCurve,
    log: Array.isArray(r.log) ? r.log.slice(-250) : [],
    day: typeof r.day === 'string' ? r.day : fallback.day,
    dayStartEquity: finite(r.dayStartEquity, fallback.dayStartEquity),
    dailyHalt: Boolean(r.dailyHalt),
    grid: r.grid && typeof r.grid === 'object' ? r.grid : {},
    notes: r.notes && typeof r.notes === 'object' ? r.notes : {},
    handled: r.handled && typeof r.handled === 'object' ? r.handled : {},
    liveOrdersToday: finite(r.liveOrdersToday, 0),
    liveOrdersDay: typeof r.liveOrdersDay === 'string' ? r.liveOrdersDay : fallback.liveOrdersDay,
  };
}

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function normalizeState(raw: unknown): PersistedState {
  const base = defaultState();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Partial<PersistedState>;
  if (r.version !== 1) return base;
  const configResult = sanitizeConfig(r.config);
  const config: BotConfig = configResult.ok ? configResult.config : base.config;
  const state: PersistedState = {
    version: 1,
    mode: r.mode === 'live' ? 'live' : 'paper',
    halted: Boolean(r.halted),
    replayed: Boolean(r.replayed),
    liveInitialized: Boolean(r.liveInitialized),
    pendingLive: isPending(r.pendingLive) ? r.pendingLive : null,
    config,
    paper: asLedger(r.paper, emptyLedger(config.initialCash, Date.now())),
    live: asLedger(r.live, emptyLedger(config.liveBudget, Date.now())),
    pattern: asPattern(r.pattern),
    simulation: asSimulation(r.simulation),
    quantum: asQuantum(r.quantum),
    shadow: asShadow(r.shadow, config.initialCash),
  };
  if (state.pendingLive) {
    state.halted = true;
    const p = state.pendingLive;
    pushLog(
      state.mode === 'live' ? state.live : state.paper,
      'risk',
      `Möglicherweise nicht verbuchte Live-Order (${p.side} ${p.symbol}, Menge ${p.qty}). Bot gestoppt. Bitte die Börse prüfen, bevor du fortsetzt.`,
      Date.now(),
    );
    state.pendingLive = null;
  }
  return state;
}

function asPattern(raw: unknown): PatternBook {
  const empty = emptyPattern();
  if (!raw || typeof raw !== 'object') return empty;
  const book = raw as Partial<PatternBook>;
  return {
    open: Array.isArray(book.open) ? book.open.filter(isBet).slice(-20) : [],
    decisions: Array.isArray(book.decisions) ? book.decisions.filter(isDecision).slice(-40) : [],
    seen: Array.isArray(book.seen) ? book.seen.filter((item) => typeof item === 'string').slice(-400) : [],
  };
}

function isBet(value: unknown): value is PatternBet {
  if (!value || typeof value !== 'object') return false;
  const bet = value as Partial<PatternBet>;
  return typeof bet.id === 'string' && typeof bet.symbol === 'string' && (bet.window === '15m' || bet.window === '1h') && typeof bet.shares === 'number' && typeof bet.cost === 'number';
}

function isDecision(value: unknown): value is PatternDecision {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<PatternDecision>;
  return typeof row.id === 'string' && typeof row.symbol === 'string' && typeof row.reason === 'string';
}

function asSimulation(raw: unknown): SimulationBook {
  const empty = emptySimulation();
  if (!raw || typeof raw !== 'object') return empty;
  const book = raw as Partial<SimulationBook>;
  return {
    day: typeof book.day === 'string' ? book.day : empty.day,
    simulated: nonNegative(book.simulated),
    executed: nonNegative(book.executed),
    rejected: nonNegative(book.rejected),
    latest: isRun(book.latest) ? book.latest : null,
  };
}

function nonNegative(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function isRun(value: unknown): value is SimulationRun {
  if (!value || typeof value !== 'object') return false;
  const run = value as Partial<SimulationRun>;
  return (
    typeof run.id === 'string' &&
    typeof run.symbol === 'string' &&
    (run.kind === 'spot' || run.kind === 'binary') &&
    (run.verdict === 'pass' || run.verdict === 'reject') &&
    typeof run.reason === 'string' &&
    Array.isArray(run.fan) &&
    Array.isArray(run.bins)
  );
}

function asQuantum(raw: unknown): QuantumBook {
  if (!raw || typeof raw !== 'object') return emptyQuantum();
  const latest = (raw as Partial<QuantumBook>).latest;
  return { latest: isQuantumRun(latest) ? latest : null };
}

function isQuantumRun(value: unknown): value is QuantumRun {
  if (!value || typeof value !== 'object') return false;
  const run = value as Partial<QuantumRun>;
  return (
    typeof run.at === 'number' &&
    Array.isArray(run.symbols) &&
    run.symbols.length === 6 &&
    Array.isArray(run.chosenSymbols) &&
    typeof run.hit === 'boolean' &&
    Array.isArray(run.marginal) &&
    run.marginal.length === 6 &&
    Array.isArray(run.top) &&
    typeof run.chosenProbability === 'number'
  );
}

function asShadow(raw: unknown, baseline: number): ShadowBook {
  const empty = emptyShadow(baseline);
  if (!raw || typeof raw !== 'object') return empty;
  const book = raw as Partial<ShadowBook>;
  return {
    baseline: finite(book.baseline, baseline),
    seen: nonNegative(book.seen),
    streng: asShadowAccount(book.streng, baseline),
    locker: asShadowAccount(book.locker, baseline),
    anzeigen: asShadowAccount(book.anzeigen, baseline),
  };
}

function asShadowAccount(raw: unknown, cash: number): ShadowAccount {
  if (!raw || typeof raw !== 'object') {
    return { cash, positions: {}, bets: [], entries: 0, wins: 0, losses: 0, realized: 0, fees: 0 };
  }
  const account = raw as Partial<ShadowAccount>;
  const positions: ShadowAccount['positions'] = {};
  if (account.positions && typeof account.positions === 'object') {
    for (const [symbol, pos] of Object.entries(account.positions)) {
      if (pos && typeof pos === 'object' && typeof pos.qty === 'number' && typeof pos.costBasis === 'number') positions[symbol] = pos;
    }
  }
  const bets = Array.isArray(account.bets) ? account.bets.filter(isShadowBet).slice(-40) : [];
  return {
    cash: finite(account.cash, cash),
    positions,
    bets,
    entries: nonNegative(account.entries),
    wins: nonNegative(account.wins),
    losses: nonNegative(account.losses),
    realized: finite(account.realized, 0),
    fees: finite(account.fees, 0),
  };
}

function isShadowBet(value: unknown): value is ShadowBet {
  if (!value || typeof value !== 'object') return false;
  const bet = value as Partial<ShadowBet>;
  return typeof bet.symbol === 'string' && typeof bet.windowStart === 'number' && typeof bet.windowEnd === 'number' && (bet.side === 'up' || bet.side === 'down') && typeof bet.shares === 'number' && typeof bet.cost === 'number';
}

function isPending(value: unknown): value is PendingLive {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<PendingLive>;
  return typeof v.id === 'string' && (v.side === 'buy' || v.side === 'sell') && typeof v.symbol === 'string' && typeof v.qty === 'number' && typeof v.ts === 'number';
}

export class Store {
  readonly file: string;
  state: PersistedState;
  private timer: NodeJS.Timeout | null = null;

  constructor(dir: string) {
    this.file = path.join(dir, 'state.json');
    this.state = this.read();
  }

  private read(): PersistedState {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as unknown;
      return normalizeState(raw);
    } catch {
      return defaultState();
    }
  }

  saveNow(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state));
    fs.renameSync(tmp, this.file);
  }

  saveSoon(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      try {
        this.saveNow();
      } catch (error) {
        console.error('[aether] Speichern fehlgeschlagen', error instanceof Error ? error.message : error);
      }
    }, 800);
  }
}
