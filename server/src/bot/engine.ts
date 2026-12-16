import { COINS } from '../coins.js';
import { fmt, fmtPx, fmtSigned } from '../format.js';
import type { AgentConfig, Candle, Ledger, Mark, Origin, SimMode, StrategyId } from '../types.js';
import { nid, redact, round8, roundPrice, sleep, utcDay } from '../util.js';
import {
  applyExternalBuy,
  applyExternalSell,
  cancelOrders,
  emptyLedger,
  equityOf,
  paperBuy,
  paperSell,
  pushEquity,
  pushLog,
  resultLine,
  tradeLine,
} from './accounting.js';
import { strategyLabel } from './config.js';
import { LiveBroker, MAX_LIVE_BUYS_PER_DAY, liveConfigStatus } from './live.js';
import { emptyPattern, Store } from './store.js';
import { openContractValue } from './patternMatch.js';
import { flow } from '../flow.js';
import { alignReturns, signKey, sizeWeight, solvePortfolio } from './quantum.js';
import { SIM_MODES, emptyShadow, shadowBuy, shadowSell } from './shadow.js';
import { effectiveSimMode, emptySimulation, gateLine, judgeSpot, logReturns, modeDecisions, noteExecution, noteSimulation, seedFrom, simModeLabel } from './simulate.js';
import { gridLevels, maCrossSignal, meanReversionSignal, sma } from './strategies.js';

const MIN_HOLD_MS = 120_000;
const STALE_MS = 20_000;
const LIVE_GAP_MS = 2_000;
const COOLDOWN_MS = 15_000;

interface Action {
  kind: 'buy' | 'sell';
  symbol: string;
  agentId: string;
  strategy: StrategyId;
  qty: number;
  notional: number;
  price: number;
  applySlippage: boolean;
  stopPct: number;
  takePct: number;
  reason: string;
  orderId?: string;
}

function nearly(a: number, b: number, rel = 0.0002): boolean {
  const den = Math.max(Math.abs(a), Math.abs(b), 1e-9);
  return Math.abs(a - b) / den <= rel;
}

function dropForming(list: Candle[], now: number): Candle[] {
  const sorted = [...list].sort((a, b) => a.t - b.t);
  if (!sorted.length) return [];
  const last = sorted[sorted.length - 1]!;
  return now < last.t + 60_000 ? sorted.slice(0, -1) : sorted;
}

/**
 * Papier- und Live-Engine. Alle Orders laufen hier durch.
 * Live sendet nur, wenn die Sitzung scharf und der Broker verbunden ist.
 */
export class TradingEngine {
  readonly marks: Record<string, Mark> = {};
  sessionArmed = false;
  exchangeFree: number | null = null;

  private candleSource: (symbol: string) => Candle[] = () => [];
  private replaying = false;
  private replaySeries: Record<string, Candle[]> = {};
  private tail: Promise<void> = Promise.resolve();
  private protScheduled = false;
  patternHook: ((symbol: string, now: number) => Promise<void>) | null = null;
  private lastSample = 0;
  private lastLiveOrderAt = 0;
  private cooldown = new Map<string, number>();
  private logKeys = new Map<string, string>();

  constructor(
    readonly store: Store,
    readonly live: LiveBroker,
  ) {}

  get state() {
    return this.store.state;
  }

  setCandleSource(fn: (symbol: string) => Candle[]): void {
    this.candleSource = fn;
  }

  setMark(symbol: string, mark: Mark): void {
    this.marks[symbol] = mark;
  }

  adoptMarks(rows: { symbol: string; price: number; bid: number; ask: number }[], now: number): void {
    for (const row of rows) {
      if (!(row.price > 0)) continue;
      this.marks[row.symbol] = {
        price: row.price,
        bid: row.bid > 0 ? row.bid : row.price,
        ask: row.ask > 0 ? row.ask : row.price,
        at: now,
      };
    }
  }

  /** Setzt den Tageszähler auf das aktuelle Eigenkapital. Ergebnis gesamt bleibt unverändert. */
  anchorDay(now: number): void {
    const ledger = this.active();
    ledger.day = utcDay(now);
    ledger.dayStartEquity = this.equity(ledger);
    ledger.dailyHalt = false;
    ledger.liveOrdersDay = ledger.day;
    ledger.liveOrdersToday = 0;
    this.store.saveNow();
  }

  onTicker(symbol: string, ticker: { price: number; bid: number; ask: number; at: number }): void {
    if (this.replaying) return;
    if (!(ticker.price > 0)) return;
    this.marks[symbol] = {
      price: ticker.price,
      bid: ticker.bid > 0 ? ticker.bid : ticker.price,
      ask: ticker.ask > 0 ? ticker.ask : ticker.price,
      at: ticker.at || Date.now(),
    };
    if (this.protScheduled) return;
    this.protScheduled = true;
    void this.runExclusive(async () => {
      this.protScheduled = false;
      await this.runProtection(Date.now());
    });
  }

  onCandleClose(symbol: string): void {
    if (this.replaying) return;
    void this.runExclusive(async () => {
      await this.runSignal(symbol, Date.now());
      await this.runProtection(Date.now());
      if (this.patternHook) await this.patternHook(symbol, Date.now());
    });
  }

  runTask(task: () => Promise<void>): Promise<void> {
    return this.runExclusive(task);
  }

  protect(now: number): Promise<void> {
    return this.runExclusive(() => this.runProtection(now));
  }

  signal(symbol: string, now: number): Promise<void> {
    return this.runExclusive(async () => {
      await this.runSignal(symbol, now);
      await this.runProtection(now);
    });
  }

  enqueueReplay(input: Record<string, Candle[]>, now: number): Promise<{ fills: number; realized: number }> {
    return this.runExclusive(() => this.replay(input, now));
  }

  requestKill(now: number): Promise<void> {
    return this.runExclusive(() => this.kill(now));
  }

  requestResume(now: number): Promise<void> {
    return this.runExclusive(async () => this.resume(now));
  }

  requestFlatten(now: number): Promise<void> {
    return this.runExclusive(() => this.flatten(now));
  }

  requestReset(now: number): Promise<void> {
    return this.runExclusive(async () => this.resetPaper(now));
  }

  requestConfig(apply: () => void): Promise<void> {
    return this.runExclusive(async () => apply());
  }

  requestArm(now: number): Promise<void> {
    return this.runExclusive(() => this.armLive(now));
  }

  requestDisarm(now: number): Promise<void> {
    return this.runExclusive(() => this.disarm(now));
  }

  /** Nur aus requestConfig aufrufen, damit keine zweite Warteschlange entsteht. */
  setSimMode(mode: SimMode, now: number): void {
    if (this.state.mode === 'live' && mode === 'anzeigen') {
      throw new Error('Nur anzeigen gibt es nur im Papierhandel. Live bleibt bei Streng.');
    }
    this.state.config.sim.mode = mode;
    const effective = effectiveSimMode(mode, this.state.mode);
    this.log(this.active(), 'system', `Simulationstor: ${simModeLabel(effective)}.`, now);
    this.store.saveNow();
  }

  applyConfig(next: import('../types.js').BotConfig, now: number): void {
    const ledger = this.active();
    const prev = this.state.config;
    for (const agent of prev.agents) {
      const found = next.agents.find((item) => item.id === agent.id);
      const pos = Object.values(ledger.positions).find((item) => item.agentId === agent.id);
      const orders = ledger.orders.some((item) => item.agentId === agent.id);
      if (!found) {
        if (pos || orders) throw new Error(`${agent.symbol} hat eine offene Position oder Order und kann nicht entfernt werden.`);
        delete ledger.grid[agent.id];
        delete ledger.notes[agent.id];
        delete ledger.handled[agent.id];
      } else if (found.symbol !== agent.symbol || found.strategy !== agent.strategy) {
        if (pos || orders) throw new Error(`${agent.symbol}: Strategie oder Münze nur ohne Position wechseln.`);
        delete ledger.grid[agent.id];
        delete ledger.handled[agent.id];
      }
    }
    this.state.config = next;
    const cashNote = next.initialCash !== prev.initialCash ? ` Startkapital ${fmt(next.initialCash)} gilt nach dem Zurücksetzen.` : '';
    this.log(ledger, 'system', `Einstellungen gespeichert. Bestehende Stops bleiben am Einstiegspreis.${cashNote}`, now);
    this.store.saveNow();
  }

  requestSample(now: number): Promise<void> {
    return this.runExclusive(async () => {
      if (this.replaying) return;
      if (now - this.lastSample < 10_000) return;
      this.lastSample = now;
      const ledger = this.active();
      pushEquity(ledger, now, this.equity(ledger));
      this.maybeQuantum(now);
      this.store.saveSoon();
    });
  }

  async refreshBalance(): Promise<void> {
    if (!this.sessionArmed || !this.live.ready) return;
    try {
      this.exchangeFree = await this.live.freeQuote();
    } catch (error) {
      this.log(this.active(), 'risk', `Guthabenabfrage fehlgeschlagen: ${redact(error instanceof Error ? error.message : String(error))}`, Date.now());
    }
  }

  noteRestart(now: number): void {
    if (this.state.mode !== 'live') return;
    const text = 'Server neu gestartet. Live-Handel ist nicht scharf, bis du ihn erneut bestätigst. Es werden keine Orders gesendet.';
    const ledger = this.state.live;
    if (ledger.log[ledger.log.length - 1]?.text === text) return;
    this.log(ledger, 'risk', text, now);
    this.store.saveNow();
  }

  resetPaper(now: number): void {
    if (this.state.mode !== 'paper') throw new Error('Zurücksetzen nur im Papierhandel.');
    this.state.paper = emptyLedger(this.state.config.initialCash, now);
    this.state.pattern = emptyPattern();
    this.state.simulation = emptySimulation(now);
    this.state.shadow = emptyShadow(this.state.config.initialCash);
    this.state.replayed = true;
    this.log(this.state.paper, 'system', 'Papierkonto zurückgesetzt. Ergebnis, Orders und Nachspielstände sind gelöscht.', now);
    this.store.saveNow();
  }

  async replay(input: Record<string, Candle[]>, now: number): Promise<{ fills: number; realized: number }> {
    if (this.state.mode !== 'paper') throw new Error('Nachspiel nur im Papierhandel.');
    const ledger = this.state.paper;
    if (ledger.fills.length || Object.keys(ledger.positions).length || ledger.orders.length) {
      throw new Error('Nachspiel nur auf leerem Papierkonto. Bitte zuerst zurücksetzen.');
    }
    const events: { t: number; symbol: string; candle: Candle }[] = [];
    for (const [symbol, list] of Object.entries(input)) {
      for (const candle of dropForming(list, now)) events.push({ t: candle.t, symbol, candle });
    }
    events.sort((a, b) => a.t - b.t || a.symbol.localeCompare(b.symbol));
    if (!events.length) {
      this.log(ledger, 'system', 'Nachspiel übersprungen: keine geschlossenen Kerzen.', now);
      this.store.saveNow();
      return { fills: 0, realized: 0 };
    }

    this.replaying = true;
    this.replaySeries = {};
    ledger.equityCurve = [];
    pushEquity(ledger, events[0]!.t - 60_000, ledger.baseline);
    try {
      let index = 0;
      while (index < events.length) {
        const t = events[index]!.t;
        const batch: typeof events = [];
        while (index < events.length && events[index]!.t === t) batch.push(events[index++]!);
        for (const ev of batch) {
          (this.replaySeries[ev.symbol] ??= []).push(ev.candle);
          for (const px of [ev.candle.l, ev.candle.h, ev.candle.c]) {
            this.marks[ev.symbol] = { price: px, bid: px, ask: px, at: t };
            await this.runProtection(t);
          }
          await this.runSignal(ev.symbol, t);
        }
        pushEquity(ledger, t, this.equity(ledger));
      }
    } finally {
      this.replaying = false;
      this.replaySeries = {};
    }
    this.log(
      ledger,
      'system',
      `Nachspiel abgeschlossen: ${ledger.fills.length} Ausführungen, realisiert ${fmtSigned(ledger.realizedPnl)} USDT. Das sind simulierte Fills auf echten historischen Kerzen, kein Live-Handel.`,
      now,
    );
    pushEquity(ledger, now, this.equity(ledger));
    this.store.saveNow();
    return { fills: ledger.fills.length, realized: ledger.realizedPnl };
  }

  private async armLive(now: number): Promise<void> {
    await this.live.arm();
    if (!this.state.liveInitialized) {
      this.state.live = emptyLedger(this.state.config.liveBudget, now);
      this.state.liveInitialized = true;
    }
    this.state.mode = 'live';
    this.sessionArmed = true;
    try {
      this.exchangeFree = await this.live.freeQuote();
    } catch {
      this.exchangeFree = null;
    }
    const status = liveConfigStatus();
    this.log(
      this.state.live,
      'risk',
      `Live-Handel freigegeben (${this.live.exchangeId ?? status.exchangeId}${status.sandbox ? ', Sandbox' : ''}). Es können echte Market-Orders gesendet werden. Budget ${fmt(this.state.config.liveBudget)} ${status.quote}.${this.state.config.sim.mode === 'anzeigen' ? ' Nur anzeigen gilt nicht live. Die Vorprüfung ist streng.' : ''}`,
      now,
    );
    this.store.saveNow();
  }

  private async disarm(now: number): Promise<void> {
    if (this.live.ready) {
      for (const coin of COINS) {
        try {
          await this.live.cancelAll(coin.symbol);
        } catch (error) {
          this.log(this.state.paper, 'risk', `Storno ${coin.symbol}: ${redact(error instanceof Error ? error.message : String(error))}`, now);
        }
      }
    }
    this.sessionArmed = false;
    this.state.mode = 'paper';
    this.log(this.state.paper, 'system', 'Papierhandel aktiv. Es gehen keine Orders an die Börse. Was an der Börse offen ist, bleibt liegen.', now);
    this.store.saveNow();
  }

  private async kill(now: number): Promise<void> {
    this.state.halted = true;
    const ledger = this.active();
    const removed = cancelOrders(ledger, () => true);
    this.log(
      ledger,
      'risk',
      `Not-Aus. ${removed} lokale Orders entfernt. Signale, Stop-Loss und Take-Profit sind aus. Offene Positionen bleiben bestehen, bis du glattstellst oder den Bot fortsetzt.`,
      now,
    );
    this.store.saveNow();
    if (this.sessionArmed && this.live.ready) {
      for (const coin of COINS) {
        try {
          await this.live.cancelAll(coin.symbol);
        } catch (error) {
          this.log(ledger, 'risk', `Börsenstorno ${coin.symbol}: ${redact(error instanceof Error ? error.message : String(error))}`, now);
        }
      }
      this.log(ledger, 'system', 'Stornoanfrage für offene Börsenorders ist raus.', now);
      this.store.saveNow();
    }
  }

  private resume(now: number): void {
    if (this.state.mode === 'live' && !this.sessionArmed) {
      throw new Error('Live ist nach einem Neustart nicht scharf. Bitte den Live-Handel erneut bestätigen.');
    }
    this.state.halted = false;
    this.log(this.active(), 'system', 'Bot fortgesetzt. Ein erreichtes Tagesverlust-Limit bleibt aktiv.', now);
    this.store.saveNow();
  }

  private async flatten(now: number): Promise<void> {
    if (this.state.mode === 'live' && (!this.sessionArmed || !this.live.ready)) {
      throw new Error('Live-Sitzung ist nicht scharf. Erst freigeben oder die Position direkt an der Börse schließen.');
    }
    const ledger = this.active();
    cancelOrders(ledger, () => true);
    for (const symbol of Object.keys(ledger.positions)) {
      const pos = ledger.positions[symbol];
      if (!pos) continue;
      const mark = this.marks[symbol];
      if (!mark || !(mark.price > 0) || (!this.replaying && now - mark.at > STALE_MS)) {
        this.log(ledger, 'risk', `${symbol}: kein frischer Preis, Glattstellen ausgesetzt.`, now);
        continue;
      }
      await this.execute(
        {
          kind: 'sell',
          symbol,
          agentId: pos.agentId,
          strategy: pos.strategy,
          qty: pos.qty,
          notional: 0,
          price: mark.bid > 0 ? mark.bid : mark.price,
          applySlippage: true,
          stopPct: 0,
          takePct: 0,
          reason: 'Glattstellen',
        },
        now,
        this.usesLive() ? 'live' : 'stream',
      );
    }
    if (!this.replaying) this.shadowFlatten(now);
    this.log(ledger, 'system', 'Glattstellen abgeschlossen.', now);
    this.store.saveNow();
  }

  private async runProtection(now: number): Promise<void> {
    if (this.blockedLive()) return;
    const ledger = this.active();
    if (this.state.halted) {
      if (ledger.orders.length) cancelOrders(ledger, () => true);
      return;
    }
    if (!this.replaying) {
      this.rollDay(ledger, now);
      this.shadowProtect(now);
    }
    const origin: Origin = this.replaying ? 'replay' : this.usesLive() ? 'live' : 'stream';
    for (let i = 0; i < 10; i++) {
      this.enforceDaily(ledger, now);
      const action = this.pickAction(ledger, now);
      if (!action) {
        const changed = this.reconcileGrids(ledger, now, origin);
        if (!changed || !this.pickAction(ledger, now)) break;
        continue;
      }
      await this.execute(action, now, origin);
    }
    if (!this.replaying && now - this.lastSample >= 10_000) {
      this.lastSample = now;
      pushEquity(ledger, now, this.equity(ledger));
      this.maybeQuantum(now);
      this.store.saveSoon();
    }
  }

  private async runSignal(symbol: string, now: number): Promise<void> {
    if (this.state.halted || this.blockedLive()) return;
    const ledger = this.active();
    const candles = this.closedCandles(symbol, now);
    const last = candles[candles.length - 1];
    if (!last) return;
    const mark = this.marks[symbol];
    if (!this.fresh(symbol, now) || !mark) return;
    const origin: Origin = this.replaying ? 'replay' : this.usesLive() ? 'live' : 'stream';

    for (const agent of this.state.config.agents) {
      if (agent.symbol !== symbol || agent.strategy === 'grid') continue;
      if ((ledger.handled[agent.id] ?? 0) >= last.t) continue;
      ledger.handled[agent.id] = last.t;
      const closes = candles.map((c) => c.c);
      if (agent.strategy === 'ma_cross') {
        const signal = maCrossSignal(closes, agent.params.fast, agent.params.slow);
        const fast = sma(closes, agent.params.fast);
        const slow = sma(closes, agent.params.slow);
        ledger.notes[agent.id] =
          fast != null && slow != null
            ? `GD ${agent.params.fast} ${fmtPx(fast)} · GD ${agent.params.slow} ${fmtPx(slow)}`
            : 'Zu wenig Kerzen für den GD.';
        if (signal === 'buy') {
          await this.tryEntry(agent, mark, now, origin, 'GD-Kreuz aufwärts', `Momentum ${symbol}: schneller GD kreuzt über den langsamen. Kaufsignal.`);
        } else if (signal === 'sell') {
          await this.tryExit(agent, mark, now, origin, 'GD-Kreuz abwärts', `Momentum ${symbol}: schneller GD kreuzt unter den langsamen. Verkaufssignal.`);
        }
      } else {
        const found = meanReversionSignal(closes, agent.params.lookback, agent.params.bandK);
        ledger.notes[agent.id] =
          found.z == null ? 'Zu wenig Kerzen für den Mittelwert.' : `z ${fmt(found.z, 2)} · Band ${fmt(agent.params.bandK, 1)}`;
        if (found.signal === 'buy') {
          await this.tryEntry(
            agent,
            mark,
            now,
            origin,
            'Unteres Band',
            `Mittelwert ${symbol}: z=${found.z == null ? '—' : fmt(found.z, 2)} unter dem Band. Kaufsignal.`,
          );
        } else if (found.signal === 'sell') {
          await this.tryExit(agent, mark, now, origin, 'Rückkehr zum Mittel', `Mittelwert ${symbol}: Kurs ist zum Mittel zurück. Verkaufssignal.`);
        }
      }
    }
  }

  private async tryEntry(agent: AgentConfig, mark: Mark, now: number, origin: Origin, reason: string, narrative: string): Promise<void> {
    const ledger = this.active();
    if (!agent.enabled) return;
    if (ledger.dailyHalt) {
      this.logOnce(ledger, `daily-${agent.id}`, 'risk', 'Tagesverlust-Limit aktiv: kein neuer Kauf.', now);
      return;
    }
    if ((this.cooldown.get(agent.id) ?? 0) > now) return;
    if (ledger.positions[agent.symbol]) return;
    const spread = mark.price > 0 && mark.ask > 0 && mark.bid > 0 ? (mark.ask - mark.bid) / mark.price : 0;
    if (spread > 0.01) {
      this.logOnce(ledger, `spread-${agent.id}`, 'info', `${agent.symbol}: Spread ${fmt(spread * 100, 2)} % ist zu weit, kein Einstieg.`, now);
      return;
    }
    const notional = this.entryNotional(ledger, agent);
    if (notional < 10) {
      this.logOnce(ledger, `size-${agent.id}`, 'info', `${agent.symbol}: Positionsgröße unter 10, kein Kauf.`, now);
      return;
    }
    if (this.usesLive() && ledger.liveOrdersToday >= MAX_LIVE_BUYS_PER_DAY) {
      this.logOnce(ledger, 'buy-cap', 'risk', `Tagesobergrenze von ${MAX_LIVE_BUYS_PER_DAY} Live-Käufen erreicht.`, now);
      return;
    }
    this.log(ledger, 'info', narrative, now);
    await this.execute(
      {
        kind: 'buy',
        symbol: agent.symbol,
        agentId: agent.id,
        strategy: agent.strategy,
        qty: 0,
        notional,
        price: mark.ask > 0 ? mark.ask : mark.price,
        applySlippage: true,
        stopPct: agent.stopLossPct,
        takePct: agent.takeProfitPct,
        reason,
      },
      now,
      origin,
    );
  }

  private async tryExit(agent: AgentConfig, mark: Mark, now: number, origin: Origin, reason: string, narrative: string): Promise<void> {
    if (!this.replaying) this.shadowSignalExit(agent, mark, now, reason);
    const ledger = this.active();
    const pos = ledger.positions[agent.symbol];
    if (!pos || pos.agentId !== agent.id) return;
    if (now - pos.openedAt < MIN_HOLD_MS) {
      ledger.notes[agent.id] = `${ledger.notes[agent.id] ?? ''} · Mindesthaltedauer`.trim();
      return;
    }
    this.log(ledger, 'info', narrative, now);
    await this.execute(
      {
        kind: 'sell',
        symbol: agent.symbol,
        agentId: agent.id,
        strategy: agent.strategy,
        qty: pos.qty,
        notional: 0,
        price: mark.bid > 0 ? mark.bid : mark.price,
        applySlippage: true,
        stopPct: 0,
        takePct: 0,
        reason,
      },
      now,
      origin,
    );
  }

  private pickAction(ledger: Ledger, now: number): Action | null {
    for (const pos of Object.values(ledger.positions)) {
      if (!this.fresh(pos.symbol, now)) continue;
      const px = this.marks[pos.symbol]!.price;
      if (px <= pos.stopPrice) {
        return {
          kind: 'sell',
          symbol: pos.symbol,
          agentId: pos.agentId,
          strategy: pos.strategy,
          qty: pos.qty,
          notional: 0,
          price: Math.min(px, pos.stopPrice),
          applySlippage: true,
          stopPct: 0,
          takePct: 0,
          reason: 'Stop-Loss',
        };
      }
    }
    for (const order of ledger.orders) {
      if (order.side !== 'sell' || !this.fresh(order.symbol, now)) continue;
      const px = this.marks[order.symbol]!.price;
      if (px >= order.limitPrice) {
        return {
          kind: 'sell',
          symbol: order.symbol,
          agentId: order.agentId,
          strategy: order.strategy,
          qty: order.qty,
          notional: 0,
          price: order.limitPrice,
          applySlippage: false,
          stopPct: 0,
          takePct: 0,
          reason: order.reason,
          orderId: order.id,
        };
      }
    }
    for (const pos of Object.values(ledger.positions)) {
      if (!this.fresh(pos.symbol, now)) continue;
      const px = this.marks[pos.symbol]!.price;
      if (px >= pos.takePrice) {
        return {
          kind: 'sell',
          symbol: pos.symbol,
          agentId: pos.agentId,
          strategy: pos.strategy,
          qty: pos.qty,
          notional: 0,
          price: pos.takePrice,
          applySlippage: false,
          stopPct: 0,
          takePct: 0,
          reason: 'Take-Profit',
        };
      }
    }
    if (ledger.dailyHalt) return null;
    for (const order of ledger.orders) {
      if (order.side !== 'buy' || !this.fresh(order.symbol, now)) continue;
      if ((this.cooldown.get(order.agentId) ?? 0) > now) continue;
      const px = this.marks[order.symbol]!.price;
      if (px <= order.limitPrice) {
        const agent = this.agent(order.agentId);
        if (!agent || !agent.enabled) continue;
        return {
          kind: 'buy',
          symbol: order.symbol,
          agentId: order.agentId,
          strategy: order.strategy,
          qty: 0,
          notional: order.notional,
          price: order.limitPrice,
          applySlippage: false,
          stopPct: agent.stopLossPct,
          takePct: agent.takeProfitPct,
          reason: order.reason,
          orderId: order.id,
        };
      }
    }
    return null;
  }

  /** Stop, Ziel, Verkauf und Glattstellen laufen hier nicht durch. */
  private pretrade(action: Action, now: number): 'off' | 'pass' | 'reject' {
    const sim = this.state.config.sim;
    if (!sim?.enabled) return 'off';
    const ledger = this.active();
    const returns = logReturns(this.closedCandles(action.symbol, now)).slice(-sim.recentBars);
    const run = judgeSpot({
      returns,
      entry: action.price,
      notional: action.notional,
      equity: this.equity(ledger),
      feeBps: this.state.config.feeBps,
      slippageBps: action.applySlippage ? this.state.config.slippageBps : 0,
      stopPct: action.stopPct,
      takePct: action.takePct,
      horizon: sim.horizonMin,
      paths: sim.paths,
      seed: seedFrom([Math.floor(now / 60_000), action.symbol, action.agentId, Math.round(action.notional)]),
      minWinRate: sim.minWinRate,
      minEv: sim.minEv,
      maxDrawdownPct: sim.maxDrawdownPct,
      symbol: action.symbol,
      agentId: action.agentId,
      strategy: action.strategy,
      at: now,
    });
    const decisions = modeDecisions(run, action.notional, sim);
    const active = effectiveSimMode(sim.mode, this.state.mode);
    run.verdict = decisions[active];
    run.reason = gateLine(action.symbol, run.ev, active, decisions);
    noteSimulation(this.state.simulation, run, now);
    this.log(ledger, run.verdict === 'reject' ? 'risk' : 'info', run.reason, now);
    if (!this.replaying) this.mirrorBuy(action, now, decisions);
    return run.verdict;
  }

  private mirrorBuy(action: Action, now: number, decisions: Record<SimMode, 'pass' | 'reject'>): void {
    if (!this.state.shadow) this.state.shadow = emptyShadow(this.state.config.initialCash);
    this.state.shadow.seen += 1;
    for (const mode of SIM_MODES) {
      if (decisions[mode] !== 'pass') continue;
      shadowBuy(this.state.shadow, mode, {
        symbol: action.symbol,
        agentId: action.agentId,
        strategy: action.strategy,
        notional: action.notional,
        price: action.price,
        applySlippage: action.applySlippage,
        stopPct: action.stopPct,
        takePct: action.takePct,
        feeBps: this.state.config.feeBps,
        slippageBps: this.state.config.slippageBps,
        maxOrder: this.state.config.maxOrderNotional,
        now,
        reason: action.reason,
        origin: 'stream',
      });
    }
  }

  private shadowSignalExit(agent: AgentConfig, mark: Mark, now: number, reason: string): void {
    const book = this.state.shadow;
    if (!book) return;
    for (const mode of SIM_MODES) {
      const pos = book[mode].positions[agent.symbol];
      if (!pos || pos.agentId !== agent.id || now - pos.openedAt < MIN_HOLD_MS) continue;
      shadowSell(book, mode, {
        symbol: agent.symbol,
        qty: pos.qty,
        price: mark.bid > 0 ? mark.bid : mark.price,
        applySlippage: true,
        feeBps: this.state.config.feeBps,
        slippageBps: this.state.config.slippageBps,
        now,
        reason,
      });
    }
  }

  private shadowProtect(now: number): void {
    const book = this.state.shadow;
    if (!book) return;
    for (const mode of SIM_MODES) {
      for (let n = 0; n < 8; n += 1) {
        const held = Object.values(book[mode].positions);
        const stop = held.find((pos) => {
          const mark = this.liveMark(pos.symbol, now);
          return Boolean(mark && mark.price <= pos.stopPrice);
        });
        if (stop) {
          const mark = this.liveMark(stop.symbol, now)!;
          shadowSell(book, mode, {
            symbol: stop.symbol,
            qty: stop.qty,
            price: Math.min(mark.price, stop.stopPrice),
            applySlippage: true,
            feeBps: this.state.config.feeBps,
            slippageBps: this.state.config.slippageBps,
            now,
            reason: `Stop ${stop.symbol}`,
          });
          continue;
        }
        const take = held.find((pos) => {
          const mark = this.liveMark(pos.symbol, now);
          return Boolean(mark && mark.price >= pos.takePrice);
        });
        if (!take) break;
        shadowSell(book, mode, {
          symbol: take.symbol,
          qty: take.qty,
          price: take.takePrice,
          applySlippage: false,
          feeBps: this.state.config.feeBps,
          slippageBps: this.state.config.slippageBps,
          now,
          reason: `Ziel ${take.symbol}`,
        });
      }
    }
  }

  private shadowFlatten(now: number): void {
    const book = this.state.shadow;
    if (!book) return;
    for (const mode of SIM_MODES) {
      for (const pos of [...Object.values(book[mode].positions)]) {
        const mark = this.liveMark(pos.symbol, now);
        if (!mark) continue;
        shadowSell(book, mode, {
          symbol: pos.symbol,
          qty: pos.qty,
          price: mark.bid > 0 ? mark.bid : mark.price,
          applySlippage: true,
          feeBps: this.state.config.feeBps,
          slippageBps: this.state.config.slippageBps,
          now,
          reason: 'Glattstellen',
        });
      }
    }
  }

  private async execute(action: Action, now: number, origin: Origin): Promise<void> {
    const ledger = this.active();
    if (action.kind === 'buy') {
      const gate = this.pretrade(action, now);
      if (gate === 'reject') {
        if (action.orderId) ledger.orders = ledger.orders.filter((order) => order.id !== action.orderId);
        this.cooldown.set(action.agentId, now + COOLDOWN_MS);
        if (!this.replaying) this.store.saveNow();
        return;
      }
    }
    if (action.orderId) ledger.orders = ledger.orders.filter((o) => o.id !== action.orderId);
    if (this.usesLive()) {
      await this.executeLive(action, now);
      return;
    }
    if (action.kind === 'buy') {
      const res = paperBuy(ledger, {
        symbol: action.symbol,
        agentId: action.agentId,
        strategy: action.strategy,
        notional: action.notional,
        price: action.price,
        applySlippage: action.applySlippage,
        feeBps: this.state.config.feeBps,
        slippageBps: this.state.config.slippageBps,
        stopPct: action.stopPct,
        takePct: action.takePct,
        maxOrder: this.state.config.maxOrderNotional,
        now,
        reason: action.reason,
        origin,
      });
      if (!res.ok) {
        this.cooldown.set(action.agentId, now + COOLDOWN_MS);
        this.log(ledger, 'risk', `${action.symbol}: Kauf nicht ausgeführt (${res.error}).`, now);
        return;
      }
      this.afterBuy(action, res.price, res.qty);
      if (!action.orderId && !this.replaying) flow.order(action.symbol, res.fill.notional, now);
      if (this.state.config.sim.enabled) noteExecution(this.state.simulation, now);
      this.log(ledger, 'trade', `${tradeLine('Kauf', action.symbol, res.qty, res.price, `${action.reason}. Gebühr ${fmt(res.fee, 4)}.`)}`, now);
    } else {
      const res = paperSell(ledger, {
        symbol: action.symbol,
        qty: action.qty,
        price: action.price,
        applySlippage: action.applySlippage,
        feeBps: this.state.config.feeBps,
        slippageBps: this.state.config.slippageBps,
        now,
        reason: action.reason,
        origin,
      });
      if (!res.ok) {
        this.log(ledger, 'risk', `${action.symbol}: Verkauf nicht ausgeführt (${res.error}).`, now);
        return;
      }
      this.afterSell(action, res.price);
      if (!action.orderId && !this.replaying) flow.order(action.symbol, res.fill.notional, now);
      this.log(
        ledger,
        'trade',
        `${tradeLine('Verkauf', action.symbol, res.qty, res.price, `${action.reason}. ${resultLine(res.realized ?? 0)} Gebühr ${fmt(res.fee, 4)}.`)}`,
        now,
      );
    }
    if (!this.replaying) this.store.saveNow();
  }

  private async executeLive(action: Action, now: number): Promise<void> {
    const ledger = this.active();
    const ref = action.price;
    const qty = action.kind === 'buy' ? round8(action.notional / ref) : round8(Math.min(action.qty, ledger.positions[action.symbol]?.qty ?? 0));
    if (!(qty > 0) || !(ref > 0)) return;
    if (action.kind === 'buy') {
      if (ledger.liveOrdersToday >= MAX_LIVE_BUYS_PER_DAY) return;
      const feeRate = this.state.config.feeBps / 10_000;
      if (ledger.cash < action.notional * (1 + feeRate)) {
        this.log(ledger, 'risk', `${action.symbol}: Live-Budget reicht nicht für diesen Kauf.`, now);
        return;
      }
    }
    await this.pace();
    this.state.pendingLive = { id: nid('pend'), side: action.kind, symbol: action.symbol, qty, ts: now };
    this.store.saveNow();
    try {
      const fill = await this.live.market({
        base: action.symbol,
        side: action.kind,
        qty,
        refPrice: ref,
        maxNotional: this.state.config.maxOrderNotional,
        reason: action.reason,
      });
      this.state.pendingLive = null;
      if (action.kind === 'buy') {
        ledger.liveOrdersToday += 1;
        const applied = applyExternalBuy(ledger, {
          symbol: action.symbol,
          agentId: action.agentId,
          strategy: action.strategy,
          price: fill.price,
          qty: fill.qty,
          fee: fill.fee,
          stopPct: action.stopPct,
          takePct: action.takePct,
          now,
          reason: action.reason,
          origin: 'live',
          feeBps: this.state.config.feeBps,
          slippageBps: 0,
        });
        if (!applied.ok) throw new Error(applied.error);
        this.afterBuy(action, applied.price, applied.qty);
        if (!action.orderId) flow.order(action.symbol, applied.fill.notional, now);
        if (this.state.config.sim.enabled) noteExecution(this.state.simulation, now);
        this.log(ledger, 'trade', `LIVE ${tradeLine('Kauf', action.symbol, applied.qty, applied.price, `${action.reason}. Gebühr ${fmt(applied.fee, 4)}.`)}`, now);
      } else {
        const applied = applyExternalSell(ledger, {
          symbol: action.symbol,
          qty: fill.qty,
          price: fill.price,
          fee: fill.fee,
          now,
          reason: action.reason,
          origin: 'live',
        });
        if (!applied.ok) throw new Error(applied.error);
        this.afterSell(action, applied.price);
        if (!action.orderId) flow.order(action.symbol, applied.fill.notional, now);
        this.log(
          ledger,
          'trade',
          `LIVE ${tradeLine('Verkauf', action.symbol, applied.qty, applied.price, `${action.reason}. ${resultLine(applied.realized ?? 0)}`)}`,
          now,
        );
      }
      this.store.saveNow();
    } catch (error) {
      this.state.pendingLive = null;
      this.cooldown.set(action.agentId, Date.now() + COOLDOWN_MS);
      this.log(ledger, 'risk', `Live-Order abgelehnt (${action.symbol}): ${redact(error instanceof Error ? error.message : String(error))}`, now);
      this.store.saveNow();
    }
  }

  private afterBuy(action: Action, price: number, qty: number): void {
    if (action.strategy !== 'grid') return;
    const ledger = this.active();
    const grid = ledger.grid[action.agentId] ?? { anchor: price, rungs: [] };
    grid.rungs.push({ price, qty });
    ledger.grid[action.agentId] = grid;
  }

  private afterSell(action: Action, price: number): void {
    const ledger = this.active();
    const grid = ledger.grid[action.agentId];
    if (!ledger.positions[action.symbol]) {
      cancelOrders(ledger, (o) => o.symbol === action.symbol);
      if (grid) {
        grid.rungs = [];
        grid.anchor = price;
      }
      return;
    }
    if (action.strategy === 'grid' && grid?.rungs.length) grid.rungs.pop();
  }

  private reconcileGrids(ledger: Ledger, now: number, origin: Origin): boolean {
    let changed = false;
    for (const agent of this.state.config.agents) {
      if (agent.strategy !== 'grid') continue;
      if (!this.fresh(agent.symbol, now)) continue;
      const mark = this.marks[agent.symbol]!;
      let grid = ledger.grid[agent.id];
      if (!grid) {
        grid = { anchor: mark.price, rungs: [] };
        ledger.grid[agent.id] = grid;
        changed = true;
      }
      const plan = gridLevels({
        anchor: grid.anchor,
        rungs: grid.rungs,
        stepPct: agent.params.stepPct,
        levels: agent.params.levels,
      });
      const cooling = (this.cooldown.get(agent.id) ?? 0) > now;
      const want: { side: 'buy' | 'sell'; limit: number; notional: number; qty: number; reason: string }[] = [];
      if (agent.enabled && !ledger.dailyHalt && !cooling && plan.buy) {
        const notional = this.entryNotional(ledger, agent);
        if (notional >= 10) {
          want.push({
            side: 'buy',
            limit: roundPrice(plan.buy),
            notional,
            qty: round8(notional / plan.buy),
            reason: 'Raster-Kaufstufe',
          });
        }
      }
      if (plan.sell && plan.sellQty > 0) {
        const pos = ledger.positions[agent.symbol];
        if (pos && pos.agentId === agent.id) {
          const qty = round8(Math.min(plan.sellQty, pos.qty));
          if (qty > 0) {
            want.push({
              side: 'sell',
              limit: roundPrice(plan.sell),
              notional: qty * plan.sell,
              qty,
              reason: 'Raster-Verkaufsstufe',
            });
          }
        }
      }
      const existing = ledger.orders.filter((o) => o.agentId === agent.id);
      const keep = new Set<string>();
      for (const item of want) {
        const found = existing.find(
          (o) =>
            !keep.has(o.id) &&
            o.side === item.side &&
            nearly(o.limitPrice, item.limit) &&
            (item.side === 'buy' ? nearly(o.notional, item.notional, 0.05) : nearly(o.qty, item.qty, 0.02)),
        );
        if (found) {
          keep.add(found.id);
          continue;
        }
        const id = nid('ord');
        keep.add(id);
        ledger.orders.push({
          id,
          ts: now,
          symbol: agent.symbol,
          agentId: agent.id,
          strategy: 'grid',
          side: item.side,
          limitPrice: item.limit,
          qty: item.qty,
          notional: item.notional,
          reason: item.reason,
          origin,
        });
        if (!this.replaying) flow.order(agent.symbol, item.notional, now);
        changed = true;
      }
      const stale = existing.filter((o) => !keep.has(o.id));
      if (stale.length) {
        const drop = new Set(stale.map((o) => o.id));
        ledger.orders = ledger.orders.filter((o) => !drop.has(o.id));
        changed = true;
      }
      ledger.notes[agent.id] = `Raster · ${grid.rungs.length}/${agent.params.levels} Stufen · Anker ${fmtPx(grid.anchor)}`;
    }
    return changed;
  }

  private entryNotional(ledger: Ledger, agent: AgentConfig): number {
    const equity = this.equity(ledger);
    const quantum = this.state.config.quantum;
    const weight = sizeWeight(quantum?.enabled ?? false, this.state.quantum?.latest ?? null, agent.symbol, quantum?.tilt ?? 1);
    let notional = ((equity * agent.positionPct) / 100) * weight;
    notional = Math.min(notional, this.state.config.maxOrderNotional, Math.max(0, ledger.cash));
    if (this.state.mode === 'live') {
      const deployed = Object.values(ledger.positions).reduce((sum, pos) => sum + Math.max(0, pos.costBasis), 0);
      notional = Math.min(notional, Math.max(0, this.state.config.liveBudget - deployed));
    }
    return notional;
  }

  private enforceDaily(ledger: Ledger, now: number): void {
    if (this.replaying) return;
    const daily = this.equity(ledger) - ledger.dayStartEquity;
    if (!ledger.dailyHalt && daily <= -this.state.config.maxDailyLoss) {
      ledger.dailyHalt = true;
      cancelOrders(ledger, (o) => o.side === 'buy');
      this.log(
        ledger,
        'risk',
        `Tagesverlust-Limit erreicht (${fmtSigned(daily)} USDT). Neue Käufe sind blockiert. Verkäufe, Stop-Loss und Take-Profit laufen weiter.`,
        now,
      );
    }
  }

  private rollDay(ledger: Ledger, now: number): void {
    const day = utcDay(now);
    if (ledger.day === day) return;
    ledger.day = day;
    ledger.dayStartEquity = this.equity(ledger);
    ledger.dailyHalt = false;
    ledger.liveOrdersDay = day;
    ledger.liveOrdersToday = 0;
    this.log(ledger, 'system', `Neuer UTC-Tag ${day}. Tageszähler zurückgesetzt.`, now);
  }

  private async pace(): Promise<void> {
    const wait = LIVE_GAP_MS - (Date.now() - this.lastLiveOrderAt);
    if (wait > 0) await sleep(wait);
    this.lastLiveOrderAt = Date.now();
  }

  private blockedLive(): boolean {
    if (this.replaying || this.state.mode !== 'live') return false;
    return !this.sessionArmed || !this.live.ready;
  }

  private usesLive(): boolean {
    return this.state.mode === 'live' && this.sessionArmed && this.live.ready && !this.replaying;
  }

  private liveMark(symbol: string, now: number): Mark | null {
    if (!this.fresh(symbol, now)) return null;
    return this.marks[symbol] ?? null;
  }

  private fresh(symbol: string, now: number): boolean {
    const mark = this.marks[symbol];
    if (!mark || !(mark.price > 0)) return false;
    if (this.replaying) return true;
    return now - mark.at <= STALE_MS;
  }

  /** QAOA auf den letzten gemeinsamen Returns. Nicht bei jedem Tick. */
  private lastQuantumCheck = 0;
  private maybeQuantum(now: number): void {
    if (now - this.lastQuantumCheck < 15_000) return;
    this.lastQuantumCheck = now;
    const cfg = this.state.config.quantum;
    if (!cfg?.enabled || this.replaying) return;
    const latest = this.state.quantum?.latest ?? null;
    const interval = cfg.intervalMin * 60_000;
    const due = !latest || now - latest.at >= interval;
    if (!due && latest && now - latest.at < 60_000) return;
    const aligned = alignReturns(
      COINS.map((coin) => ({ symbol: coin.symbol, candles: this.closedCandles(coin.symbol, now) })),
      cfg.lookback,
    );
    if (!aligned) {
      this.logOnce(this.active(), 'quantum-data', 'info', 'Quanten-Kern: zu wenig gemeinsame Kurse.', now);
      return;
    }
    const mu = aligned.columns.map((column) => column.reduce((sum, value) => sum + value, 0) / column.length);
    if (!due && latest && signKey(mu) === latest.signKey) return;
    const run = solvePortfolio({
      symbols: aligned.symbols,
      columns: aligned.columns,
      budget: cfg.budget,
      risk: cfg.risk,
      depth: cfg.depth,
      at: now,
    });
    const previous = latest ? `${latest.chosenSymbols.join('+')}|${latest.hit}` : '';
    this.state.quantum = { latest: run };
    const next = `${run.chosenSymbols.join('+')}|${run.hit}`;
    if (previous === next) return;
    const names = run.chosenSymbols.length ? run.chosenSymbols.join('+') : 'keine';
    const chance = (run.chosenProbability * 100).toLocaleString('de-DE', { maximumFractionDigits: 1 });
    this.log(
      this.active(),
      'info',
      `Quanten-Kern: Auswahl ${names}, Wahrscheinlichkeit ${chance} %. Treffer klassisches Optimum: ${run.hit ? 'ja' : 'nein'}.`,
      now,
    );
  }

  private closedCandles(symbol: string, now: number): Candle[] {
    if (this.replaying) return this.replaySeries[symbol] ?? [];
    const all = this.candleSource(symbol) ?? [];
    if (!all.length) return [];
    const last = all[all.length - 1]!;
    return now < last.t + 60_000 ? all.slice(0, -1) : all.slice();
  }

  private equity(ledger: Ledger): number {
    const base = equityOf(ledger, this.marks, this.state.config.feeBps, this.state.config.slippageBps);
    if (ledger !== this.state.paper) return base;
    return base + openContractValue(this.state.pattern?.open ?? []);
  }

  private active(): Ledger {
    return this.state.mode === 'live' ? this.state.live : this.state.paper;
  }

  private agent(id: string): AgentConfig | undefined {
    return this.state.config.agents.find((a) => a.id === id);
  }

  private log(ledger: Ledger, level: 'info' | 'trade' | 'risk' | 'system', text: string, ts: number): void {
    pushLog(ledger, level, text, ts);
  }

  private logOnce(ledger: Ledger, key: string, level: 'info' | 'trade' | 'risk' | 'system', text: string, ts: number): void {
    if (this.logKeys.get(key) === text) return;
    this.logKeys.set(key, text);
    this.log(ledger, level, text, ts);
  }

  private runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

export function agentStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    aus: 'AUS',
    beobachtet: 'BEOBACHTET',
    long: 'LONG',
    gestoppt: 'GESTOPPT',
    limit: 'LIMIT',
    pause: 'PAUSE',
  };
  return labels[status] ?? status.toUpperCase();
}

export { strategyLabel };
