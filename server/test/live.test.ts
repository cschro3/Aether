import { afterEach, describe, expect, it } from 'vitest';
import { decideMode, LiveBroker, liveConfigStatus, LIVE_PHRASE } from '../src/bot/live.js';

const ENV_KEYS = ['LIVE_TRADING_ENABLED', 'EXCHANGE_API_KEY', 'EXCHANGE_API_SECRET', 'EXCHANGE_ID', 'EXCHANGE_API_PASSWORD'] as const;
const previous = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = previous[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('Live-Sperre', () => {
  it('bleibt ohne Schlüssel zu', () => {
    delete process.env.EXCHANGE_API_KEY;
    delete process.env.EXCHANGE_API_SECRET;
    process.env.LIVE_TRADING_ENABLED = 'false';
    const status = liveConfigStatus();
    expect(status.configured).toBe(false);
    expect(JSON.stringify(status)).not.toMatch(/apiKey|password|secret/i);
    const denied = decideMode({ requested: 'live', confirmation: LIVE_PHRASE });
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.status).toBe(403);
    expect(decideMode({ requested: 'paper' }).ok).toBe(true);
    expect(decideMode({ requested: 'live', confirmation: 'ja' }).ok).toBe(false);
  });

  it('verlangt die exakte Bestätigung, auch wenn Schlüssel gesetzt sind', () => {
    process.env.LIVE_TRADING_ENABLED = 'true';
    process.env.EXCHANGE_ID = 'kraken';
    process.env.EXCHANGE_API_KEY = 'super-secret-key-xyz';
    process.env.EXCHANGE_API_SECRET = 'super-secret-value-xyz';
    const status = liveConfigStatus();
    expect(status.configured).toBe(true);
    expect(status.exchangeId).toBe('kraken');
    expect(JSON.stringify(status)).not.toContain('super-secret');
    expect(decideMode({ requested: 'live', confirmation: LIVE_PHRASE }).ok).toBe(true);
    expect(decideMode({ requested: 'live', confirmation: 'live handeln' }).ok).toBe(false);
  });

  it('sendet in Tests keine echten Orders', async () => {
    process.env.LIVE_TRADING_ENABLED = 'true';
    process.env.EXCHANGE_API_KEY = 'super-secret-key-xyz';
    process.env.EXCHANGE_API_SECRET = 'super-secret-value-xyz';
    const broker = new LiveBroker();
    await expect(
      broker.market({ base: 'BTC', side: 'buy', qty: 1, refPrice: 100, maxNotional: 1000, reason: 'Test' }),
    ).rejects.toThrow(/Tests verboten/);
    await expect(broker.arm()).rejects.toThrow(/Tests verboten/);
    expect(broker.ready).toBe(false);
  });

  it('lehnt Orders über dem harten Limit ab, bevor der Port sie sieht', async () => {
    let called = 0;
    const broker = new LiveBroker({
      id: 'mock',
      quote: 'USDT',
      async market() {
        called += 1;
        return { id: '1', qty: 1, price: 1, fee: 0 };
      },
      async cancelAll() {},
      async freeQuote() {
        return 10;
      },
    });
    await expect(
      broker.market({ base: 'BTC', side: 'buy', qty: 2, refPrice: 100, maxNotional: 50, reason: 'zu groß' }),
    ).rejects.toThrow(/Limit/);
    expect(called).toBe(0);
  });
});
