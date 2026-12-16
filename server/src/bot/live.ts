import type { LiveFill, LiveOrderRequest, Side } from '../types.js';
import { redact } from '../util.js';

export const LIVE_PHRASE = 'LIVE HANDELN';
export const RESUME_PHRASE = 'BOT STARTEN';
export const FLATTEN_PHRASE = 'POSITIONEN SCHLIESSEN';
export const MAX_LIVE_BUYS_PER_DAY = 40;

export interface LiveStatus {
  configured: boolean;
  exchangeId: string;
  sandbox: boolean;
  quote: string;
}

/** Liest nur, ob Live scharf geschaltet werden darf. Gibt niemals Schlüssel zurück. */
export function liveConfigStatus(): LiveStatus {
  const exchangeId = (process.env.EXCHANGE_ID || 'binance').trim().toLowerCase();
  const key = (process.env.EXCHANGE_API_KEY || '').trim();
  const secret = (process.env.EXCHANGE_API_SECRET || '').trim();
  const enabled = (process.env.LIVE_TRADING_ENABLED || '').trim() === 'true';
  const idOk = /^[a-z0-9]{2,32}$/.test(exchangeId);
  const quoteRaw = (process.env.EXCHANGE_QUOTE || 'USDT').trim().toUpperCase();
  const quote = /^[A-Z0-9]{3,8}$/.test(quoteRaw) ? quoteRaw : 'USDT';
  return {
    configured: enabled && idOk && key.length >= 8 && secret.length >= 8,
    exchangeId: idOk ? exchangeId : 'binance',
    sandbox: (process.env.EXCHANGE_SANDBOX || '').trim() === 'true',
    quote,
  };
}

export function decideMode(input: {
  requested: 'paper' | 'live';
  confirmation?: string;
}): { ok: true } | { ok: false; status: number; error: string } {
  if (input.requested === 'paper') return { ok: true };
  if ((input.confirmation ?? '').trim() !== LIVE_PHRASE) {
    return { ok: false, status: 400, error: 'Bestätigung fehlt. Bitte exakt LIVE HANDELN eingeben.' };
  }
  if (!liveConfigStatus().configured) {
    return {
      ok: false,
      status: 403,
      error: 'Live-Handel ist gesperrt. Auf dem Server fehlen LIVE_TRADING_ENABLED=true oder die API-Schlüssel.',
    };
  }
  return { ok: true };
}

export interface ExchangePort {
  id: string;
  quote: string;
  market(req: LiveOrderRequest): Promise<LiveFill>;
  cancelAll(base: string): Promise<void>;
  freeQuote(): Promise<number | null>;
}

interface CcxtOrder {
  id?: string;
  average?: number;
  price?: number;
  filled?: number;
  amount?: number;
  cost?: number;
  fee?: { cost?: number; currency?: string };
}

interface CcxtLike {
  id?: string;
  has: Record<string, boolean | undefined>;
  markets?: Record<string, { limits?: { amount?: { min?: number } } }>;
  loadMarkets(): Promise<unknown>;
  amountToPrecision(symbol: string, amount: number): string;
  createOrder(symbol: string, type: string, side: string, amount: number): Promise<CcxtOrder>;
  cancelAllOrders?(symbol: string): Promise<unknown>;
  fetchOpenOrders(symbol: string): Promise<{ id: string }[]>;
  cancelOrder(id: string, symbol: string): Promise<unknown>;
  fetchBalance(): Promise<{ free?: Record<string, number | undefined> }>;
  setSandboxMode?(on: boolean): void;
}

/**
 * Einziger Weg zu echten Orders. Ohne scharfe Server-Konfiguration und ohne
 * verbundene Börse wirft jede Methode. In Vitest ist der echte ccxt-Pfad gesperrt.
 */
export class LiveBroker {
  private port: ExchangePort | null;
  private readonly injected: boolean;

  constructor(port?: ExchangePort) {
    this.port = port ?? null;
    this.injected = port != null;
  }

  get ready(): boolean {
    return this.port != null;
  }

  get exchangeId(): string | null {
    return this.port?.id ?? null;
  }

  async arm(): Promise<void> {
    if (this.port) return;
    if (process.env.NODE_ENV === 'test') throw new Error('Live-Orders sind in Tests verboten');
    const status = liveConfigStatus();
    if (!status.configured) throw new Error('Live-Handel ist nicht konfiguriert');
    this.port = await connectCcxt(status);
  }

  async market(req: LiveOrderRequest): Promise<LiveFill> {
    if (process.env.NODE_ENV === 'test' && !this.injected) {
      throw new Error('Live-Orders sind in Tests verboten');
    }
    if (!this.injected && !liveConfigStatus().configured) {
      throw new Error('Live-Handel ist nicht konfiguriert');
    }
    if (!this.port) throw new Error('Börse nicht verbunden');
    const notional = req.qty * req.refPrice;
    if (!(req.qty > 0) || !(notional > 0) || notional > req.maxNotional * 1.05) {
      throw new Error('Ordergröße über dem harten Limit');
    }
    try {
      return await this.port.market(req);
    } catch (error) {
      throw new Error(redact(error instanceof Error ? error.message : String(error)));
    }
  }

  async cancelAll(base: string): Promise<void> {
    if (!this.port) throw new Error('Börse nicht verbunden');
    if (process.env.NODE_ENV === 'test' && !this.injected) {
      throw new Error('Live-Orders sind in Tests verboten');
    }
    try {
      await this.port.cancelAll(base);
    } catch (error) {
      throw new Error(redact(error instanceof Error ? error.message : String(error)));
    }
  }

  async freeQuote(): Promise<number | null> {
    if (!this.port) return null;
    try {
      return await this.port.freeQuote();
    } catch (error) {
      throw new Error(redact(error instanceof Error ? error.message : String(error)));
    }
  }
}

async function connectCcxt(status: LiveStatus): Promise<ExchangePort> {
  if (process.env.NODE_ENV === 'test') throw new Error('Live-Orders sind in Tests verboten');
  const mod = (await import('ccxt')) as { default?: Record<string, unknown> } & Record<string, unknown>;
  const lib = mod.default ?? mod;
  const Cls = lib[status.exchangeId] as (new (args: Record<string, unknown>) => CcxtLike) | undefined;
  if (typeof Cls !== 'function') throw new Error(`Unbekannte Börse: ${status.exchangeId}`);
  const password = (process.env.EXCHANGE_API_PASSWORD || '').trim();
  const ex = new Cls({
    apiKey: (process.env.EXCHANGE_API_KEY || '').trim(),
    secret: (process.env.EXCHANGE_API_SECRET || '').trim(),
    password: password || undefined,
    enableRateLimit: true,
    timeout: 20_000,
    options: { defaultType: 'spot' },
  });
  if (status.sandbox) {
    if (typeof ex.setSandboxMode !== 'function') throw new Error('Diese Börse hat im Adapter kein Sandbox-Flag.');
    ex.setSandboxMode(true);
  }
  await ex.loadMarkets();
  return new CcxtPort(ex, status.exchangeId, status.quote);
}

class CcxtPort implements ExchangePort {
  constructor(
    private readonly ex: CcxtLike,
    readonly id: string,
    readonly quote: string,
  ) {}

  private symbol(base: string): string {
    return `${base}/${this.quote}`;
  }

  async market(req: LiveOrderRequest): Promise<LiveFill> {
    const symbol = this.symbol(req.base);
    if (this.ex.markets && !this.ex.markets[symbol]) {
      throw new Error(`Markt ${symbol} ist auf ${this.id} nicht verfügbar`);
    }
    if (req.side === 'buy') {
      const free = await this.freeQuote();
      if (free == null || free < req.qty * req.refPrice * 1.01) {
        throw new Error('Zu wenig freies Börsen-Guthaben für diesen Kauf');
      }
    }
    let qty = req.qty;
    try {
      qty = Number(this.ex.amountToPrecision(symbol, req.qty));
    } catch {
      qty = Math.floor(req.qty * 1e6) / 1e6;
    }
    const min = this.ex.markets?.[symbol]?.limits?.amount?.min;
    if (min && qty < min) throw new Error('Menge liegt unter dem Börsenminimum');
    if (!(qty > 0)) throw new Error('Menge ist nach Präzisionsrundung 0');
    const order = await this.ex.createOrder(symbol, 'market', req.side, qty);
    return normalizeFill(order, req.side, req.base, this.quote);
  }

  async cancelAll(base: string): Promise<void> {
    const symbol = this.symbol(base);
    if (this.ex.has?.['cancelAllOrders'] && this.ex.cancelAllOrders) {
      await this.ex.cancelAllOrders(symbol);
      return;
    }
    const open = await this.ex.fetchOpenOrders(symbol);
    for (const order of open) await this.ex.cancelOrder(order.id, symbol);
  }

  async freeQuote(): Promise<number | null> {
    const bal = await this.ex.fetchBalance();
    const value = bal.free?.[this.quote];
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }
}

function normalizeFill(order: CcxtOrder, side: Side, base: string, quote: string): LiveFill {
  const filled = Number(order.filled ?? 0);
  const cost = Number(order.cost ?? 0);
  const price = Number(order.average ?? order.price ?? (filled > 0 && cost > 0 ? cost / filled : NaN));
  if (!(filled > 0) || !(price > 0)) throw new Error('Börse hat keinen ausführbaren Fill gemeldet');
  const feeInfo = order.fee;
  let fee = 0;
  let qty = filled;
  if (feeInfo && typeof feeInfo.cost === 'number' && Number.isFinite(feeInfo.cost)) {
    if (feeInfo.currency === base && side === 'buy') {
      qty = filled - feeInfo.cost;
      fee = feeInfo.cost * price;
    } else {
      fee = feeInfo.cost;
    }
  }
  if (!(qty > 0)) throw new Error('Fill-Menge nach Gebühr ist 0');
  return { id: String(order.id ?? ''), qty, price, fee: Math.max(0, fee) };
}
