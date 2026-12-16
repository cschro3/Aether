import { fetchJson } from '../util.js';
import { flow } from '../flow.js';
import type { PatternWindow, QuoteSource } from '../types.js';

const GAMMA = 'https://gamma-api.polymarket.com';
const CLOB = 'https://clob.polymarket.com';

const SLUG: Record<string, string> = { BTC: 'btc', ETH: 'eth', SOL: 'sol', XRP: 'xrp', LINK: 'link' };

export interface BinaryQuote {
  askUp: number;
  askDown: number;
  source: QuoteSource;
  slug: string;
}

interface CacheEntry {
  at: number;
  quote: BinaryQuote;
}

const cache = new Map<string, CacheEntry>();
const TTL_MS = 12_000;

export function upDownSlug(symbol: string, window: PatternWindow, startMs: number): string | null {
  const asset = SLUG[symbol];
  if (!asset) return null;
  return `${asset}-updown-${window}-${Math.floor(startMs / 1000)}`;
}

function asList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item));
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (Array.isArray(parsed)) return parsed.map((item) => String(item));
    } catch {
      return [];
    }
  }
  return [];
}

export function priceOf(body: unknown): number | null {
  if (!body || typeof body !== 'object') return null;
  const price = Number((body as { price?: unknown }).price);
  if (!Number.isFinite(price) || price <= 0 || price >= 1) return null;
  return price;
}

/** Fehlende Seite aus der vorhandenen ergänzen. 0 und 1 sind kein Ask. */
export function assembleQuote(
  askUp: number | null,
  askDown: number | null,
  slug: string,
  sim: { askUp: number; askDown: number },
): BinaryQuote {
  if (askUp == null && askDown == null) return { ...sim, source: 'simuliert', slug };
  if (askUp != null && askDown != null) return { askUp, askDown, source: 'polymarket', slug };
  const known = (askUp ?? askDown)!;
  const inferred = Math.min(0.999, Math.max(0.001, Math.round((1 - known) * 1000) / 1000));
  return {
    askUp: askUp ?? inferred,
    askDown: askDown ?? inferred,
    source: 'teilweise',
    slug,
  };
}

/** Deterministischer Fallback um 50 Cent, klar als simuliert zu kennzeichnen. */
export function simulatedQuote(symbol: string, window: PatternWindow, startMs: number): { askUp: number; askDown: number } {
  let hash = 2166136261;
  const text = `${symbol}:${window}:${startMs}`;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  const unit = (hash >>> 0) / 4294967296;
  const mid = 0.5 + (unit - 0.5) * 0.06;
  return {
    askUp: Math.min(0.95, Math.max(0.05, mid + 0.005)),
    askDown: Math.min(0.95, Math.max(0.05, 1 - mid + 0.005)),
  };
}

async function clobAsk(tokenId: string): Promise<number | null> {
  try {
    const body = await fetchJson(`${CLOB}/price?token_id=${encodeURIComponent(tokenId)}&side=BUY`, 4000);
    return priceOf(body);
  } catch {
    return null;
  }
}

async function lookup(symbol: string, window: PatternWindow, startMs: number): Promise<BinaryQuote> {
  const slug = upDownSlug(symbol, window, startMs) ?? `${symbol}-${window}`;
  const sim = simulatedQuote(symbol, window, startMs);
  const fallback: BinaryQuote = { ...sim, source: 'simuliert', slug };
  if (!upDownSlug(symbol, window, startMs)) return fallback;
  try {
    const event = (await fetchJson(`${GAMMA}/events/slug/${slug}`, 4000)) as { markets?: unknown[] };
    const market = event.markets?.[0] as { outcomes?: unknown; clobTokenIds?: unknown } | undefined;
    if (!market) return fallback;
    const outcomes = asList(market.outcomes).map((item) => item.toLowerCase());
    const tokens = asList(market.clobTokenIds);
    const upId = tokens[outcomes.indexOf('up')];
    const downId = tokens[outcomes.indexOf('down')];
    if (!upId || !downId) return fallback;
    const [askUp, askDown] = await Promise.all([clobAsk(upId), clobAsk(downId)]);
    return assembleQuote(askUp, askDown, slug, sim);
  } catch {
    return fallback;
  }
}

export async function binaryQuote(symbol: string, window: PatternWindow, startMs: number, now = Date.now()): Promise<BinaryQuote> {
  const key = `${symbol}:${window}:${startMs}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < TTL_MS) return hit.quote;
  const quote = await lookup(symbol, window, startMs);
  cache.set(key, { at: now, quote });
  if (quote.source === 'polymarket' || quote.source === 'teilweise') flow.polymarket(symbol, now);
  return quote;
}

export function sourceLabel(source: BinaryQuote['source'] | 'keins'): string {
  if (source === 'polymarket') return 'Polymarket';
  if (source === 'teilweise') return 'teilweise Polymarket';
  if (source === 'simuliert') return 'simuliert';
  return 'keine Quote';
}
