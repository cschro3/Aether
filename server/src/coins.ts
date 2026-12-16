export interface CoinSpec {
  symbol: string;
  name: string;
  color: string;
  binance: string;
  okx: string;
  krakenWs: string;
  krakenRest: string;
  coinbase: string;
}

/**
 * Handelsuniversum. Eine weitere Münze: hier einen Eintrag ergänzen
 * (Paare je Quelle) und den Server neu starten. Den Agenten legst du
 * danach in den Einstellungen an — siehe README.
 */
export const COINS: CoinSpec[] = [
  { symbol: 'BTC', name: 'Bitcoin', color: '#ffb020', binance: 'BTCUSDT', okx: 'BTC-USDT', krakenWs: 'BTC/USDT', krakenRest: 'XBTUSDT', coinbase: 'BTC-USD' },
  { symbol: 'ETH', name: 'Ether', color: '#7aa2ff', binance: 'ETHUSDT', okx: 'ETH-USDT', krakenWs: 'ETH/USDT', krakenRest: 'ETHUSDT', coinbase: 'ETH-USD' },
  { symbol: 'SOL', name: 'Solana', color: '#3dffb0', binance: 'SOLUSDT', okx: 'SOL-USDT', krakenWs: 'SOL/USDT', krakenRest: 'SOLUSDT', coinbase: 'SOL-USD' },
  { symbol: 'XRP', name: 'XRP', color: '#3dccff', binance: 'XRPUSDT', okx: 'XRP-USDT', krakenWs: 'XRP/USDT', krakenRest: 'XRPUSDT', coinbase: 'XRP-USD' },
  { symbol: 'ADA', name: 'Cardano', color: '#ff4fd8', binance: 'ADAUSDT', okx: 'ADA-USDT', krakenWs: 'ADA/USDT', krakenRest: 'ADAUSDT', coinbase: 'ADA-USD' },
  { symbol: 'LINK', name: 'Chainlink', color: '#c084fc', binance: 'LINKUSDT', okx: 'LINK-USDT', krakenWs: 'LINK/USDT', krakenRest: 'LINKUSDT', coinbase: 'LINK-USD' },
];

export function coinBySymbol(symbol: string): CoinSpec | undefined {
  return COINS.find((c) => c.symbol === symbol);
}

export function symbolFromBinance(pair: string): string | undefined {
  return COINS.find((c) => c.binance === pair.toUpperCase())?.symbol;
}
