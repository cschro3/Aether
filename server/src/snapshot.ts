import { markValue, equityOf } from './bot/accounting.js';
import { strategyLabel } from './bot/config.js';
import { agentStatusLabel, TradingEngine } from './bot/engine.js';
import { liveConfigStatus } from './bot/live.js';
import { loadBacktest, openContractValue, patternStatus, type BacktestFile } from './bot/pattern.js';
import type { HubView } from './market/hub.js';
import { shadowSummary } from './bot/shadow.js';
import { effectiveSimMode, simulationToday } from './bot/simulate.js';
import type { SimMode } from './types.js';
import { flow, moneyWindow, type FlowRates, type MoneyWindow } from './flow.js';
import type { Fill, PatternDecision, QuantumRun, SimulationRun, StrategyId, WorkingOrder } from './types.js';

export const DISCLAIMER =
  'Keine Finanzberatung. Kryptohandel kann zum vollständigen Verlust des eingesetzten Kapitals führen. Die Strategien sind experimentell und können Verluste erzeugen. Papierhandel simuliert Gebühren und Schlupf, bildet aber nicht jede Börsenbedingung ab. Das Kerzen-Nachspiel und vergangene Ergebnisse sagen nichts über künftige Ergebnisse aus.';

export interface Snapshot {
  now: number;
  source: string;
  sourceLabel: string;
  quote: string;
  ready: boolean;
  stale: boolean;
  mode: 'paper' | 'live';
  sessionArmed: boolean;
  halted: boolean;
  liveConfigured: boolean;
  exchangeId: string | null;
  sandbox: boolean;
  exchangeFree: number | null;
  disclaimer: string;
  markets: HubView['markets'];
  books: HubView['books'];
  candles: HubView['candles'];
  config: TradingEngine['state']['config'];
  account: AccountView;
  agents: AgentView[];
  log: { id: string; ts: number; level: string; text: string }[];
  pattern: PatternView;
  simulation: SimulationView;
  flow: FlowView;
  quantum: QuantumView;
  shadow: ShadowView;
}

export interface QuantumView {
  /** Immer wahr: der Kern läuft auf diesem Rechner, nicht auf einem Quantencomputer. */
  simulated: true;
  enabled: boolean;
  latest: QuantumRun | null;
}

export interface FlowView extends MoneyWindow {
  perMinute: FlowRates;
  pulses: ReturnType<typeof flow.recent>;
}

export interface SimulationView {
  simulated: number;
  executed: number;
  rejected: number;
  mode: SimMode;
  effective: SimMode;
  latest: SimulationRun | null;
}

export interface ShadowModeView {
  entries: number;
  winRate: number | null;
  net: number;
  fees: number;
}

export interface ShadowView {
  seen: number;
  streng: ShadowModeView;
  locker: ShadowModeView;
  anzeigen: ShadowModeView;
}

export interface PatternView {
  enabled: boolean;
  ready: boolean;
  loading: boolean;
  bars: number;
  error: string | null;
  realized: number;
  fees: number;
  wins: number;
  losses: number;
  open: {
    symbol: string;
    window: string;
    side: 'up' | 'down';
    ask: number;
    cost: number;
    source: string;
    windowEnd: number;
  }[];
  decisions: PatternDecision[];
  backtest: BacktestFile | null;
}

export interface AccountView {
  baseline: number;
  cash: number;
  equity: number;
  realized: number;
  unrealized: number;
  dailyPnl: number;
  dailyHalt: boolean;
  fees: number;
  wins: number;
  losses: number;
  winRate: number | null;
  replayFills: number;
  streamFills: number;
  liveFills: number;
  fills: FillView[];
  orders: OrderView[];
  positions: PositionView[];
  equityCurve: { t: number; equity: number }[];
}

export interface FillView {
  id: string;
  ts: number;
  symbol: string;
  strategy: StrategyId;
  strategyLabel: string;
  side: 'buy' | 'sell';
  qty: number;
  price: number;
  fee: number;
  realizedPnl: number | null;
  reason: string;
  origin: Fill['origin'];
}

export interface OrderView {
  id: string;
  ts: number;
  symbol: string;
  side: 'buy' | 'sell';
  limitPrice: number;
  qty: number;
  notional: number;
  reason: string;
  strategyLabel: string;
}

export interface PositionView {
  symbol: string;
  agentId: string;
  strategy: StrategyId;
  strategyLabel: string;
  qty: number;
  entry: number;
  stop: number;
  take: number;
  mark: number;
  unrealized: number;
  openedAt: number;
}

export interface AgentView {
  id: string;
  symbol: string;
  strategy: StrategyId;
  strategyLabel: string;
  enabled: boolean;
  status: string;
  statusLabel: string;
  note: string;
  pnl: number;
  positionPct: number;
  stopLossPct: number;
  takeProfitPct: number;
}

const SOURCE_LABEL: Record<string, string> = {
  'binance-vision': 'Binance',
  okx: 'OKX',
  kraken: 'Kraken',
  coinbase: 'Coinbase',
};

export function buildSnapshot(engine: TradingEngine, hub: HubView, now: number): Snapshot {
  const state = engine.state;
  const ledger = state.mode === 'live' ? state.live : state.paper;
  const marks: Record<string, { bid?: number; price?: number }> = {};
  for (const market of hub.markets) marks[market.symbol] = { bid: market.bid || market.price, price: market.price };
  for (const [symbol, mark] of Object.entries(engine.marks)) {
    if (!marks[symbol]?.price) marks[symbol] = { bid: mark.bid, price: mark.price };
  }
  const patternOpen = state.pattern?.open ?? [];
  const patternValue = state.mode === 'paper' ? openContractValue(patternOpen) : 0;
  const equity = equityOf(ledger, marks, state.config.feeBps, state.config.slippageBps) + patternValue;
  const positions: PositionView[] = Object.values(ledger.positions).map((pos) => {
    const mark = marks[pos.symbol];
    const bid = mark?.bid && mark.bid > 0 ? mark.bid : mark?.price && mark.price > 0 ? mark.price : pos.qty > 0 ? pos.grossCost / pos.qty : 0;
    const unrealized = markValue(pos.qty, bid, state.config.feeBps, state.config.slippageBps) - pos.costBasis;
    return {
      symbol: pos.symbol,
      agentId: pos.agentId,
      strategy: pos.strategy,
      strategyLabel: strategyLabel(pos.strategy),
      qty: pos.qty,
      entry: pos.qty > 0 ? pos.grossCost / pos.qty : 0,
      stop: pos.stopPrice,
      take: pos.takePrice,
      mark: bid,
      unrealized,
      openedAt: pos.openedAt,
    };
  });
  const spotUnrealized = positions.reduce((sum, pos) => sum + pos.unrealized, 0);
  const patternUnrealized = state.mode === 'paper'
    ? patternOpen.reduce((sum, bet) => sum + bet.shares * (bet.mark > 0 ? bet.mark : bet.ask) - bet.cost - bet.fee, 0)
    : 0;
  const unrealized = spotUnrealized + patternUnrealized;
  const closed = ledger.wins + ledger.losses;
  const newest = hub.markets.reduce((max, market) => Math.max(max, market.at), 0);
  const live = liveConfigStatus();
  const agents: AgentView[] = state.config.agents.map((agent) => {
    const pos = positions.find((item) => item.agentId === agent.id);
    const working = ledger.orders.some((order) => order.agentId === agent.id);
    let status = 'beobachtet';
    if (state.halted) status = 'gestoppt';
    else if (!agent.enabled) status = pos ? 'long' : 'aus';
    else if (ledger.dailyHalt && !pos) status = 'pause';
    else if (pos) status = 'long';
    else if (working) status = 'limit';
    const realized = ledger.realizedByAgent[agent.id] ?? 0;
    return {
      id: agent.id,
      symbol: agent.symbol,
      strategy: agent.strategy,
      strategyLabel: strategyLabel(agent.strategy),
      enabled: agent.enabled,
      status,
      statusLabel: agentStatusLabel(status),
      note: ledger.notes[agent.id] ?? 'Wartet auf Kerzen.',
      pnl: realized + (pos?.unrealized ?? 0),
      positionPct: agent.positionPct,
      stopLossPct: agent.stopLossPct,
      takeProfitPct: agent.takeProfitPct,
    };
  });

  return {
    now,
    source: hub.source,
    sourceLabel: SOURCE_LABEL[hub.source] ?? hub.source,
    quote: hub.quote,
    ready: hub.ready,
    stale: hub.ready && newest > 0 && now - newest > 8000,
    mode: state.mode,
    sessionArmed: engine.sessionArmed,
    halted: state.halted,
    liveConfigured: live.configured,
    exchangeId: live.configured ? live.exchangeId : null,
    sandbox: live.sandbox,
    exchangeFree: engine.exchangeFree,
    disclaimer: DISCLAIMER,
    markets: hub.markets,
    books: hub.books,
    candles: hub.candles,
    config: state.config,
    log: ledger.log.slice(-80).reverse(),
    agents,
    account: {
      baseline: ledger.baseline,
      cash: ledger.cash,
      equity,
      realized: ledger.realizedPnl,
      unrealized,
      dailyPnl: equity - ledger.dayStartEquity,
      dailyHalt: ledger.dailyHalt,
      fees: ledger.feesPaid,
      wins: ledger.wins,
      losses: ledger.losses,
      winRate: closed > 0 ? ledger.wins / closed : null,
      replayFills: ledger.fills.filter((fill) => fill.origin === 'replay').length,
      streamFills: ledger.fills.filter((fill) => fill.origin === 'stream').length,
      liveFills: ledger.fills.filter((fill) => fill.origin === 'live').length,
      fills: ledger.fills.slice(-40).reverse().map(fillView),
      orders: ledger.orders.map(orderView),
      positions,
    equityCurve: ledger.equityCurve.slice(-720),
  },
  pattern: patternView(engine),
  simulation: {
    ...simulationToday(state.simulation ?? { day: '', simulated: 0, executed: 0, rejected: 0, latest: null }, now),
    mode: state.config.sim?.mode ?? 'anzeigen',
    effective: effectiveSimMode(state.config.sim?.mode ?? 'anzeigen', state.mode),
    latest: state.simulation?.latest ?? null,
  },
  shadow: shadowView(engine),
  flow: {
    perMinute: flow.perMinute(now),
    ...moneyWindow(ledger.fills, now),
    pulses: flow.recent(),
  },
  quantum: {
    simulated: true,
    enabled: state.config.quantum?.enabled ?? false,
    latest: state.quantum?.latest ?? null,
  },
};
}

function shadowView(engine: TradingEngine): ShadowView {
  const book = engine.state.shadow;
  const blank = { entries: 0, winRate: null, net: 0, fees: 0 };
  if (!book) return { seen: 0, streng: blank, locker: blank, anzeigen: blank };
  return {
    seen: book.seen,
    streng: shadowSummary(book.streng),
    locker: shadowSummary(book.locker),
    anzeigen: shadowSummary(book.anzeigen),
  };
}

function patternView(engine: TradingEngine): PatternView {
  const state = engine.state;
  const book = state.pattern ?? { open: [], decisions: [], seen: [] };
  const sells = state.paper.fills.filter((fill) => fill.strategy === 'pattern' && fill.side === 'sell');
  return {
    enabled: state.config.pattern?.enabled ?? false,
    ready: patternStatus.ready,
    loading: patternStatus.loading,
    bars: patternStatus.bars,
    error: patternStatus.error,
    realized: state.paper.realizedByAgent['muster-agent'] ?? 0,
    fees: state.paper.fills.filter((fill) => fill.agentId === 'muster-agent').reduce((sum, fill) => sum + fill.fee, 0),
    wins: sells.filter((fill) => (fill.realizedPnl ?? 0) > 0).length,
    losses: sells.filter((fill) => (fill.realizedPnl ?? 0) < 0).length,
    open: book.open.map((bet) => ({
      symbol: bet.symbol,
      window: bet.window,
      side: bet.side,
      ask: bet.ask,
      cost: bet.cost,
      source: bet.source,
      windowEnd: bet.windowEnd,
    })),
    decisions: book.decisions.slice(-12).reverse(),
    backtest: loadBacktest(),
  };
}

function fillView(fill: Fill): FillView {
  return {
    id: fill.id,
    ts: fill.ts,
    symbol: fill.symbol,
    strategy: fill.strategy,
    strategyLabel: strategyLabel(fill.strategy),
    side: fill.side,
    qty: fill.qty,
    price: fill.price,
    fee: fill.fee,
    realizedPnl: fill.realizedPnl,
    reason: fill.reason,
    origin: fill.origin,
  };
}

function orderView(order: WorkingOrder): OrderView {
  return {
    id: order.id,
    ts: order.ts,
    symbol: order.symbol,
    side: order.side,
    limitPrice: order.limitPrice,
    qty: order.qty,
    notional: order.notional,
    reason: order.reason,
    strategyLabel: strategyLabel(order.strategy),
  };
}
