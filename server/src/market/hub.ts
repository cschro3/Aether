import { COINS } from '../coins.js';
import { flow } from '../flow.js';
import type { Candle } from '../types.js';
import { sleep } from '../util.js';
import { upsertCandle } from './candles.js';
import { driverFactories } from './sources.js';
import type { Book, Driver, Sink, Ticker } from './types.js';

export interface HubMarket {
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

export interface HubView {
  source: string;
  quote: 'USDT' | 'USD';
  ready: boolean;
  markets: HubMarket[];
  books: Record<string, { bids: [number, number][]; asks: [number, number][] }>;
  candles: Record<string, Candle[]>;
}

export class MarketHub {
  source = '—';
  quote: 'USDT' | 'USD' = 'USDT';
  onTicker: ((symbol: string, ticker: Ticker) => void) | null = null;
  onCandleClose: ((symbol: string, candle: Candle) => void) | null = null;

  private readonly tickers = new Map<string, Ticker>();
  private readonly books = new Map<string, Book>();
  private readonly candles = new Map<string, Candle[]>();
  private readonly factories = driverFactories();
  private driver: Driver | null = null;
  private cursor = 0;
  private stopped = false;
  private emit = false;
  private lastIngest = 0;
  private task: Promise<void> | null = null;

  private readonly sink: Sink = {
    ticker: (ticker) => this.ingestTicker(ticker),
    book: (symbol, book) => this.ingestBook(symbol, book),
    candle: (symbol, candle) => this.ingestCandle(symbol, candle),
  };

  async start(): Promise<void> {
    this.stopped = false;
    this.task = this.loop();
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (this.hasEnough()) return;
      await sleep(250);
    }
  }

  arm(): void {
    this.emit = true;
  }

  stop(): void {
    this.stopped = true;
    this.emit = false;
    this.driver?.stop();
  }

  candlesOf(symbol: string): Candle[] {
    return this.candles.get(symbol) ?? [];
  }

  candleMap(): Record<string, Candle[]> {
    const out: Record<string, Candle[]> = {};
    for (const [symbol, list] of this.candles) out[symbol] = list.slice();
    return out;
  }

  view(): HubView {
    const markets: HubMarket[] = COINS.map((coin) => {
      const ticker = this.tickers.get(coin.symbol);
      const price = ticker?.price ?? 0;
      const open = ticker?.open24h ?? 0;
      return {
        symbol: coin.symbol,
        name: coin.name,
        color: coin.color,
        price,
        changePct: open > 0 && price > 0 ? ((price - open) / open) * 100 : 0,
        high: ticker?.high24h ?? 0,
        low: ticker?.low24h ?? 0,
        volume: ticker?.volume24h ?? 0,
        bid: ticker?.bid || price,
        ask: ticker?.ask || price,
        at: ticker?.at ?? 0,
      };
    });
    const books: HubView['books'] = {};
    for (const [symbol, book] of this.books) {
      books[symbol] = { bids: book.bids.slice(0, 14), asks: book.asks.slice(0, 14) };
    }
    const candles: Record<string, Candle[]> = {};
    for (const [symbol, list] of this.candles) candles[symbol] = list.slice(-180);
    return {
      source: this.source,
      quote: this.quote,
      ready: markets.some((m) => m.price > 0),
      markets,
      books,
      candles,
    };
  }

  private hasEnough(): boolean {
    let ready = 0;
    for (const coin of COINS) {
      const ticker = this.tickers.get(coin.symbol);
      const list = this.candles.get(coin.symbol);
      if (ticker && ticker.price > 0 && (list?.length ?? 0) >= 40) ready += 1;
    }
    return ready >= 4;
  }

  private async loop(): Promise<void> {
    let failures = 0;
    while (!this.stopped) {
      const factory = this.factories[this.cursor % this.factories.length]!;
      this.cursor += 1;
      const driver = factory();
      try {
        await driver.probe();
        await driver.start(this.sink);
        this.driver = driver;
        this.source = driver.id;
        this.quote = driver.quote;
        this.lastIngest = Date.now();
        console.log(`[aether] Marktdatenquelle: ${driver.id} (${driver.quote})`);
        failures = 0;
        while (!this.stopped && Date.now() - this.lastIngest < 15_000) await sleep(1000);
        if (this.stopped) break;
        console.warn(`[aether] ${driver.id} liefert nicht mehr, Quelle wird gewechselt`);
      } catch (error) {
        failures += 1;
        console.warn(`[aether] ${driver.id} nicht nutzbar: ${error instanceof Error ? error.message : error}`);
      } finally {
        driver.stop();
        if (this.driver === driver) this.driver = null;
      }
      await sleep(failures >= this.factories.length ? 5000 : 400);
    }
  }

  private ingestTicker(ticker: Ticker): void {
    if (!(ticker.price > 0)) return;
    const prev = this.tickers.get(ticker.symbol);
    const next: Ticker = {
      ...ticker,
      bid: ticker.bid > 0 ? ticker.bid : prev?.bid || ticker.price,
      ask: ticker.ask > 0 ? ticker.ask : prev?.ask || ticker.price,
      at: ticker.at || Date.now(),
    };
    this.tickers.set(ticker.symbol, next);
    this.lastIngest = Date.now();
    flow.tick(ticker.symbol, next.at);
    if (this.emit) this.onTicker?.(ticker.symbol, next);
  }

  private ingestBook(symbol: string, book: Book): void {
    this.books.set(symbol, book);
    flow.book(symbol);
    const ticker = this.tickers.get(symbol);
    const bid = book.bids[0]?.[0] ?? 0;
    const ask = book.asks[0]?.[0] ?? 0;
    if (ticker && (bid > 0 || ask > 0)) {
      if (bid > 0) ticker.bid = bid;
      if (ask > 0) ticker.ask = ask;
      ticker.at = Date.now();
      this.lastIngest = Date.now();
      if (this.emit) this.onTicker?.(symbol, ticker);
    } else {
      this.lastIngest = Date.now();
    }
  }

  private ingestCandle(symbol: string, candle: Candle): void {
    const current = this.candles.get(symbol) ?? [];
    const { candles, closed } = upsertCandle(current, candle);
    this.candles.set(symbol, candles);
    this.lastIngest = Date.now();
    if (closed && this.emit) this.onCandleClose?.(symbol, closed);
  }
}
