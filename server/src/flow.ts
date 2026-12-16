import { utcDay } from './util.js';

export type FlowKind = 'tick' | 'book' | 'polymarket' | 'sim' | 'order' | 'fill';

export interface FlowPulse {
  id: number;
  t: number;
  dir: 'in' | 'out';
  kind: FlowKind;
  symbol: string;
  /** Größe des Partikels. null, wenn das Ereignis keinen Betrag hat. */
  amount: number | null;
  /** Realisiertes Ergebnis. null, solange der Fill keins hat. */
  pnl: number | null;
}

export interface FlowRates {
  ticks: number;
  books: number;
  polymarket: number;
  simulations: number;
  orders: number;
  fills: number;
}

export interface MoneyWindow {
  gains: number;
  losses: number;
  fees: number;
  net: number;
  timeline: { t: number; net: number }[];
}

const WINDOW_MS = 60_000;
const PULSE_GAP: Partial<Record<FlowKind, number>> = { tick: 180, book: 240 };
const MAX_PULSES = 32;

class FlowMeter {
  private seq = 1;
  private head = 0;
  private muted = 0;
  private events: { t: number; kind: FlowKind }[] = [];
  private pulses: FlowPulse[] = [];
  private lastPulse = new Map<string, number>();

  reset(): void {
    this.seq = 1;
    this.head = 0;
    this.muted = 0;
    this.events = [];
    this.pulses = [];
    this.lastPulse.clear();
  }

  /** Schattenfills sollen den echten Fluss nicht mitzählen. */
  mute<T>(fn: () => T): T {
    this.muted += 1;
    try {
      return fn();
    } finally {
      this.muted -= 1;
    }
  }

  tick(symbol: string, now = Date.now()): void {
    this.mark('tick', symbol, now, null, null);
  }

  book(symbol: string, now = Date.now()): void {
    this.mark('book', symbol, now, null, null);
  }

  polymarket(symbol: string, now = Date.now()): void {
    this.mark('polymarket', symbol, now, null, null);
  }

  sim(symbol: string, now = Date.now()): void {
    this.mark('sim', symbol, now, null, null);
  }

  order(symbol: string, amount: number | null, now = Date.now()): void {
    this.mark('order', symbol, now, amount, null);
  }

  fill(symbol: string, amount: number | null, pnl: number | null, now = Date.now()): void {
    this.mark('fill', symbol, now, amount, pnl);
  }

  perMinute(now = Date.now()): FlowRates {
    this.trim(now);
    const rates: FlowRates = { ticks: 0, books: 0, polymarket: 0, simulations: 0, orders: 0, fills: 0 };
    for (let i = this.head; i < this.events.length; i++) {
      const event = this.events[i]!;
      if (event.kind === 'tick') rates.ticks += 1;
      else if (event.kind === 'book') rates.books += 1;
      else if (event.kind === 'polymarket') rates.polymarket += 1;
      else if (event.kind === 'sim') rates.simulations += 1;
      else if (event.kind === 'order') rates.orders += 1;
      else rates.fills += 1;
    }
    return rates;
  }

  recent(): FlowPulse[] {
    return this.pulses.slice();
  }

  private mark(kind: FlowKind, symbol: string, now: number, amount: number | null, pnl: number | null): void {
    if (this.muted > 0) return;
    this.events.push({ t: now, kind });
    this.trim(now);
    const gap = PULSE_GAP[kind];
    if (gap) {
      const key = `${kind}:${symbol}`;
      const prev = this.lastPulse.get(key) ?? 0;
      if (now - prev < gap) return;
      this.lastPulse.set(key, now);
    }
    const id = this.seq++;
    this.pulses.push({
      id,
      t: now,
      dir: kind === 'tick' || kind === 'book' || kind === 'polymarket' ? 'in' : 'out',
      kind,
      symbol,
      amount: amount != null && Number.isFinite(amount) ? amount : null,
      pnl: pnl != null && Number.isFinite(pnl) ? pnl : null,
    });
    if (this.pulses.length > MAX_PULSES) this.pulses.splice(0, this.pulses.length - MAX_PULSES);
  }

  private trim(now: number): void {
    const cut = now - WINDOW_MS;
    while (this.head < this.events.length && this.events[this.head]!.t < cut) this.head += 1;
    if (this.head > 2000) {
      this.events.splice(0, this.head);
      this.head = 0;
    }
  }
}

export const flow = new FlowMeter();

/** Gewinne, Verluste und Gebühren des UTC-Tags, plus die realisierte Summe der letzten 60 Minuten. */
export function moneyWindow(
  fills: { ts: number; fee: number; realizedPnl: number | null }[],
  now: number,
): MoneyWindow {
  const day = utcDay(now);
  let gains = 0;
  let losses = 0;
  let fees = 0;
  for (const fill of fills) {
    if (utcDay(fill.ts) !== day) continue;
    if (Number.isFinite(fill.fee)) fees += fill.fee;
    if (fill.realizedPnl == null || !Number.isFinite(fill.realizedPnl)) continue;
    if (fill.realizedPnl > 0) gains += fill.realizedPnl;
    else if (fill.realizedPnl < 0) losses += fill.realizedPnl;
  }
  const minute = 60_000;
  const end = Math.floor(now / minute) * minute;
  const start = end - 59 * minute;
  const buckets = Array.from({ length: 60 }, () => 0);
  for (const fill of fills) {
    if (fill.realizedPnl == null || !Number.isFinite(fill.realizedPnl)) continue;
    if (fill.ts < start || fill.ts >= end + minute) continue;
    const index = Math.floor((fill.ts - start) / minute);
    if (index >= 0 && index < 60) buckets[index] += fill.realizedPnl;
  }
  let running = 0;
  const timeline = buckets.map((value, index) => {
    running += value;
    return { t: start + index * minute, net: running };
  });
  return { gains, losses, fees, net: gains + losses, timeline };
}
