import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { maCrossSignal } from '../src/bot/strategies.js';
import { TradingEngine } from '../src/bot/engine.js';
import { LiveBroker, type ExchangePort } from '../src/bot/live.js';
import { Store } from '../src/bot/store.js';
import { buildSnapshot } from '../src/snapshot.js';
import type { BotConfig, Candle, Mark } from '../src/types.js';
import type { HubView } from '../src/market/hub.js';

const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);

function harness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-'));
  const calls: string[] = [];
  const port: ExchangePort = {
    id: 'mock',
    quote: 'USDT',
    async market(req) {
      calls.push(`${req.side}:${req.base}:${req.qty}`);
      return { id: 'mock', qty: req.qty, price: req.refPrice, fee: req.qty * req.refPrice * 0.001 };
    },
    async cancelAll(base) {
      calls.push(`cancel:${base}`);
    },
    async freeQuote() {
      return 100_000;
    },
  };
  const store = new Store(dir);
  store.state.paper.day = '2026-12-15';
  store.state.paper.dayStartEquity = store.state.paper.baseline;
  store.state.paper.liveOrdersDay = '2026-12-15';
  const engine = new TradingEngine(store, new LiveBroker(port));
  return { engine, store, calls, dir };
}

function mark(price: number, at = NOW): Mark {
  return { price, bid: price, ask: price, at };
}

function candlesFrom(closes: number[], end = NOW): Candle[] {
  return closes.map((close, index) => ({
    t: end - (closes.length - index) * 60_000,
    o: close,
    h: close,
    l: close,
    c: close,
    v: 1,
  }));
}

function risingCross(): number[] {
  const closes: number[] = [];
  for (let i = 0; i < 40; i++) closes.push(100 - i * 0.2);
  for (let i = 0; i < 25; i++) closes.push(closes[closes.length - 1]! + 0.55);
  return closes;
}

describe('Engine', () => {
  it('kauft und nimmt Gewinn im Papierhandel, ohne die Börse zu rufen', async () => {
    const { engine, calls } = harness();
    const closes = risingCross();
    let buyAt = -1;
    for (let i = 30; i < closes.length; i++) {
      if (maCrossSignal(closes.slice(0, i + 1), 8, 21) === 'buy') {
        buyAt = i;
        break;
      }
    }
    expect(buyAt).toBeGreaterThan(0);
    const used = closes.slice(0, buyAt + 1);
    const config: BotConfig = structuredClone(engine.state.config);
    for (const agent of config.agents) agent.enabled = agent.symbol === 'BTC';
    config.feeBps = 0;
    config.slippageBps = 0;
    config.sim.enabled = false;
    engine.applyConfig(config, NOW);
    const series = candlesFrom(used);
    engine.setCandleSource(() => series);
    const price = used[used.length - 1]!;
    engine.setMark('BTC', mark(price));
    await engine.signal('BTC', NOW);
    expect(engine.state.paper.positions.BTC?.qty).toBeGreaterThan(0);
    expect(calls).toEqual([]);
    const entry = engine.state.paper.positions.BTC!.grossCost / engine.state.paper.positions.BTC!.qty;
    engine.setMark('BTC', mark(entry * 1.02, NOW + 1000));
    await engine.protect(NOW + 1000);
    expect(engine.state.paper.positions.BTC).toBeUndefined();
    expect(engine.state.paper.wins).toBe(1);
    expect(engine.state.paper.realizedPnl).toBeGreaterThan(0);
    expect(calls).toEqual([]);
  });

  it('stoppt aus und blockiert neue Käufe am Tageslimit', async () => {
    const { engine } = harness();
    const config: BotConfig = structuredClone(engine.state.config);
    for (const agent of config.agents) {
      agent.enabled = agent.symbol === 'ADA';
      if (agent.symbol === 'ADA') {
        agent.strategy = 'grid';
        agent.positionPct = 30;
        agent.stopLossPct = 1;
        agent.params.stepPct = 1;
        agent.params.levels = 3;
      }
    }
    config.feeBps = 0;
    config.slippageBps = 0;
    config.sim.enabled = false;
    config.maxDailyLoss = 10;
    config.maxOrderNotional = 5000;
    engine.applyConfig(config, NOW);
    engine.setMark('ADA', mark(100));
    await engine.protect(NOW);
    expect(engine.state.paper.orders.some((order) => order.side === 'buy')).toBe(true);
    engine.setMark('ADA', mark(98.5, NOW + 1000));
    await engine.protect(NOW + 1000);
    expect(engine.state.paper.positions.ADA).toBeDefined();
    engine.setMark('ADA', mark(97, NOW + 2000));
    await engine.protect(NOW + 2000);
    expect(engine.state.paper.positions.ADA).toBeUndefined();
    expect(engine.state.paper.realizedPnl).toBeLessThan(-10);
    expect(engine.state.paper.dailyHalt).toBe(true);
    expect(engine.state.paper.orders.some((order) => order.side === 'buy')).toBe(false);
  });

  it('Not-Aus löscht Orders und handelt nicht weiter', async () => {
    const { engine } = harness();
    const config: BotConfig = structuredClone(engine.state.config);
    for (const agent of config.agents) agent.enabled = agent.symbol === 'LINK';
    config.feeBps = 0;
    config.slippageBps = 0;
    engine.applyConfig(config, NOW);
    engine.setMark('LINK', mark(20));
    await engine.protect(NOW);
    expect(engine.state.paper.orders.length).toBeGreaterThan(0);
    await engine.requestKill(NOW);
    expect(engine.state.halted).toBe(true);
    expect(engine.state.paper.orders).toEqual([]);
    engine.setMark('LINK', mark(10, NOW + 1000));
    await engine.protect(NOW + 1000);
    expect(engine.state.paper.positions.LINK).toBeUndefined();
    expect(engine.state.paper.orders).toEqual([]);
  });

  it('spielt Kerzen nach, ohne Live-Orders zu erzeugen', async () => {
    const { engine, calls } = harness();
    const config: BotConfig = structuredClone(engine.state.config);
    for (const agent of config.agents) agent.enabled = agent.symbol === 'BTC';
    config.feeBps = 0;
    config.slippageBps = 0;
    config.sim.enabled = false;
    engine.applyConfig(config, NOW);
    engine.state.paper = {
      ...engine.state.paper,
      fills: [],
      orders: [],
      positions: {},
      wins: 0,
      losses: 0,
      realizedPnl: 0,
    };
    const closes = risingCross();
    const series = candlesFrom(closes, NOW - 120_000);
    const summary = await engine.replay({ BTC: series }, NOW);
    expect(summary.fills).toBeGreaterThan(0);
    expect(calls).toEqual([]);
    expect(engine.state.paper.fills.every((fill) => fill.origin === 'replay')).toBe(true);
  });

  it('schickt im freigegebenen Live-Modus die Order an den Port', async () => {
    const { engine, calls } = harness();
    const closes = risingCross();
    let buyAt = -1;
    for (let i = 30; i < closes.length; i++) {
      if (maCrossSignal(closes.slice(0, i + 1), 8, 21) === 'buy') {
        buyAt = i;
        break;
      }
    }
    const used = closes.slice(0, buyAt + 1);
    const config: BotConfig = structuredClone(engine.state.config);
    for (const agent of config.agents) agent.enabled = agent.symbol === 'BTC';
    config.feeBps = 10;
    config.slippageBps = 0;
    config.sim.enabled = false;
    config.liveBudget = 10_000;
    config.maxOrderNotional = 5000;
    engine.applyConfig(config, NOW);
    await engine.requestArm(NOW);
    expect(engine.state.mode).toBe('live');
    expect(engine.sessionArmed).toBe(true);
    engine.state.live.day = '2026-12-15';
    engine.state.live.dayStartEquity = engine.state.live.baseline;
    const series = candlesFrom(used);
    engine.setCandleSource(() => series);
    engine.setMark('BTC', mark(used[used.length - 1]!));
    await engine.signal('BTC', NOW);
    expect(calls.some((call) => call.startsWith('buy:BTC'))).toBe(true);
    expect(engine.state.live.positions.BTC?.qty).toBeGreaterThan(0);
    expect(engine.state.paper.positions.BTC).toBeUndefined();
    expect(engine.state.live.fills[0]?.origin).toBe('live');
  });

  it('hält Live nach einem Neustart unscharf', async () => {
    const { engine, store, dir } = harness();
    await engine.requestArm(NOW);
    store.saveNow();
    const restarted = new Store(dir);
    const fresh = new TradingEngine(restarted, new LiveBroker());
    expect(restarted.state.mode).toBe('live');
    expect(fresh.sessionArmed).toBe(false);
    fresh.setMark('BTC', mark(100));
    await fresh.protect(NOW);
    expect(restarted.state.live.orders).toEqual([]);
    expect(restarted.state.live.positions.BTC).toBeUndefined();
  });

  it('Snapshot enthält das Ergebnis der Engine und keine Geheimnisse', async () => {
    process.env.EXCHANGE_API_KEY = 'super-secret-key-xyz';
    const { engine } = harness();
    engine.setMark('BTC', mark(100));
    const hub: HubView = {
      source: 'binance-vision',
      quote: 'USDT',
      ready: true,
      markets: [
        { symbol: 'BTC', name: 'Bitcoin', color: '#ffb020', price: 100, changePct: 1, high: 101, low: 99, volume: 10, bid: 100, ask: 100, at: NOW },
      ],
      books: {},
      candles: {},
    };
    const snap = buildSnapshot(engine, hub, NOW);
    const text = JSON.stringify(snap);
    expect(text).not.toContain('super-secret');
    expect(snap.account.equity).toBeGreaterThan(0);
    expect(snap.disclaimer).toMatch(/Keine Finanzberatung/);
    expect(snap.liveConfigured).toBe(false);
    delete process.env.EXCHANGE_API_KEY;
  });
});
