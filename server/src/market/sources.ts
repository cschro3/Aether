import { WebSocket } from 'ws';
import { COINS, coinBySymbol, symbolFromBinance } from '../coins.js';
import type { Candle } from '../types.js';
import { fetchJson, num } from '../util.js';
import { candleFrom, levels, parseBinanceKlines } from './candles.js';
import type { Book, Driver, Sink, Ticker } from './types.js';

const BINANCE = 'https://data-api.binance.vision';
const BINANCE_WS = 'wss://data-stream.binance.vision/stream';

function ms(value: number): number {
  return value > 0 && value < 1e12 ? value * 1000 : value;
}

function ticker(partial: Omit<Ticker, 'at' | 'bid' | 'ask'> & { bid?: number; ask?: number }): Ticker {
  return {
    ...partial,
    bid: partial.bid && partial.bid > 0 ? partial.bid : 0,
    ask: partial.ask && partial.ask > 0 ? partial.ask : 0,
    at: Date.now(),
  };
}

async function mapCoins<T>(fn: (symbol: string) => Promise<T | null>): Promise<T[]> {
  const rows: (T | null)[] = await Promise.all(COINS.map((coin) => fn(coin.symbol).catch(() => null)));
  return rows.filter((row): row is T => row != null);
}

export async function loadBinanceTickers(): Promise<Ticker[]> {
  const symbols = COINS.map((c) => c.binance);
  const raw = await fetchJson(`${BINANCE}/api/v3/ticker/24hr?symbols=${encodeURIComponent(JSON.stringify(symbols))}`);
  if (!Array.isArray(raw)) return [];
  const out: Ticker[] = [];
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue;
    const item = row as Record<string, unknown>;
    const symbol = symbolFromBinance(String(item.symbol ?? ''));
    const price = num(item.lastPrice);
    if (!symbol || !(price > 0)) continue;
    out.push(
      ticker({
        symbol,
        price,
        open24h: num(item.openPrice),
        high24h: num(item.highPrice),
        low24h: num(item.lowPrice),
        volume24h: num(item.volume),
        bid: num(item.bidPrice),
        ask: num(item.askPrice),
      }),
    );
  }
  return out;
}

export async function loadBinanceBooks(): Promise<{ symbol: string; book: Book }[]> {
  return mapCoins(async (symbol) => {
    const coin = coinBySymbol(symbol)!;
    const raw = (await fetchJson(`${BINANCE}/api/v3/depth?symbol=${coin.binance}&limit=20`)) as { bids?: unknown; asks?: unknown };
    return {
      symbol,
      book: { bids: levels(raw.bids, true), asks: levels(raw.asks, false), at: Date.now() },
    };
  });
}

export async function loadBinanceCandles(full: boolean): Promise<Record<string, Candle[]>> {
  const limit = full ? 240 : 5;
  const entries = await mapCoins(async (symbol) => {
    const coin = coinBySymbol(symbol)!;
    const raw = await fetchJson(`${BINANCE}/api/v3/klines?symbol=${coin.binance}&interval=1m&limit=${limit}`);
    return [symbol, parseBinanceKlines(raw)] as const;
  });
  return Object.fromEntries(entries);
}

class BinanceDriver implements Driver {
  readonly id = 'binance-vision';
  readonly quote = 'USDT' as const;
  private stopped = false;
  private ws: WebSocket | null = null;
  private wsOpen = false;
  private lastMsg = 0;
  private lastCandlePoll = 0;
  private backoff = 1000;
  private timer: NodeJS.Timeout | null = null;
  private reconnect: NodeJS.Timeout | null = null;
  private sink: Sink | null = null;

  async probe(): Promise<void> {
    await fetchJson(`${BINANCE}/api/v3/ping`, 5000);
  }

  async start(sink: Sink): Promise<void> {
    this.sink = sink;
    this.stopped = false;
    const [tickers, books, candles] = await Promise.all([loadBinanceTickers(), loadBinanceBooks(), loadBinanceCandles(true)]);
    for (const item of tickers) sink.ticker(item);
    for (const item of books) sink.book(item.symbol, item.book);
    this.pushCandles(candles, true);
    this.connect();
    this.timer = setInterval(() => void this.maybePoll(), 3000);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.reconnect) clearTimeout(this.reconnect);
    this.ws?.removeAllListeners();
    this.ws?.close();
    this.ws = null;
  }

  private pushCandles(map: Record<string, Candle[]>, full: boolean): void {
    for (const [symbol, list] of Object.entries(map)) {
      const rows = full ? list : list.slice(-3);
      for (const candle of rows) this.sink?.candle(symbol, candle);
    }
  }

  private connect(): void {
    if (this.stopped) return;
    const streams: string[] = [];
    for (const coin of COINS) {
      const s = coin.binance.toLowerCase();
      streams.push(`${s}@miniTicker`, `${s}@kline_1m`, `${s}@depth20@1000ms`);
    }
    const ws = new WebSocket(`${BINANCE_WS}?streams=${streams.join('/')}`);
    this.ws = ws;
    ws.on('open', () => {
      this.wsOpen = true;
      this.backoff = 1000;
      this.lastMsg = Date.now();
    });
    ws.on('message', (buf) => {
      this.lastMsg = Date.now();
      this.onMessage(rawText(buf));
    });
    ws.on('error', () => undefined);
    ws.on('close', () => {
      this.wsOpen = false;
      if (this.stopped) return;
      this.reconnect = setTimeout(() => this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, 15_000);
    });
  }

  private onMessage(text: string): void {
    let msg: { stream?: string; data?: Record<string, unknown> };
    try {
      msg = JSON.parse(text) as { stream?: string; data?: Record<string, unknown> };
    } catch {
      return;
    }
    const stream = msg.stream ?? '';
    const data = msg.data ?? (msg as unknown as Record<string, unknown>);
    const fromStream = stream.split('@')[0]?.toUpperCase() ?? '';
    const symbol = symbolFromBinance(fromStream) ?? symbolFromBinance(String(data.s ?? ''));
    if (!symbol || !this.sink) return;
    if (stream.includes('miniTicker') || data.e === '24hrMiniTicker') {
      const price = num(data.c);
      if (!(price > 0)) return;
      this.sink.ticker(
        ticker({
          symbol,
          price,
          open24h: num(data.o),
          high24h: num(data.h),
          low24h: num(data.l),
          volume24h: num(data.v),
        }),
      );
      return;
    }
    if (stream.includes('kline') || data.e === 'kline') {
      const k = data.k as Record<string, unknown> | undefined;
      if (!k) return;
      const candle = candleFrom(k.t, k.o, k.h, k.l, k.c, k.v);
      if (candle) this.sink.candle(symbol, candle);
      return;
    }
    if (stream.includes('depth') || Array.isArray(data.bids)) {
      this.sink.book(symbol, {
        bids: levels(data.bids, true),
        asks: levels(data.asks, false),
        at: Date.now(),
      });
    }
  }

  private async maybePoll(): Promise<void> {
    if (this.stopped || !this.sink) return;
    if (this.wsOpen && Date.now() - this.lastMsg < 8000) return;
    try {
      const [tickers, books] = await Promise.all([loadBinanceTickers(), loadBinanceBooks()]);
      for (const item of tickers) this.sink.ticker(item);
      for (const item of books) this.sink.book(item.symbol, item.book);
      if (Date.now() - this.lastCandlePoll > 20_000) {
        this.lastCandlePoll = Date.now();
        this.pushCandles(await loadBinanceCandles(false), false);
      }
    } catch (error) {
      console.warn('[aether] Binance-REST', error instanceof Error ? error.message : error);
    }
  }
}

interface PollSpec {
  id: string;
  quote: 'USDT' | 'USD';
  intervalMs: number;
  booksEvery: number;
  probe(): Promise<void>;
  loadTickers(): Promise<Ticker[]>;
  loadBooks(): Promise<{ symbol: string; book: Book }[]>;
  loadCandles(full: boolean): Promise<Record<string, Candle[]>>;
}

class PollDriver implements Driver {
  private stopped = false;
  private timer: NodeJS.Timeout | null = null;
  private candleTimer: NodeJS.Timeout | null = null;
  private tick = 0;
  private sink: Sink | null = null;

  constructor(private readonly spec: PollSpec) {}

  get id(): string {
    return this.spec.id;
  }

  get quote(): 'USDT' | 'USD' {
    return this.spec.quote;
  }

  probe(): Promise<void> {
    return this.spec.probe();
  }

  async start(sink: Sink): Promise<void> {
    this.sink = sink;
    this.stopped = false;
    await this.publish(true, true);
    this.timer = setInterval(() => void this.publish(false, this.tick++ % this.spec.booksEvery === 0), this.spec.intervalMs);
    this.candleTimer = setInterval(() => void this.candles(false), 20_000);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.candleTimer) clearInterval(this.candleTimer);
  }

  private async publish(fullCandles: boolean, withBooks: boolean): Promise<void> {
    if (this.stopped || !this.sink) return;
    try {
      const tickers = await this.spec.loadTickers();
      for (const item of tickers) this.sink.ticker(item);
      if (withBooks) {
        const books = await this.spec.loadBooks();
        for (const item of books) this.sink.book(item.symbol, item.book);
      }
      if (fullCandles) await this.candles(true);
    } catch (error) {
      console.warn(`[aether] ${this.spec.id}`, error instanceof Error ? error.message : error);
    }
  }

  private async candles(full: boolean): Promise<void> {
    if (!this.sink || this.stopped) return;
    const map = await this.spec.loadCandles(full);
    for (const [symbol, list] of Object.entries(map)) {
      const rows = full ? list : list.slice(-3);
      for (const candle of rows) this.sink.candle(symbol, candle);
    }
  }
}

async function loadOkxTickers(): Promise<Ticker[]> {
  return mapCoins(async (symbol) => {
    const coin = coinBySymbol(symbol)!;
    const raw = (await fetchJson(`https://www.okx.com/api/v5/market/ticker?instId=${coin.okx}`)) as {
      code?: string;
      data?: Record<string, string>[];
    };
    const row = raw.data?.[0];
    if (raw.code !== '0' || !row) return null;
    const price = num(row.last);
    if (!(price > 0)) return null;
    return ticker({
      symbol,
      price,
      open24h: num(row.open24h),
      high24h: num(row.high24h),
      low24h: num(row.low24h),
      volume24h: num(row.vol24h),
      bid: num(row.bidPx),
      ask: num(row.askPx),
    });
  });
}

async function loadOkxBooks(): Promise<{ symbol: string; book: Book }[]> {
  return mapCoins(async (symbol) => {
    const coin = coinBySymbol(symbol)!;
    const raw = (await fetchJson(`https://www.okx.com/api/v5/market/books?instId=${coin.okx}&sz=20`)) as {
      data?: { bids?: unknown; asks?: unknown }[];
    };
    const row = raw.data?.[0];
    if (!row) return null;
    return { symbol, book: { bids: levels(row.bids, true), asks: levels(row.asks, false), at: Date.now() } };
  });
}

async function loadOkxCandles(full: boolean): Promise<Record<string, Candle[]>> {
  const limit = full ? 240 : 5;
  const entries = await mapCoins(async (symbol) => {
    const coin = coinBySymbol(symbol)!;
    const raw = (await fetchJson(`https://www.okx.com/api/v5/market/candles?instId=${coin.okx}&bar=1m&limit=${limit}`)) as {
      data?: unknown[];
    };
    const candles: Candle[] = [];
    for (const row of raw.data ?? []) {
      if (!Array.isArray(row)) continue;
      const candle = candleFrom(ms(num(row[0])), row[1], row[2], row[3], row[4], row[5]);
      if (candle) candles.push(candle);
    }
    candles.sort((a, b) => a.t - b.t);
    return [symbol, candles] as const;
  });
  return Object.fromEntries(entries);
}

function krakenKey(result: Record<string, unknown>, restPair: string): string | undefined {
  const keys = Object.keys(result).filter((key) => key !== 'last');
  const want = restPair.toUpperCase();
  return keys.find((key) => key.toUpperCase() === want) ?? keys.find((key) => key.toUpperCase().includes(want.slice(0, 3)));
}

async function loadKrakenTickers(): Promise<Ticker[]> {
  const pair = COINS.map((c) => c.krakenRest).join(',');
  const raw = (await fetchJson(`https://api.kraken.com/0/public/Ticker?pair=${pair}`)) as {
    error?: string[];
    result?: Record<string, Record<string, unknown>>;
  };
  if (raw.error?.length || !raw.result) throw new Error(raw.error?.join(',') || 'Kraken ohne Ergebnis');
  const out: Ticker[] = [];
  for (const coin of COINS) {
    const key = krakenKey(raw.result, coin.krakenRest);
    const row = key ? raw.result[key] : undefined;
    if (!row) continue;
    const last = Array.isArray(row.c) ? num(row.c[0]) : NaN;
    const bid = Array.isArray(row.b) ? num(row.b[0]) : 0;
    const ask = Array.isArray(row.a) ? num(row.a[0]) : 0;
    const high = Array.isArray(row.h) ? num(row.h[1] ?? row.h[0]) : 0;
    const low = Array.isArray(row.l) ? num(row.l[1] ?? row.l[0]) : 0;
    const volume = Array.isArray(row.v) ? num(row.v[1] ?? row.v[0]) : 0;
    if (!(last > 0)) continue;
    out.push(ticker({ symbol: coin.symbol, price: last, open24h: num(row.o), high24h: high, low24h: low, volume24h: volume, bid, ask }));
  }
  return out;
}

async function loadKrakenBooks(): Promise<{ symbol: string; book: Book }[]> {
  return mapCoins(async (symbol) => {
    const coin = coinBySymbol(symbol)!;
    const raw = (await fetchJson(`https://api.kraken.com/0/public/Depth?pair=${coin.krakenRest}&count=20`)) as {
      result?: Record<string, { bids?: unknown; asks?: unknown }>;
    };
    const key = raw.result ? krakenKey(raw.result, coin.krakenRest) : undefined;
    const row = key && raw.result ? raw.result[key] : undefined;
    if (!row) return null;
    return { symbol, book: { bids: levels(row.bids, true), asks: levels(row.asks, false), at: Date.now() } };
  });
}

async function loadKrakenCandles(full: boolean): Promise<Record<string, Candle[]>> {
  const entries = await mapCoins(async (symbol) => {
    const coin = coinBySymbol(symbol)!;
    const raw = (await fetchJson(`https://api.kraken.com/0/public/OHLC?pair=${coin.krakenRest}&interval=1`)) as {
      result?: Record<string, unknown>;
    };
    const key = raw.result ? krakenKey(raw.result, coin.krakenRest) : undefined;
    const rows = key && raw.result ? raw.result[key] : undefined;
    const candles: Candle[] = [];
    if (Array.isArray(rows)) {
      const slice = full ? rows.slice(-240) : rows.slice(-5);
      for (const row of slice) {
        if (!Array.isArray(row)) continue;
        const candle = candleFrom(ms(num(row[0])), row[1], row[2], row[3], row[4], row[6]);
        if (candle) candles.push(candle);
      }
    }
    return [symbol, candles] as const;
  });
  return Object.fromEntries(entries);
}

async function loadCoinbaseTickers(): Promise<Ticker[]> {
  return mapCoins(async (symbol) => {
    const coin = coinBySymbol(symbol)!;
    const [tick, stats] = await Promise.all([
      fetchJson(`https://api.exchange.coinbase.com/products/${coin.coinbase}/ticker`) as Promise<Record<string, unknown>>,
      fetchJson(`https://api.exchange.coinbase.com/products/${coin.coinbase}/stats`) as Promise<Record<string, unknown>>,
    ]);
    const price = num(tick.price);
    if (!(price > 0)) return null;
    return ticker({
      symbol,
      price,
      open24h: num(stats.open),
      high24h: num(stats.high),
      low24h: num(stats.low),
      volume24h: num(stats.volume),
      bid: num(tick.bid),
      ask: num(tick.ask),
    });
  });
}

async function loadCoinbaseBooks(): Promise<{ symbol: string; book: Book }[]> {
  return mapCoins(async (symbol) => {
    const coin = coinBySymbol(symbol)!;
    const raw = (await fetchJson(`https://api.exchange.coinbase.com/products/${coin.coinbase}/book?level=2`, 8000)) as {
      bids?: unknown;
      asks?: unknown;
    };
    return { symbol, book: { bids: levels(raw.bids, true), asks: levels(raw.asks, false), at: Date.now() } };
  });
}

async function loadCoinbaseCandles(full: boolean): Promise<Record<string, Candle[]>> {
  const entries = await mapCoins(async (symbol) => {
    const coin = coinBySymbol(symbol)!;
    const raw = await fetchJson(`https://api.exchange.coinbase.com/products/${coin.coinbase}/candles?granularity=60`);
    const candles: Candle[] = [];
    if (Array.isArray(raw)) {
      for (const row of raw) {
        if (!Array.isArray(row)) continue;
        const candle = candleFrom(ms(num(row[0])), row[3], row[2], row[1], row[4], row[5]);
        if (candle) candles.push(candle);
      }
    }
    candles.sort((a, b) => a.t - b.t);
    return [symbol, full ? candles.slice(-240) : candles.slice(-5)] as const;
  });
  return Object.fromEntries(entries);
}

function rawText(data: unknown): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString();
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString();
  if (Array.isArray(data) && data.every((part) => Buffer.isBuffer(part))) return Buffer.concat(data).toString();
  return String(data);
}

export function driverFactories(): (() => Driver)[] {
  return [
    () => new BinanceDriver(),
    () => new PollDriver({
      id: 'okx',
      quote: 'USDT',
      intervalMs: 2500,
      booksEvery: 1,
      probe: async () => {
        const raw = (await fetchJson('https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT', 5000)) as { code?: string };
        if (raw.code !== '0') throw new Error('OKX nicht erreichbar');
      },
      loadTickers: loadOkxTickers,
      loadBooks: loadOkxBooks,
      loadCandles: loadOkxCandles,
    }),
    () => new PollDriver({
      id: 'kraken',
      quote: 'USDT',
      intervalMs: 2500,
      booksEvery: 1,
      probe: async () => {
        const raw = (await fetchJson('https://api.kraken.com/0/public/Ticker?pair=XBTUSDT', 5000)) as { error?: string[] };
        if (raw.error?.length) throw new Error(raw.error.join(','));
      },
      loadTickers: loadKrakenTickers,
      loadBooks: loadKrakenBooks,
      loadCandles: loadKrakenCandles,
    }),
    () => new PollDriver({
      id: 'coinbase',
      quote: 'USD',
      intervalMs: 4000,
      booksEvery: 4,
      probe: () => fetchJson('https://api.exchange.coinbase.com/products/BTC-USD/ticker', 5000).then(() => undefined),
      loadTickers: loadCoinbaseTickers,
      loadBooks: loadCoinbaseBooks,
      loadCandles: loadCoinbaseCandles,
    }),
  ];
}
