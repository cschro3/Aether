/**
 * Prüft einen Buch-Schnappschuss, ohne zu handeln.
 * Idee aus hahahaha954/polymarket-btc-5m-orderbook-collector.
 * Dort liegt keine Lizenz, deshalb neu formuliert, kein kopierter Collector:
 * vier Quotes müssen da sein, ein überkreuztes Buch wird nicht still getauscht,
 * fehlende Tiefe wird nicht aufgefüllt, size ist kein Fill.
 */
import { walkAsk, type BookLevel, type WalkResult } from './bookWalk.js';
import { finite } from './finite.js';

export interface QuoteSide {
  bid: number | null;
  ask: number | null;
  asks: BookLevel[] | null;
}

export interface SnapshotReport {
  quotesComplete: boolean;
  crossed: boolean;
  upBid: number | null;
  upAsk: number | null;
  downBid: number | null;
  downAsk: number | null;
  fill: WalkResult | null;
  order: null;
  note: string;
}

function sideOf(side: QuoteSide | null): { bid: number | null; ask: number | null; crossed: boolean } {
  if (!side) return { bid: null, ask: null, crossed: false };
  const bid = finite(side.bid);
  const ask = finite(side.ask);
  return { bid, ask, crossed: bid != null && ask != null && bid > ask };
}

export function assessSnapshot(input: { up: QuoteSide | null; down: QuoteSide | null; stake: number | null }): SnapshotReport {
  const up = sideOf(input.up);
  const down = sideOf(input.down);
  const crossed = up.crossed || down.crossed;
  const quotesComplete = up.bid != null && up.ask != null && down.bid != null && down.ask != null && !crossed;
  const stake = finite(input.stake);
  const asks = input.up?.asks ?? null;
  let fill: WalkResult | null = null;
  const parts: string[] = [];
  if (!quotesComplete) parts.push(crossed ? 'Buch überkreuzt' : 'Quote unvollständig');
  if (stake == null) {
    parts.push('Einsatz —');
  } else if (!asks) {
    parts.push('Tiefe —');
  } else if (crossed || up.ask == null) {
    parts.push('kein Fill');
  } else {
    fill = walkAsk(asks, stake);
    parts.push(fill.filled ? 'Tiefe reicht' : 'Tiefe reicht nicht');
  }
  if (!parts.length) parts.push('vollständig');
  return {
    quotesComplete,
    crossed,
    upBid: up.bid,
    upAsk: up.ask,
    downBid: down.bid,
    downAsk: down.ask,
    fill,
    order: null,
    note: parts.join(' · '),
  };
}
