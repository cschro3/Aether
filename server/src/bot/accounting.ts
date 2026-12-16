import { flow } from '../flow.js';
import { fmt, fmtPx, fmtSigned } from '../format.js';
import type { Fill, Ledger, LogLine, Origin, Position, StrategyId, WorkingOrder } from '../types.js';
import { nid, round8, utcDay } from '../util.js';

export function emptyLedger(baseline: number, now: number): Ledger {
  const day = utcDay(now);
  return {
    baseline,
    cash: round8(baseline),
    positions: {},
    orders: [],
    fills: [],
    wins: 0,
    losses: 0,
    realizedPnl: 0,
    realizedByAgent: {},
    feesPaid: 0,
    equityCurve: [{ t: now, equity: round8(baseline) }],
    log: [],
    day,
    dayStartEquity: round8(baseline),
    dailyHalt: false,
    grid: {},
    notes: {},
    handled: {},
    liveOrdersToday: 0,
    liveOrdersDay: day,
  };
}

/** Geschätzter Erlös eines Verkaufs zum Bid, nach Schlupf und Gebühr. */
export function markValue(qty: number, bid: number, feeBps: number, slippageBps: number): number {
  if (!(qty > 0) || !(bid > 0)) return 0;
  const px = bid * (1 - slippageBps / 10_000);
  const proceeds = qty * px;
  return proceeds * (1 - feeBps / 10_000);
}

export function patternEntry(
  ledger: Ledger,
  input: { symbol: string; ask: number; stake: number; feeBps: number; maxOrder: number; now: number; reason: string },
): { ok: true; shares: number; cost: number; fee: number } | { ok: false; error: string } {
  if (!(input.ask > 0) || input.ask >= 1) return { ok: false, error: 'Ask ungültig' };
  const feeRate = input.feeBps / 10_000;
  let stake = Math.min(input.stake, input.maxOrder);
  const affordable = ledger.cash / (1 + feeRate);
  if (stake > affordable) stake = affordable;
  if (!(stake >= 1)) return { ok: false, error: 'zu wenig Bargeld' };
  const shares = round8(stake / input.ask);
  const cost = round8(shares * input.ask);
  const fee = round8(cost * feeRate);
  if (!(shares > 0) || cost + fee > ledger.cash + 1e-6) return { ok: false, error: 'zu wenig Bargeld' };
  ledger.cash = round8(ledger.cash - cost - fee);
  ledger.feesPaid = round8(ledger.feesPaid + fee);
  pushFill(ledger, {
    id: nid('fill'),
    ts: input.now,
    symbol: input.symbol,
    agentId: 'muster-agent',
    strategy: 'pattern',
    side: 'buy',
    qty: shares,
    price: round8(input.ask),
    fee,
    notional: cost,
    realizedPnl: null,
    reason: input.reason,
    origin: 'stream',
  });
  return { ok: true, shares, cost, fee };
}

export function patternSettlement(
  ledger: Ledger,
  input: { symbol: string; shares: number; cost: number; fee: number; won: boolean; now: number; reason: string },
): number {
  const payout = input.won ? input.shares : 0;
  const realized = round8(payout - input.cost - input.fee);
  ledger.cash = round8(ledger.cash + payout);
  ledger.realizedPnl = round8(ledger.realizedPnl + realized);
  ledger.realizedByAgent['muster-agent'] = round8((ledger.realizedByAgent['muster-agent'] ?? 0) + realized);
  if (realized > 0) ledger.wins += 1;
  else if (realized < 0) ledger.losses += 1;
  pushFill(ledger, {
    id: nid('fill'),
    ts: input.now,
    symbol: input.symbol,
    agentId: 'muster-agent',
    strategy: 'pattern',
    side: 'sell',
    qty: input.shares,
    price: input.won ? 1 : 0,
    fee: 0,
    notional: round8(payout),
    realizedPnl: realized,
    reason: input.reason,
    origin: 'stream',
  });
  return realized;
}

export function equityOf(
  ledger: Ledger,
  marks: Record<string, { bid?: number; price?: number } | undefined>,
  feeBps: number,
  slippageBps: number,
): number {
  let equity = ledger.cash;
  for (const pos of Object.values(ledger.positions)) {
    const mark = marks[pos.symbol];
    const bid = mark?.bid && mark.bid > 0 ? mark.bid : mark?.price && mark.price > 0 ? mark.price : pos.qty > 0 ? pos.grossCost / pos.qty : 0;
    equity += markValue(pos.qty, bid, feeBps, slippageBps);
  }
  return equity;
}

export function pushLog(ledger: Ledger, level: LogLine['level'], text: string, ts: number): void {
  ledger.log.push({ id: nid('log'), ts, level, text });
  if (ledger.log.length > 250) ledger.log.splice(0, ledger.log.length - 250);
}

export function pushEquity(ledger: Ledger, ts: number, equity: number): void {
  const point = { t: ts, equity: round8(equity) };
  const last = ledger.equityCurve[ledger.equityCurve.length - 1];
  if (last && last.t === point.t) {
    last.equity = point.equity;
    return;
  }
  ledger.equityCurve.push(point);
  if (ledger.equityCurve.length > 720) ledger.equityCurve.splice(0, ledger.equityCurve.length - 720);
}

export interface BuyInput {
  symbol: string;
  agentId: string;
  strategy: StrategyId;
  /** Zielumsatz in Quote, vor Gebühr. */
  notional: number;
  /** Ask bei Market, Limitpreis bei Limit. */
  price: number;
  applySlippage: boolean;
  feeBps: number;
  slippageBps: number;
  stopPct: number;
  takePct: number;
  maxOrder: number;
  now: number;
  reason: string;
  origin: Origin;
}

export interface SellInput {
  symbol: string;
  qty: number;
  /** Bid bei Market, Limit oder Stop-Preis bei simulierter Ausführung. */
  price: number;
  applySlippage: boolean;
  feeBps: number;
  slippageBps: number;
  now: number;
  reason: string;
  origin: Origin;
}

export type TradeResult =
  | { ok: true; fill: Fill; price: number; qty: number; fee: number; realized: number | null }
  | { ok: false; error: string };

function pushFill(ledger: Ledger, fill: Fill): void {
  ledger.fills.push(fill);
  if (ledger.fills.length > 400) ledger.fills.splice(0, ledger.fills.length - 400);
  if (fill.origin === 'replay') return;
  const amount = fill.realizedPnl != null ? Math.abs(fill.realizedPnl) : fill.notional;
  flow.fill(fill.symbol, amount, fill.realizedPnl, fill.ts);
}

export function paperBuy(ledger: Ledger, input: BuyInput): TradeResult {
  const feeRate = input.feeBps / 10_000;
  const slip = input.applySlippage ? input.slippageBps / 10_000 : 0;
  const price = input.price * (1 + slip);
  if (!(price > 0)) return { ok: false, error: 'kein Preis' };
  let quote = Math.min(input.notional, input.maxOrder);
  const affordable = ledger.cash / (1 + feeRate);
  if (quote > affordable) quote = affordable;
  if (!(quote >= 10)) return { ok: false, error: 'zu wenig Bargeld für eine Mindestorder von 10' };
  const qty = round8(quote / price);
  const spent = qty * price;
  const fee = round8(spent * feeRate);
  const total = spent + fee;
  if (!(qty > 0) || total > ledger.cash + 1e-6) return { ok: false, error: 'zu wenig Bargeld' };

  ledger.cash = round8(ledger.cash - total);
  ledger.feesPaid = round8(ledger.feesPaid + fee);

  const existing = ledger.positions[input.symbol];
  if (!existing) {
    const pos: Position = {
      symbol: input.symbol,
      agentId: input.agentId,
      strategy: input.strategy,
      qty,
      costBasis: round8(total),
      grossCost: round8(spent),
      openedAt: input.now,
      stopPrice: price * (1 - input.stopPct / 100),
      takePrice: price * (1 + input.takePct / 100),
    };
    ledger.positions[input.symbol] = pos;
  } else {
    existing.qty = round8(existing.qty + qty);
    existing.costBasis = round8(existing.costBasis + total);
    existing.grossCost = round8(existing.grossCost + spent);
    const avg = existing.grossCost / existing.qty;
    existing.stopPrice = avg * (1 - input.stopPct / 100);
    existing.takePrice = avg * (1 + input.takePct / 100);
    existing.agentId = input.agentId;
    existing.strategy = input.strategy;
  }

  const fill: Fill = {
    id: nid('fill'),
    ts: input.now,
    symbol: input.symbol,
    agentId: input.agentId,
    strategy: input.strategy,
    side: 'buy',
    qty,
    price: round8(price),
    fee,
    notional: round8(spent),
    realizedPnl: null,
    reason: input.reason,
    origin: input.origin,
  };
  pushFill(ledger, fill);
  return { ok: true, fill, price: fill.price, qty, fee, realized: null };
}

export function paperSell(ledger: Ledger, input: SellInput): TradeResult {
  const pos = ledger.positions[input.symbol];
  if (!pos || !(pos.qty > 0)) return { ok: false, error: 'keine Position' };
  const qty = round8(Math.min(input.qty, pos.qty));
  if (!(qty > 0)) return { ok: false, error: 'Menge ist 0' };
  const slip = input.applySlippage ? input.slippageBps / 10_000 : 0;
  const price = input.price * (1 - slip);
  if (!(price > 0)) return { ok: false, error: 'kein Preis' };
  const feeRate = input.feeBps / 10_000;
  const proceeds = qty * price;
  const fee = round8(proceeds * feeRate);
  const avgCost = pos.costBasis / pos.qty;
  const avgGross = pos.grossCost / pos.qty;
  const realized = round8(proceeds - fee - avgCost * qty);

  pos.qty = round8(pos.qty - qty);
  pos.costBasis = round8(pos.costBasis - avgCost * qty);
  pos.grossCost = round8(pos.grossCost - avgGross * qty);
  ledger.cash = round8(ledger.cash + proceeds - fee);
  ledger.feesPaid = round8(ledger.feesPaid + fee);
  ledger.realizedPnl = round8(ledger.realizedPnl + realized);
  ledger.realizedByAgent[pos.agentId] = round8((ledger.realizedByAgent[pos.agentId] ?? 0) + realized);
  if (realized > 0) ledger.wins += 1;
  else if (realized < 0) ledger.losses += 1;
  if (pos.qty <= 1e-8) delete ledger.positions[input.symbol];

  const fill: Fill = {
    id: nid('fill'),
    ts: input.now,
    symbol: input.symbol,
    agentId: pos.agentId,
    strategy: pos.strategy,
    side: 'sell',
    qty,
    price: round8(price),
    fee,
    notional: round8(proceeds),
    realizedPnl: realized,
    reason: input.reason,
    origin: input.origin,
  };
  pushFill(ledger, fill);
  return { ok: true, fill, price: fill.price, qty, fee, realized };
}

/** Verbucht einen echten Fill. Dieselben Kontoregeln wie im Papierhandel, aber mit Börsenpreis. */
export function applyExternalBuy(
  ledger: Ledger,
  input: Omit<BuyInput, 'price' | 'applySlippage' | 'notional' | 'maxOrder'> & { price: number; qty: number; fee: number },
): TradeResult {
  const { price, qty, fee } = input;
  if (!(price > 0) || !(qty > 0)) return { ok: false, error: 'ungültiger Fill' };
  const spent = qty * price;
  const total = spent + fee;
  ledger.cash = round8(ledger.cash - total);
  ledger.feesPaid = round8(ledger.feesPaid + fee);
  const existing = ledger.positions[input.symbol];
  if (!existing) {
    ledger.positions[input.symbol] = {
      symbol: input.symbol,
      agentId: input.agentId,
      strategy: input.strategy,
      qty: round8(qty),
      costBasis: round8(total),
      grossCost: round8(spent),
      openedAt: input.now,
      stopPrice: price * (1 - input.stopPct / 100),
      takePrice: price * (1 + input.takePct / 100),
    };
  } else {
    existing.qty = round8(existing.qty + qty);
    existing.costBasis = round8(existing.costBasis + total);
    existing.grossCost = round8(existing.grossCost + spent);
    const avg = existing.grossCost / existing.qty;
    existing.stopPrice = avg * (1 - input.stopPct / 100);
    existing.takePrice = avg * (1 + input.takePct / 100);
  }
  const fill: Fill = {
    id: nid('fill'),
    ts: input.now,
    symbol: input.symbol,
    agentId: input.agentId,
    strategy: input.strategy,
    side: 'buy',
    qty: round8(qty),
    price: round8(price),
    fee: round8(fee),
    notional: round8(spent),
    realizedPnl: null,
    reason: input.reason,
    origin: 'live',
  };
  pushFill(ledger, fill);
  return { ok: true, fill, price: fill.price, qty: fill.qty, fee: fill.fee, realized: null };
}

export function applyExternalSell(
  ledger: Ledger,
  input: Omit<SellInput, 'price' | 'applySlippage' | 'feeBps' | 'slippageBps'> & { price: number; qty: number; fee: number },
): TradeResult {
  const pos = ledger.positions[input.symbol];
  if (!pos) return { ok: false, error: 'keine Position' };
  const qty = round8(Math.min(input.qty, pos.qty));
  if (!(qty > 0) || !(input.price > 0)) return { ok: false, error: 'ungültiger Fill' };
  const proceeds = qty * input.price;
  const fee = input.fee;
  const avgCost = pos.costBasis / pos.qty;
  const avgGross = pos.grossCost / pos.qty;
  const realized = round8(proceeds - fee - avgCost * qty);
  pos.qty = round8(pos.qty - qty);
  pos.costBasis = round8(pos.costBasis - avgCost * qty);
  pos.grossCost = round8(pos.grossCost - avgGross * qty);
  ledger.cash = round8(ledger.cash + proceeds - fee);
  ledger.feesPaid = round8(ledger.feesPaid + fee);
  ledger.realizedPnl = round8(ledger.realizedPnl + realized);
  ledger.realizedByAgent[pos.agentId] = round8((ledger.realizedByAgent[pos.agentId] ?? 0) + realized);
  if (realized > 0) ledger.wins += 1;
  else if (realized < 0) ledger.losses += 1;
  const agentId = pos.agentId;
  const strategy = pos.strategy;
  if (pos.qty <= 1e-8) delete ledger.positions[input.symbol];
  const fill: Fill = {
    id: nid('fill'),
    ts: input.now,
    symbol: input.symbol,
    agentId,
    strategy,
    side: 'sell',
    qty,
    price: round8(input.price),
    fee: round8(fee),
    notional: round8(proceeds),
    realizedPnl: realized,
    reason: input.reason,
    origin: 'live',
  };
  pushFill(ledger, fill);
  return { ok: true, fill, price: fill.price, qty, fee: fill.fee, realized };
}

export function cancelOrders(ledger: Ledger, pred: (order: WorkingOrder) => boolean): number {
  const before = ledger.orders.length;
  ledger.orders = ledger.orders.filter((o) => !pred(o));
  return before - ledger.orders.length;
}

export function tradeLine(side: 'Kauf' | 'Verkauf', symbol: string, qty: number, price: number, extra: string): string {
  return `${side} ${symbol}: ${fmt(qty, qty >= 1 ? 4 : 6)} @ ${fmtPx(price)}. ${extra}`;
}

export function resultLine(realized: number): string {
  return `Realisiert ${fmtSigned(realized)} USDT.`;
}
