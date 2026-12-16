import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TradingEngine } from '../src/bot/engine.js';
import { LiveBroker, type ExchangePort } from '../src/bot/live.js';
import { decideMode, effectiveSimMode, gateLine } from '../src/bot/simulate.js';
import { Store } from '../src/bot/store.js';
import type { BotConfig, Candle, Mark } from '../src/types.js';

const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const LIMITS = { minEv: 0, minWinRate: 0.52, maxDrawdownPct: 1.5 };

describe('Simulationsmodi', () => {
  it('lässt Locker einen leicht negativen Erwartungswert zu und hält Streng dicht', () => {
    const notional = 200;
    const mild = { ev: -notional * 0.0004, winRate: 0.46, tailEv: -notional * 0.0004, worstDrawdownPct: 1 };
    expect(decideMode(mild, 'streng', notional, LIMITS)).toBe('reject');
    expect(decideMode(mild, 'locker', notional, LIMITS)).toBe('pass');
    expect(decideMode(mild, 'anzeigen', notional, LIMITS)).toBe('pass');
    expect(decideMode({ ...mild, ev: -notional * 0.0006 }, 'locker', notional, LIMITS)).toBe('reject');
    expect(decideMode({ ...mild, winRate: 0.44 }, 'locker', notional, LIMITS)).toBe('reject');
    expect(decideMode({ ...mild, worstDrawdownPct: 2 }, 'locker', notional, LIMITS)).toBe('reject');
    expect(decideMode({ ev: null, winRate: null, tailEv: null, worstDrawdownPct: null }, 'anzeigen', notional, LIMITS)).toBe('pass');
    expect(decideMode({ ev: null, winRate: null, tailEv: null, worstDrawdownPct: null }, 'streng', notional, LIMITS)).toBe('reject');
    expect(decideMode({ ev: null, winRate: null, tailEv: null, worstDrawdownPct: null }, 'locker', notional, LIMITS)).toBe('reject');
  });

  it('fällt live von Nur anzeigen auf Streng zurück', () => {
    expect(effectiveSimMode('anzeigen', 'live')).toBe('streng');
    expect(effectiveSimMode('anzeigen', 'paper')).toBe('anzeigen');
    expect(effectiveSimMode('locker', 'live')).toBe('locker');
  });

  it('schreibt die Entscheidungsspur mit den anderen Modi', () => {
    const line = gateLine('XRP', -0.98, 'anzeigen', { streng: 'reject', locker: 'reject', anzeigen: 'pass' });
    expect(line).toContain('XRP: Simulation EV');
    expect(line).toContain('-0,98');
    expect(line).toContain('Nur anzeigen: gehandelt (Streng und Locker hätten verworfen)');
    expect(gateLine('XRP', -0.98, 'streng', { streng: 'reject', locker: 'pass', anzeigen: 'pass' })).toContain(
      'Streng: verworfen (Locker und Nur anzeigen hätten gehandelt)',
    );
  });
});

function harness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-gate-'));
  const calls: string[] = [];
  const port: ExchangePort = {
    id: 'mock',
    quote: 'USDT',
    async market(req) {
      calls.push(`${req.side}:${req.base}:${req.qty}`);
      return { id: 'mock', qty: req.qty, price: req.refPrice, fee: 0 };
    },
    async cancelAll() {},
    async freeQuote() {
      return 100_000;
    },
  };
  const store = new Store(dir);
  store.state.paper.day = '2026-12-15';
  store.state.paper.dayStartEquity = store.state.paper.baseline;
  const engine = new TradingEngine(store, new LiveBroker(port));
  return { engine, store, calls, dir };
}

function mark(price: number, at = NOW): Mark {
  return { price, bid: price, ask: price, at };
}

function candlesFrom(closes: number[]): Candle[] {
  return closes.map((close, index) => ({
    t: NOW - (closes.length - index) * 60_000,
    o: close,
    h: close,
    l: close,
    c: close,
    v: 1,
  }));
}

describe('Schattenbücher', () => {
  it('handelt im Papier nur anzeigend und merkt sich, dass Streng verworfen hätte', async () => {
    const { engine, store, dir } = harness();
    const config: BotConfig = structuredClone(engine.state.config);
    for (const agent of config.agents) agent.enabled = agent.symbol === 'SOL';
    const sol = config.agents.find((agent) => agent.symbol === 'SOL')!;
    sol.params.lookback = 20;
    expect(config.sim.mode).toBe('anzeigen');
    engine.applyConfig(config, NOW);
    const closes = [...Array.from({ length: 50 }, () => 100), 80, 80];
    engine.setCandleSource(() => candlesFrom(closes));
    engine.setMark('SOL', mark(80));
    await engine.signal('SOL', NOW);
    expect(engine.state.paper.positions.SOL?.qty).toBeGreaterThan(0);
    expect(engine.state.shadow.anzeigen.entries).toBe(1);
    expect(engine.state.shadow.streng.entries).toBe(0);
    expect(engine.state.shadow.seen).toBe(1);
    expect(engine.state.paper.log.some((line) => /Nur anzeigen: gehandelt \(Streng( und Locker)? hätten? verworfen\)/.test(line.text))).toBe(true);
    engine.setMark('SOL', mark(1, NOW + 1000));
    await engine.protect(NOW + 1000);
    expect(engine.state.shadow.anzeigen.positions.SOL).toBeUndefined();
    expect(engine.state.shadow.anzeigen.fees).toBeGreaterThan(0);
    expect(engine.state.shadow.anzeigen.realized).toBeLessThan(0);
    expect(engine.state.shadow.anzeigen.wins + engine.state.shadow.anzeigen.losses).toBe(1);
    store.saveNow();
    const reloaded = new Store(dir);
    expect(reloaded.state.shadow.seen).toBe(1);
    expect(reloaded.state.shadow.anzeigen.entries).toBe(1);
    expect(reloaded.state.shadow.anzeigen.fees).toBeGreaterThan(0);
    expect(reloaded.state.config.sim.mode).toBe('anzeigen');
  });

  it('schickt live keine Order, wenn Nur anzeigen gespeichert ist', async () => {
    const { engine, calls } = harness();
    const config: BotConfig = structuredClone(engine.state.config);
    for (const agent of config.agents) agent.enabled = agent.symbol === 'XRP';
    const xrp = config.agents.find((agent) => agent.symbol === 'XRP')!;
    xrp.strategy = 'mean_reversion';
    xrp.params.lookback = 20;
    xrp.params.bandK = 1.6;
    config.sim.mode = 'anzeigen';
    config.liveBudget = 10_000;
    config.maxOrderNotional = 5000;
    engine.applyConfig(config, NOW);
    await engine.requestArm(NOW);
    expect(engine.state.mode).toBe('live');
    expect(engine.state.config.sim.mode).toBe('anzeigen');
    engine.state.live.day = '2026-12-15';
    engine.state.live.dayStartEquity = engine.state.live.baseline;
    const closes = [...Array.from({ length: 50 }, () => 1), 0.8, 0.8];
    engine.setCandleSource(() => candlesFrom(closes));
    engine.setMark('XRP', mark(0.8));
    await engine.signal('XRP', NOW);
    expect(calls).toEqual([]);
    expect(engine.state.live.positions.XRP).toBeUndefined();
    expect(engine.state.shadow.anzeigen.entries).toBeGreaterThanOrEqual(1);
    expect(engine.state.shadow.streng.entries).toBe(0);
    expect(engine.state.live.log.some((line) => /Streng: verworfen \(.*Nur anzeigen hätte[n]? gehandelt\)/.test(line.text))).toBe(true);
    expect(() => engine.setSimMode('anzeigen', NOW)).toThrow(/Nur anzeigen/);
  });
});
