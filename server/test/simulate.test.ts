import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TradingEngine } from '../src/bot/engine.js';
import { LiveBroker, type ExchangePort } from '../src/bot/live.js';
import { judgeBinary, judgeSpot, seedFrom, type BinarySimInput, type SpotSimInput } from '../src/bot/simulate.js';
import { Store } from '../src/bot/store.js';
import type { BotConfig, Candle, Mark } from '../src/types.js';

const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);

function spot(overrides: Partial<SpotSimInput> = {}): SpotSimInput {
  return {
    returns: Array.from({ length: 80 }, () => 0.0008),
    entry: 100,
    notional: 200,
    equity: 10_000,
    feeBps: 10,
    slippageBps: 5,
    stopPct: 2,
    takePct: 1.2,
    horizon: 30,
    paths: 2000,
    seed: 42,
    minWinRate: 0.52,
    minEv: 0,
    maxDrawdownPct: 1.5,
    symbol: 'SOL',
    agentId: 'agent-sol',
    strategy: 'mean_reversion',
    at: NOW,
    ...overrides,
  };
}

function binary(overrides: Partial<BinarySimInput> = {}): BinarySimInput {
  return {
    pWin: 0.8,
    nEff: 40,
    ask: 0.55,
    stake: 25,
    equity: 10_000,
    feeBps: 10,
    paths: 2000,
    seed: 7,
    minWinRate: 0.52,
    minEv: 0,
    maxDrawdownPct: 1.5,
    symbol: 'BTC',
    agentId: 'muster-agent',
    strategy: 'pattern',
    at: NOW,
    ...overrides,
  };
}

describe('Simulationstor', () => {
  it('liefert bei gleichem Seed dieselben Pfade', () => {
    const first = judgeSpot(spot());
    const second = judgeSpot(spot());
    expect(first.paths).toBe(2000);
    expect(first.ev).toBe(second.ev);
    expect(first.winRate).toBe(second.winRate);
    expect(first.p5).toBe(second.p5);
    expect(first.p50).toBe(second.p50);
    expect(first.p95).toBe(second.p95);
    expect(first.worstDrawdown).toBe(second.worstDrawdown);
    expect(first.fan).toEqual(second.fan);
    expect(first.bins).toEqual(second.bins);
    expect(first.verdict).toBe('pass');
    expect(first.ev).toBeGreaterThan(0);
    expect(seedFrom(['SOL', 1])).toBe(seedFrom(['SOL', 1]));
    expect(seedFrom(['SOL', 1])).not.toBe(seedFrom(['SOL', 2]));
  });

  it('verwirft einen fallenden Bootstrap wegen negativem EV', () => {
    const run = judgeSpot(spot({ returns: Array.from({ length: 80 }, () => -0.0015), seed: 9 }));
    expect(run.verdict).toBe('reject');
    expect(run.ev).toBeLessThan(0);
    expect(run.reason).toMatch(/^Simulation: EV .+ → verworfen$/);
    expect(run.winRate).not.toBeNull();
    expect(run.p5).toBeLessThanOrEqual(run.p50!);
    expect(run.p50).toBeLessThanOrEqual(run.p95!);
    expect(run.fan.length).toBeGreaterThan(0);
  });

  it('verwirft, wenn die Kurse für den Bootstrap nicht reichen', () => {
    const run = judgeSpot(spot({ returns: Array.from({ length: 12 }, () => 0.01) }));
    expect(run.verdict).toBe('reject');
    expect(run.reason).toBe('Simulation: zu wenig Kurse → verworfen');
    expect(run.ev).toBeNull();
    expect(run.winRate).toBeNull();
    expect(run.fan).toEqual([]);
  });

  it('verwirft einen zu großen Drawdown trotz positivem EV', () => {
    const returns = [...Array.from({ length: 4 }, () => -0.012), ...Array.from({ length: 40 }, () => 0.004)];
    const run = judgeSpot(
      spot({
        returns,
        horizon: 30,
        notional: 400,
        equity: 400,
        stopPct: 8,
        takePct: 3,
        maxDrawdownPct: 0.5,
        seed: 3,
      }),
    );
    expect(run.ev).toBeGreaterThan(0);
    expect(run.winRate).toBeGreaterThanOrEqual(0.52);
    expect(run.verdict).toBe('reject');
    expect(run.reason).toMatch(/Drawdown .+ → verworfen/);
    expect(run.worstDrawdown).toBeLessThan(0);
  });

  it('gibt einen klaren Up/Down-Kontrakt frei und hält einen dünnen zurück', () => {
    const strong = judgeBinary(binary());
    const again = judgeBinary(binary());
    expect(strong.verdict).toBe('pass');
    expect(strong.ev).toBe(again.ev);
    expect(strong.fan).toEqual(again.fan);
    expect(strong.tailEv).toBeGreaterThan(0);
    expect(strong.kind).toBe('binary');
    const thin = judgeBinary(binary({ pWin: 0.56, nEff: 25, ask: 0.5, seed: 11 }));
    expect(thin.ev).toBeGreaterThan(0);
    expect(thin.tailEv).toBeLessThan(0);
    expect(thin.verdict).toBe('reject');
    expect(thin.reason).toMatch(/^Simulation: EV .+ → verworfen$/);
  });
});

function harness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-sim-'));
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
  return { engine, calls };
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

describe('Simulation vor dem Kauf', () => {
  it('kauft im Papierhandel nicht, wenn die Simulation verwirft', async () => {
    const { engine } = harness();
    const config: BotConfig = structuredClone(engine.state.config);
    for (const agent of config.agents) {
      agent.enabled = agent.symbol === 'SOL';
      if (agent.symbol === 'SOL') agent.params.lookback = 20;
    }
    config.sim.mode = 'streng';
    engine.applyConfig(config, NOW);
    const closes = [...Array.from({ length: 50 }, () => 100), 80, 80];
    engine.setCandleSource(() => candlesFrom(closes));
    engine.setMark('SOL', mark(closes[closes.length - 1]!));
    await engine.signal('SOL', NOW);
    expect(engine.state.paper.positions.SOL).toBeUndefined();
    expect(engine.state.simulation.rejected).toBe(1);
    expect(engine.state.simulation.executed).toBe(0);
    expect(engine.state.simulation.latest?.verdict).toBe('reject');
    expect(engine.state.paper.log.some((line) => line.text.includes('Streng: verworfen'))).toBe(true);
  });

  it('kauft, wenn die Pfade die Schwellen schaffen', async () => {
    const { engine } = harness();
    const config: BotConfig = structuredClone(engine.state.config);
    for (const agent of config.agents) {
      agent.enabled = agent.symbol === 'ADA';
      if (agent.symbol === 'ADA') {
        agent.strategy = 'grid';
        agent.params.stepPct = 1;
        agent.params.levels = 2;
        agent.stopLossPct = 3;
        agent.takeProfitPct = 2;
      }
    }
    config.sim.horizonMin = 20;
    config.feeBps = 10;
    config.slippageBps = 0;
    engine.applyConfig(config, NOW);
    const closes: number[] = [100];
    for (let i = 0; i < 70; i++) closes.push(closes[closes.length - 1]! * 1.001);
    engine.setCandleSource(() => candlesFrom(closes));
    engine.setMark('ADA', mark(100));
    await engine.protect(NOW);
    expect(engine.state.paper.orders.some((order) => order.side === 'buy')).toBe(true);
    engine.setMark('ADA', mark(99, NOW + 1000));
    await engine.protect(NOW + 1000);
    expect(engine.state.paper.positions.ADA?.qty).toBeGreaterThan(0);
    expect(engine.state.simulation.executed).toBe(1);
    expect(engine.state.simulation.latest?.verdict).toBe('pass');
    expect(engine.state.simulation.latest?.symbol).toBe('ADA');
  });

  it('schickt keine Live-Order, wenn die Simulation verwirft', async () => {
    const { engine, calls } = harness();
    const config: BotConfig = structuredClone(engine.state.config);
    for (const agent of config.agents) agent.enabled = agent.symbol === 'XRP';
    const xrp = config.agents.find((agent) => agent.symbol === 'XRP')!;
    xrp.strategy = 'mean_reversion';
    xrp.params.lookback = 20;
    xrp.params.bandK = 1.6;
    config.liveBudget = 10_000;
    config.maxOrderNotional = 5000;
    engine.applyConfig(config, NOW);
    await engine.requestArm(NOW);
    engine.state.live.day = '2026-12-15';
    engine.state.live.dayStartEquity = engine.state.live.baseline;
    const closes = [...Array.from({ length: 50 }, () => 1), 0.8, 0.8];
    engine.setCandleSource(() => candlesFrom(closes));
    engine.setMark('XRP', mark(closes[closes.length - 1]!));
    await engine.signal('XRP', NOW);
    expect(calls).toEqual([]);
    expect(engine.state.live.positions.XRP).toBeUndefined();
    expect(engine.state.simulation.rejected).toBe(1);
    expect(engine.state.live.log.some((line) => line.text.includes('verworfen'))).toBe(true);
  });
});
