export type StrategyId = 'ma_cross' | 'mean_reversion' | 'grid' | 'pattern';

export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface AgentParams {
  fast: number;
  slow: number;
  lookback: number;
  bandK: number;
  stepPct: number;
  levels: number;
}

export interface AgentConfig {
  id: string;
  symbol: string;
  strategy: StrategyId;
  enabled: boolean;
  positionPct: number;
  stopLossPct: number;
  takeProfitPct: number;
  params: AgentParams;
}

export interface PatternConfig {
  enabled: boolean;
  bandwidth: number;
  minNeff: number;
  minEdge: number;
  sizing: 'fixed' | 'kelly';
  fixedStake: number;
  kellyFraction: number;
  maxStake: number;
}

export interface PatternDecision {
  id: string;
  ts: number;
  symbol: string;
  window: '15m' | '1h';
  pUp: number | null;
  nEff: number | null;
  askUp: number | null;
  askDown: number | null;
  edge: number | null;
  side: 'up' | 'down' | null;
  traded: boolean;
  reason: string;
  source: string;
  matches: { d: number; up: boolean }[];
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
  backtest: {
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
    note: string;
    calibration: { from: number; to: number; n: number; predicted: number; realized: number }[];
    runs: {
      entry: number;
      trades: number;
      wins: number;
      hitRate: number | null;
      pnl: number;
      fees: number;
      byWindow: { window: string; trades: number; wins: number; pnl: number }[];
    }[];
    baseline?: { window: string; entry: number; trades: number; wins: number; hitRate: number | null; pnl: number }[];
  } | null;
}

export type SimMode = 'streng' | 'locker' | 'anzeigen';

export interface SimConfig {
  enabled: boolean;
  mode: SimMode;
  paths: number;
  horizonMin: number;
  recentBars: number;
  minWinRate: number;
  minEv: number;
  maxDrawdownPct: number;
}

export interface ShadowModeView {
  entries: number;
  winRate: number | null;
  net: number;
  fees: number;
}

export interface QuantumConfig {
  enabled: boolean;
  depth: number;
  budget: number;
  risk: number;
  lookback: number;
  intervalMin: number;
  tilt: number;
}

export interface QuantumRun {
  at: number;
  symbols: string[];
  p: number;
  iterations: number;
  elapsedMs: number;
  chosenSymbols: string[];
  chosenProbability: number;
  optimalSymbols: string[];
  hit: boolean;
  approximationRatio: number | null;
  top: { bits: string; symbols: string[]; probability: number }[];
  marginal: number[];
  correlation: (number | null)[][];
}

export interface BotConfig {
  initialCash: number;
  feeBps: number;
  slippageBps: number;
  maxOrderNotional: number;
  maxDailyLoss: number;
  liveBudget: number;
  sim?: SimConfig;
  quantum?: QuantumConfig;
  pattern?: PatternConfig;
  agents: AgentConfig[];
}

export interface SimulationRun {
  id: string;
  at: number;
  symbol: string;
  kind: 'spot' | 'binary';
  paths: number;
  horizonMin: number | null;
  winRate: number | null;
  ev: number | null;
  p5: number | null;
  p50: number | null;
  p95: number | null;
  worstDrawdown: number | null;
  worstDrawdownPct: number | null;
  tailEv: number | null;
  verdict: 'pass' | 'reject';
  reason: string;
  bins: number[];
  binMin: number | null;
  binMax: number | null;
  fan: number[];
}

export interface FlowPulse {
  id: number;
  t: number;
  dir: 'in' | 'out';
  kind: 'tick' | 'book' | 'polymarket' | 'sim' | 'order' | 'fill';
  symbol: string;
  amount: number | null;
  pnl: number | null;
}

export interface FlowView {
  perMinute: {
    ticks: number;
    books: number;
    polymarket: number;
    simulations: number;
    orders: number;
    fills: number;
  };
  gains: number;
  losses: number;
  fees: number;
  net: number;
  timeline: { t: number; net: number }[];
  pulses: FlowPulse[];
}

export interface MarketRow {
  symbol: string;
  name: string;
  color: string;
  price: number;
  changePct: number;
  high: number;
  low: number;
  volume: number;
  bid: number;
  ask: number;
  at: number;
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
  origin: 'replay' | 'stream' | 'live';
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
  strategyLabel: string;
  qty: number;
  entry: number;
  stop: number;
  take: number;
  mark: number;
  unrealized: number;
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
  markets: MarketRow[];
  books: Record<string, { bids: [number, number][]; asks: [number, number][] }>;
  candles: Record<string, Candle[]>;
  config: BotConfig;
  account: AccountView;
  agents: AgentView[];
  log: { id: string; ts: number; level: string; text: string }[];
  pattern?: PatternView;
  simulation?: {
    simulated: number;
    executed: number;
    rejected: number;
    mode: SimMode;
    effective: SimMode;
    latest: SimulationRun | null;
  };
  shadow?: {
    seen: number;
    streng: ShadowModeView;
    locker: ShadowModeView;
    anzeigen: ShadowModeView;
  };
  flow?: FlowView;
  quantum?: {
    simulated: true;
    enabled: boolean;
    latest: QuantumRun | null;
  };
}

export const STRATEGY_OPTIONS: { id: StrategyId; label: string }[] = [
  { id: 'ma_cross', label: 'Momentum (GD-Kreuz)' },
  { id: 'mean_reversion', label: 'Mittelwert-Rückkehr' },
  { id: 'grid', label: 'Raster' },
];
