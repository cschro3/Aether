export type StrategyId = 'ma_cross' | 'mean_reversion' | 'grid' | 'pattern';
export type Mode = 'paper' | 'live';
export type Origin = 'replay' | 'stream' | 'live';
export type Side = 'buy' | 'sell';

export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface Mark {
  price: number;
  bid: number;
  ask: number;
  at: number;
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
  /** Anteil des Eigenkapitals je Einstieg, in Prozent. Beim Raster je Stufe. */
  positionPct: number;
  stopLossPct: number;
  takeProfitPct: number;
  params: AgentParams;
}

export interface QuantumConfig {
  /** Neigt die Positionsgröße. Die Vorprüfung bleibt das letzte Tor. */
  enabled: boolean;
  /** QAOA-Tiefe p. */
  depth: number;
  /** Wie viele der sechs Münzen die Auswahl enthalten soll. */
  budget: number;
  /** Gewicht der Kovarianz. */
  risk: number;
  /** Gemeinsame 1-Minuten-Returns, die in Ertrag und Kovarianz gehen. */
  lookback: number;
  /** Abstand zwischen zwei Läufen, in Minuten. */
  intervalMin: number;
  /** Faktor für Münzen, die nicht gewählt wurden. 1 lässt die Größe unverändert. */
  tilt: number;
}

export interface QuantumRun {
  at: number;
  symbols: string[];
  mu: number[];
  signKey: string;
  budget: number;
  risk: number;
  p: number;
  iterations: number;
  elapsedMs: number;
  chosenBits: string;
  chosenSymbols: string[];
  chosenProbability: number;
  optimalBits: string;
  optimalSymbols: string[];
  hit: boolean;
  approximationRatio: number | null;
  top: { bits: string; symbols: string[]; probability: number }[];
  marginal: number[];
  correlation: (number | null)[][];
}

export interface QuantumBook {
  latest: QuantumRun | null;
}

export interface BotConfig {
  initialCash: number;
  /** Taker-Gebühr in Basispunkten. 10 = 0,10 %. */
  feeBps: number;
  /** Aufschlag/Abschlag für Market-Orders in Basispunkten. */
  slippageBps: number;
  /** Hartes Limit je Order, in Quote-Währung. */
  maxOrderNotional: number;
  /** Hartes Tagesverlust-Limit in Quote-Währung. Stoppt neue Käufe. */
  maxDailyLoss: number;
  /** Obergrenze des Kapitals, das der Live-Bot einsetzen darf. */
  liveBudget: number;
  /** Schwellen der Vorprüfung vor jedem neuen Kauf. */
  sim: SimConfig;
  /** Simulierter QAOA-Hinweis. Kein Quantencomputer. */
  quantum: QuantumConfig;
  agents: AgentConfig[];
  pattern: PatternConfig;
}

export type SimMode = 'streng' | 'locker' | 'anzeigen';

export interface SimConfig {
  enabled: boolean;
  /** Streng blockt wie bisher. Locker lässt leicht negative Käufe zu. Nur anzeigen blockt im Papier nie. */
  mode: SimMode;
  /** Anzahl der Pfade, 200 bis 4000. */
  paths: number;
  /** Haltedauer eines Spot-Pfads in Minuten. */
  horizonMin: number;
  /** Wie viele der jüngsten 1-Minuten-Returns in den Bootstrap gehen. */
  recentBars: number;
  /** Mindestanteil der Pfade mit positivem Ergebnis, als Bruchteil. */
  minWinRate: number;
  /** Erwartungswert nach Gebühren muss darüber liegen, in Quote. */
  minEv: number;
  /** P5 des adversen Verlaufs, in Prozent des Eigenkapitals. */
  maxDrawdownPct: number;
}

export interface Position {
  symbol: string;
  agentId: string;
  strategy: StrategyId;
  qty: number;
  /** Inklusive Kaufgebühren. */
  costBasis: number;
  /** Summe aus Menge × Fillpreis, ohne Gebühren. */
  grossCost: number;
  openedAt: number;
  stopPrice: number;
  takePrice: number;
}

export interface WorkingOrder {
  id: string;
  ts: number;
  symbol: string;
  agentId: string;
  strategy: StrategyId;
  side: Side;
  limitPrice: number;
  qty: number;
  notional: number;
  reason: string;
  origin: Origin;
}

export interface Fill {
  id: string;
  ts: number;
  symbol: string;
  agentId: string;
  strategy: StrategyId;
  side: Side;
  qty: number;
  price: number;
  fee: number;
  notional: number;
  realizedPnl: number | null;
  reason: string;
  origin: Origin;
}

export interface LogLine {
  id: string;
  ts: number;
  level: 'info' | 'trade' | 'risk' | 'system';
  text: string;
}

export interface GridState {
  anchor: number;
  rungs: { price: number; qty: number }[];
}

export interface Ledger {
  baseline: number;
  cash: number;
  positions: Record<string, Position>;
  orders: WorkingOrder[];
  fills: Fill[];
  wins: number;
  losses: number;
  realizedPnl: number;
  realizedByAgent: Record<string, number>;
  feesPaid: number;
  equityCurve: { t: number; equity: number }[];
  log: LogLine[];
  day: string;
  dayStartEquity: number;
  dailyHalt: boolean;
  grid: Record<string, GridState>;
  notes: Record<string, string>;
  handled: Record<string, number>;
  liveOrdersToday: number;
  liveOrdersDay: string;
}

export interface PendingLive {
  id: string;
  side: Side;
  symbol: string;
  qty: number;
  ts: number;
}

export type PatternWindow = '15m' | '1h';
export type QuoteSource = 'polymarket' | 'simuliert' | 'teilweise';

/** Muster-Agent. Band und Vorfilter sind fest, die Schwellen sind einstellbar. */
export interface PatternConfig {
  enabled: boolean;
  /** Nadaraya-Watson-Bandbreite h. */
  bandwidth: number;
  minNeff: number;
  /** Mindest-Edge p − Ask, als Bruchteil (0,05 = 5 Cent). */
  minEdge: number;
  sizing: 'fixed' | 'kelly';
  fixedStake: number;
  /** Bruchteil des Kelly-Einsatzes, 0,25 = Viertel-Kelly. */
  kellyFraction: number;
  maxStake: number;
}

export interface PatternBet {
  id: string;
  symbol: string;
  window: PatternWindow;
  windowStart: number;
  windowEnd: number;
  side: 'up' | 'down';
  ask: number;
  shares: number;
  cost: number;
  fee: number;
  pUp: number;
  nEff: number;
  edge: number;
  source: QuoteSource;
  openedAt: number;
  openPx: number;
  mark: number;
}

export interface PatternMatch {
  d: number;
  up: boolean;
}

export interface PatternDecision {
  id: string;
  ts: number;
  symbol: string;
  window: PatternWindow;
  windowStart: number;
  windowEnd: number;
  pUp: number | null;
  nEff: number | null;
  askUp: number | null;
  askDown: number | null;
  edge: number | null;
  side: 'up' | 'down' | null;
  traded: boolean;
  reason: string;
  source: QuoteSource | 'keins';
  matches: PatternMatch[];
}

export interface PatternBook {
  open: PatternBet[];
  decisions: PatternDecision[];
  seen: string[];
}

export interface SimulationRun {
  id: string;
  at: number;
  symbol: string;
  agentId: string;
  strategy: StrategyId;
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
  /** P5 des bedingten Erwartungswerts. Nur beim binären Kontrakt, sonst null. */
  tailEv: number | null;
  verdict: 'pass' | 'reject';
  reason: string;
  bins: number[];
  binMin: number | null;
  binMax: number | null;
  /** Gleichmäßig gezogene Pfad-Ergebnisse für die Kugel. */
  fan: number[];
}

export interface SimulationBook {
  day: string;
  simulated: number;
  executed: number;
  rejected: number;
  latest: SimulationRun | null;
}

export interface ShadowBet {
  symbol: string;
  windowStart: number;
  windowEnd: number;
  side: 'up' | 'down';
  shares: number;
  cost: number;
  fee: number;
  openPx: number;
}

export interface ShadowAccount {
  cash: number;
  positions: Record<string, Position>;
  bets: ShadowBet[];
  entries: number;
  wins: number;
  losses: number;
  realized: number;
  fees: number;
}

export interface ShadowBook {
  baseline: number;
  /** Wie viele Kaufsignale die drei Modi schon gesehen haben. 0 heißt: noch keine Zahl. */
  seen: number;
  streng: ShadowAccount;
  locker: ShadowAccount;
  anzeigen: ShadowAccount;
}

export interface PersistedState {
  version: 1;
  mode: Mode;
  halted: boolean;
  replayed: boolean;
  liveInitialized: boolean;
  /** Gesetzt, während eine Live-Order unterwegs ist. Ein Neustart dazwischen stoppt den Bot. */
  pendingLive: PendingLive | null;
  config: BotConfig;
  paper: Ledger;
  live: Ledger;
  pattern: PatternBook;
  simulation: SimulationBook;
  quantum: QuantumBook;
  shadow: ShadowBook;
}

export interface LiveFill {
  id: string;
  qty: number;
  price: number;
  fee: number;
}

export interface LiveOrderRequest {
  base: string;
  side: Side;
  qty: number;
  refPrice: number;
  maxNotional: number;
  reason: string;
}
