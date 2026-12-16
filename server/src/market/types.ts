export interface Ticker {
  symbol: string;
  price: number;
  open24h: number;
  high24h: number;
  low24h: number;
  volume24h: number;
  bid: number;
  ask: number;
  at: number;
}

export interface Book {
  bids: [number, number][];
  asks: [number, number][];
  at: number;
}

export interface Sink {
  ticker(ticker: Ticker): void;
  book(symbol: string, book: Book): void;
  candle(symbol: string, candle: import('../types.js').Candle): void;
}

export interface Driver {
  id: string;
  quote: 'USDT' | 'USD';
  probe(): Promise<void>;
  start(sink: Sink): Promise<void>;
  stop(): void;
}
