import { useEffect, useState } from 'react';
import { useDash } from '../App';
import { DepthChart, EdgeOscillator, EquityChart, FillHeat, FlowTimeline, PriceChart, SimHist, Sparkline } from './Charts';
import { FlattenDialog, LiveDialog, ResumeDialog, SettingsDrawer } from './Dialogs';
import { PatternPanel, PatternTile } from './PatternPanel';
import { TestModulesPanel } from './TestModulesPanel';
import { NeuralShell, StatusChips } from './HudCore';
import { BrainScene, type BrainDrive } from './Scene';
import { formatClock, formatMoney, formatPct, formatPrice, formatQty, formatSigned, formatTime, tone } from '../format';
import type { AgentView, MarketRow, PatternDecision, QuantumRun, Snapshot } from '../types';

export function Dashboard() {
  const dash = useDash();
  const { snap } = dash;
  const [now, setNow] = useState(() => new Date());
  const [killArm, setKillArm] = useState(false);
  const [settings, setSettings] = useState(false);
  const [liveOpen, setLiveOpen] = useState(false);
  const [resumeOpen, setResumeOpen] = useState(false);
  const [flattenOpen, setFlattenOpen] = useState(false);

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 250);
    return () => window.clearInterval(id);
  }, []);

  if (!snap) {
    return (
      <div className="boot">
        <strong>AETHER</strong>
        <span>HANDELSKERN</span>
        <p>{dash.link === 'down' ? 'Server nicht erreichbar. Läuft der Handelskern?' : 'Marktdaten werden verbunden …'}</p>
      </div>
    );
  }

  const selected = snap.markets.find((m) => m.symbol === dash.selected) ?? snap.markets[0];
  const account = snap.account;
  const result = account.equity - account.baseline;
  const book = selected ? snap.books[selected.symbol] : undefined;
  const candles = selected ? snap.candles[selected.symbol] ?? [] : [];
  const linkClass = dash.link === 'live' && !snap.stale ? '' : snap.ready ? 'warn' : 'bad';
  const linkText = dash.link !== 'live' ? 'GETRENNT' : snap.stale ? 'VERZÖGERT' : snap.ready ? 'DATEN' : 'WARTE';
  const pattern = snap.pattern;
  const decision = decisionFor(pattern?.decisions ?? [], selected?.symbol);
  const bound = boundCapital(snap);
  const closed = account.wins + account.losses;
  const osc = [...(pattern?.decisions ?? [])].reverse()
    .filter((item) => item.pUp != null)
    .map((item) => ({ pUp: item.pUp!, ask: item.askUp }));
  const drive: BrainDrive = {
    nodes: snap.markets.slice(0, 6).map((market) => ({
      symbol: market.symbol,
      color: market.color,
      price: market.price,
      changePct: market.changePct,
    })),
    signals: snap.markets.slice(0, 6).map((market) => {
      const latest = pattern?.decisions.find((item) => item.symbol === market.symbol);
      return { symbol: market.symbol, side: latest?.side ?? null, traded: Boolean(latest?.traded) };
    }),
    fillId: account.fills[0]?.id ?? '',
    fillSymbol: account.fills[0]?.symbol ?? '',
    sim: snap.simulation?.latest
      ? {
          id: snap.simulation.latest.id,
          symbol: snap.simulation.latest.symbol,
          fan: snap.simulation.latest.fan,
          verdict: snap.simulation.latest.verdict,
        }
      : null,
    pulses: snap.flow?.pulses ?? [],
    quantum: quantumDrive(snap.quantum?.latest ?? null),
  };
  const tape = account.fills.length
    ? account.fills.slice(0, 16).map((fill) => `${formatTime(fill.ts)} ${fill.symbol} ${fill.side === 'buy' ? 'Kauf' : 'Verkauf'} ${formatPrice(fill.price)} ${fill.realizedPnl == null ? '' : formatSigned(fill.realizedPnl)} ${fill.origin === 'live' ? 'Live' : fill.origin === 'replay' ? 'Nachspiel' : 'Papier'}`)
    : [`Keine Ausführungen · ${snap.sourceLabel || '—'} · ${snap.mode === 'live' ? 'Live' : 'Papier'}`];

  async function kill() {
    if (!killArm) {
      setKillArm(true);
      window.setTimeout(() => setKillArm(false), 2500);
      return;
    }
    setKillArm(false);
    await dash.act('/api/kill');
  }

  async function mode(next: 'paper' | 'live') {
    if (next === 'live') {
      setLiveOpen(true);
      return;
    }
    await dash.act('/api/mode', { mode: 'paper' });
  }

  return (
    <div className={`app${snap.mode === 'live' ? ' mode-live' : ''}${snap.halted ? ' halted' : ''}`}>
      {(snap.mode === 'live' || snap.halted || account.dailyHalt) && (
        <div className={`livebar${snap.mode === 'live' && snap.sessionArmed ? '' : ' idle'}`}>
          <span>
            {snap.mode === 'live' && snap.sessionArmed
              ? `LIVE · ECHTER HANDEL${snap.exchangeId ? ` · ${snap.exchangeId.toUpperCase()}` : ''}${snap.sandbox ? ' · SANDBOX' : ''}`
              : snap.mode === 'live'
                ? 'LIVE UNTERBROCHEN · NACH NEUSTART NICHT SCHARF · KEINE ORDERS'
                : snap.halted
                  ? 'NOT-AUS AKTIV · BOT GESTOPPT · POSITIONEN BLEIBEN OFFEN'
                  : 'TAGESVERLUST-LIMIT · KEINE NEUEN KÄUFE'}
          </span>
          {snap.mode === 'live' && !snap.sessionArmed && (
            <button className="btn" type="button" onClick={() => setLiveOpen(true)}>Erneut freigeben</button>
          )}
        </div>
      )}

      <header className="top">
        <div className="brand">
          <span className="mark" aria-hidden="true" />
          <div>
            <div className="brand-name">AETHER <span className="brand-slash">//</span> <span className="brand-sys">HANDELSKERN</span></div>
            <div className="brand-sub"><span className="feed-dot">●</span> {snap.mode === 'live' && snap.sessionArmed ? 'LIVE-FEED' : 'PAPIER-FEED'} · {snap.sourceLabel || '—'}</div>
          </div>
        </div>
        <div className="wallet">
          <small>Eigenkapital · {snap.mode === 'paper' ? 'Papier' : 'Live'} · {snap.quote}</small>
          <b data-testid="equity" className={tone(result)}>{formatMoney(account.equity)}</b>
          <span>
            Ergebnis {formatSigned(result)} · Realisiert <em className={tone(account.realized)}>{formatSigned(account.realized)}</em>
            {' '}· Offen <em className={tone(account.unrealized)}>{formatSigned(account.unrealized)}</em>
            {' '}· Treffer {account.winRate == null ? '—' : `${(account.winRate * 100).toLocaleString('de-DE', { maximumFractionDigits: 1 })} %`}
            {' '}· Trades {closed}
          </span>
        </div>
        <div className="top-actions">
          <div className="seg" data-testid="mode">
            <button type="button" className={snap.mode === 'paper' ? 'on' : ''} onClick={() => void mode('paper')}>Papier</button>
            <button type="button" className={snap.mode === 'live' && snap.sessionArmed ? 'live-on' : ''} onClick={() => void mode('live')}>Live</button>
          </div>
          <button className={`btn btn-danger${killArm ? ' armed' : ''}`} type="button" onClick={() => void kill()}>
            {killArm ? 'Wirklich stoppen' : 'Not-Aus'}
          </button>
          {snap.halted && (
            <button className="btn" type="button" onClick={() => (snap.mode === 'live' ? setResumeOpen(true) : void dash.act('/api/resume', {}))}>
              Fortsetzen
            </button>
          )}
          <button className="btn btn-ghost" type="button" onClick={() => setSettings(true)}>Einstellungen</button>
          <div className={`pill ${linkClass}`}><span className="dot" />{linkText} · {snap.sourceLabel || '—'}</div>
          <div className="clock"><span>{formatClock(now)}</span><small>UTC</small></div>
        </div>
      </header>

      <StatusChips snap={snap} />

      <section className="ticker">
        {snap.markets.map((market) => (
          <TickerButton key={market.symbol} market={market} active={market.symbol === selected?.symbol} />
        ))}
      </section>

      <section className="stage">
        <section className="panel side-col">
          <div className="panel-h"><span className="kicker">Zuteilung</span><span className="meta">Marktwert / Eigenkapital</span></div>
          <div className="panel-body">
            <div className="ring-list">
              {snap.markets.map((market) => {
                const value = bound.bySymbol.get(market.symbol) ?? 0;
                const share = account.equity > 0 ? value / account.equity : null;
                return (
                  <div className="ring-item" key={market.symbol}>
                    <Ring share={share} color={market.color} />
                    <span>
                      <b style={{ color: market.color }}>{market.symbol}</b>
                      <small>{value > 0 ? formatMoney(value) : 'flach'}</small>
                    </span>
                    <b>{share == null ? '—' : `${(share * 100).toLocaleString('de-DE', { maximumFractionDigits: 1 })} %`}</b>
                  </div>
                );
              })}
            </div>
            <div className="hud-grid">
              <Cell k="Gebunden" v={formatMoney(bound.total)} />
              <Cell k="Bargeld" v={formatMoney(account.cash)} />
              <Cell k="Positionen" v={String(account.positions.length + (pattern?.open.length ?? 0))} />
              <Cell k="Gebühren" v={formatMoney(account.fees, 4)} />
              <Cell k="Heute" v={formatSigned(account.dailyPnl)} klass={tone(account.dailyPnl)} />
              <Cell k="Börsen-Guthaben" v={snap.mode === 'live' && snap.exchangeFree != null ? formatMoney(snap.exchangeFree) : '—'} />
              <Cell k="Polymarket-Konto" v="n/a" />
              <Cell k="Offene Orders" v={String(account.orders.length)} />
            </div>
            {account.positions.length > 0 && (
              <button className="btn" type="button" onClick={() => setFlattenOpen(true)}>Glattstellen</button>
            )}
          </div>
        </section>

        <section className="panel viz">
          <div className="panel-h">
            <span className="kicker">Neural Shell · Nervenkern</span>
            <span className="meta">Rein = Kurse · Raus = Orders und Fills · Fächer = Simulation</span>
          </div>
          <NeuralShell snap={snap} selectedSymbol={selected?.symbol}>
            <BrainScene drive={drive} />
          </NeuralShell>
        </section>

        <div className="side-stack">
        <QuantumPanel snap={snap} />
        <SimPanel snap={snap} />
        <section className="panel side-col">
          <div className="panel-h">
            <span className="kicker">Signal {decision?.symbol ?? selected?.symbol ?? ''}</span>
            <span className="meta">{decision ? `${decision.window} · ${sourceName(decision.source)}` : 'kein Entscheid'}</span>
          </div>
          <div className="panel-body">
            <div className="hud-grid">
              <Cell k="p Auf" v={decision?.pUp == null ? '—' : pct(decision.pUp)} />
              <Cell k="N_eff" v={decision?.nEff == null ? '—' : num(decision.nEff)} />
              <Cell k="Auf-Ask" v={decision?.askUp == null ? '—' : formatMoney(decision.askUp)} />
              <Cell k="Ab-Ask" v={decision?.askDown == null ? '—' : formatMoney(decision.askDown)} />
              <Cell k="Edge" v={decision?.edge == null ? '—' : pct(decision.edge)} klass={decision?.edge != null ? tone(decision.edge) : undefined} />
              <Cell k="Seite" v={decision?.side == null ? '—' : decision.side === 'up' ? 'Auf' : 'Ab'} />
            </div>
            <div className="kicker">p(Auf) gegen Ask</div>
            <div className="osc-box"><EdgeOscillator points={osc} /></div>
            <div className="kicker">Eigenkapital <em data-testid="realized" className={tone(account.realized)}>{formatSigned(account.realized)}</em></div>
            <div className="equity-box"><EquityChart points={account.equityCurve} baseline={account.baseline} /></div>
            <div className="kicker">Fills · 8 Stunden</div>
            <div className="heat-box">
              <FillHeat
                fills={account.fills}
                symbols={snap.markets.map((market) => market.symbol)}
                now={Math.floor((snap.now || Date.now()) / 3_600_000) * 3_600_000}
              />
            </div>
            {account.fills.length === 0 && <p className="empty">Keine Ausführungen für die Heatmap.</p>}
          </div>
        </section>
        </div>
      </section>

      <FlussPanel snap={snap} />

      <section className="deck">
        <section className="panel">
          <div className="panel-h"><span className="kicker">Agenten · Live</span><span className="meta">Zustand aus der Engine</span></div>
          <div className="panel-body">
            <div className="agent-grid">
              <PatternTile />
              {snap.agents.map((agent) => (
                <AgentTile key={agent.id} agent={agent} color={snap.markets.find((m) => m.symbol === agent.symbol)?.color} />
              ))}
            </div>
          </div>
        </section>
        <section className="panel">
          <div className="panel-h"><span className="kicker">Entscheidungsspur</span><span className="meta">neueste oben · UTC</span></div>
          <div className="panel-body">
            {snap.log.length === 0 && <p className="empty">Noch keine Entscheidung.</p>}
            {snap.log.map((line) => (
              <div className={`log-line ${line.level}`} key={line.id}>
                <span>{formatTime(line.ts)}</span>
                <span>{line.text}</span>
              </div>
            ))}
          </div>
        </section>
        <section className="panel">
          <div className="panel-h">
            <span className="kicker">Markt {selected?.symbol ?? ''}</span>
            <span className="meta">1m · GD 8 / 21 nur zur Ansicht</span>
          </div>
          <div className="panel-body market-body">
            <div className="chart-wrap"><PriceChart candles={candles} /></div>
            <div className="book-wrap">
              <div className="kicker">Orderbuch {selected ? `${selected.symbol}/${snap.quote}` : ''}</div>
              <DepthChart bids={book?.bids ?? []} asks={book?.asks ?? []} />
              <div className="ladder">
                {ladderRows(book?.asks ?? [], 'ask')}
                <div className="spread">
                  {selected && selected.ask > 0 && selected.bid > 0
                    ? `Spread ${formatPrice(selected.ask - selected.bid)} · Bid ${formatPrice(selected.bid)} · Ask ${formatPrice(selected.ask)}`
                    : 'Orderbuch wird geladen'}
                </div>
                {ladderRows(book?.bids ?? [], 'bid')}
              </div>
            </div>
          </div>
        </section>
      </section>

      <TestModulesPanel />

      <PatternPanel />

      <div className="tape" aria-label="Ausführungen">
        <div className="tape-track">
          <span>{tape.join('   ·   ')}</span>
          <span aria-hidden="true">{tape.join('   ·   ')}</span>
        </div>
      </div>
      <footer className="legal" data-testid="disclaimer">{snap.disclaimer}</footer>
      {dash.toast && <div className="toast" role="status">{dash.toast}<div><button className="btn" type="button" onClick={dash.dismiss}>Schließen</button></div></div>}
      {settings && <SettingsDrawer onClose={() => setSettings(false)} />}
      {liveOpen && <LiveDialog onClose={() => setLiveOpen(false)} />}
      {resumeOpen && <ResumeDialog onClose={() => setResumeOpen(false)} />}
      {flattenOpen && <FlattenDialog onClose={() => setFlattenOpen(false)} />}
    </div>
  );
}

function quantumDrive(run: QuantumRun | null): BrainDrive['quantum'] {
  if (!run) return null;
  const links: { a: number; b: number; value: number }[] = [];
  for (let i = 0; i < run.correlation.length; i++) {
    for (let j = i + 1; j < run.correlation.length; j++) {
      const value = run.correlation[i]?.[j];
      if (value == null || Math.abs(value) < 0.08) continue;
      links.push({ a: i, b: j, value });
    }
  }
  links.sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  return {
    id: run.at,
    marginal: run.marginal,
    chosen: run.symbols.map((symbol) => run.chosenSymbols.includes(symbol)),
    links: links.slice(0, 6),
  };
}

function QuantumPanel({ snap }: { snap: Snapshot }) {
  const run = snap.quantum?.latest ?? null;
  const ratio = run?.approximationRatio;
  return (
    <section className="panel qpanel" data-testid="quantum">
      <div className="panel-h">
        <span className="kicker">Quanten-Kern</span>
        <span className="meta">simuliert · kein Quantenrechner · kein behaupteter Vorteil</span>
      </div>
      <div className="panel-body">
        <div className="hud-grid">
          <Cell k="Qubits" v={run ? String(run.symbols.length) : '—'} />
          <Cell k="Tiefe p" v={run ? String(run.p) : '—'} />
          <Cell k="Iterationen" v={run ? String(run.iterations) : '—'} />
          <Cell k="Laufzeit" v={run ? `${run.elapsedMs} ms` : '—'} />
          <Cell k="Auswahl" v={run ? run.chosenSymbols.join('+') || '—' : '—'} />
          <Cell k="Wahrscheinlichkeit" v={run ? `${(run.chosenProbability * 100).toLocaleString('de-DE', { maximumFractionDigits: 1 })} %` : '—'} />
          <Cell k="Optimum" v={run ? (run.hit ? 'ja' : 'nein') : '—'} />
          <Cell k="Näherung" v={ratio == null ? '—' : ratio.toLocaleString('de-DE', { maximumFractionDigits: 2 })} />
        </div>
        <div className="qbits">
          {!run && <p className="empty">Noch kein Lauf.</p>}
          {run?.top.map((row) => (
            <div className="qbit" key={row.bits}>
              <span>{row.symbols.length ? row.symbols.join('+') : 'keine'}</span>
              <span className="qbar" aria-hidden="true"><i style={{ width: `${Math.max(0, Math.min(1, row.probability)) * 100}%` }} /></span>
              <span>{(row.probability * 100).toLocaleString('de-DE', { maximumFractionDigits: 1 })} %</span>
            </div>
          ))}
        </div>
        <p className="sim-counts">{run ? `${formatTime(run.at)} UTC` : '—'} · Vorprüfung bleibt das letzte Tor</p>
      </div>
    </section>
  );
}

const SIM_CHOICES = [
  { id: 'streng', label: 'Streng' },
  { id: 'locker', label: 'Locker' },
  { id: 'anzeigen', label: 'Nur anzeigen' },
] as const;

function SimPanel({ snap }: { snap: Snapshot }) {
  const dash = useDash();
  const sim = snap.simulation;
  const latest = sim?.latest ?? null;
  const quote = (value: number | null | undefined) => (value == null ? '—' : formatSigned(value));
  const rate = (value: number | null | undefined) => (value == null ? '—' : `${(value * 100).toLocaleString('de-DE', { maximumFractionDigits: 1 })} %`);
  const stored = sim?.mode ?? snap.config.sim?.mode ?? 'anzeigen';
  const effective = sim?.effective ?? stored;
  const seen = snap.shadow?.seen ?? 0;
  return (
    <section className="panel sim-panel" data-testid="simulation">
      <div className="panel-h">
        <span className="kicker">Simulation</span>
        <span className="meta">{latest ? `${latest.symbol} · ${latest.kind === 'binary' ? 'Up/Down' : 'Spot'} · ${latest.verdict === 'pass' ? 'freigegeben' : 'verworfen'}` : 'kein Lauf'}</span>
      </div>
      <div className="panel-body">
        <div className="seg sim-toggle" data-testid="sim-mode" role="group" aria-label="Simulationstor">
          {SIM_CHOICES.map((choice) => (
            <button
              key={choice.id}
              type="button"
              className={effective === choice.id ? 'on' : ''}
              disabled={dash.busy || (snap.mode === 'live' && choice.id === 'anzeigen')}
              onClick={() => void dash.act('/api/sim-mode', { mode: choice.id })}
            >
              {choice.label}
            </button>
          ))}
        </div>
        <p className="sim-counts">Locker: EV bis −0,05 % des Einsatzes, Treffer ab 45 %. Live nutzt Streng statt Nur anzeigen.</p>
        <ShadowCard seen={seen} book={snap.shadow} />
        {!latest && <p className="empty">Noch keine Simulation.</p>}
        <div className="hud-grid">
          <Cell k="Pfade" v={latest ? String(latest.paths) : '—'} />
          <Cell k="Treffer" v={rate(latest?.winRate)} />
          <Cell k="EV" v={quote(latest?.ev)} klass={latest?.ev != null ? tone(latest.ev) : undefined} />
          <Cell k="Drawdown" v={latest?.worstDrawdownPct == null ? '—' : `${latest.worstDrawdownPct.toLocaleString('de-DE', { maximumFractionDigits: 2 })} %`} />
          <Cell k="P5" v={quote(latest?.p5)} />
          <Cell k="P50" v={quote(latest?.p50)} />
          <Cell k="P95" v={quote(latest?.p95)} />
          <Cell k="EV unten" v={quote(latest?.tailEv)} />
        </div>
        <div className="sim-hist-box"><SimHist bins={latest?.bins ?? []} min={latest?.binMin ?? null} max={latest?.binMax ?? null} /></div>
        {latest && <p className="sim-reason">{latest.reason}</p>}
        <p className="sim-counts">Heute {sim?.simulated ?? 0} simuliert · {sim?.executed ?? 0} ausgeführt · {sim?.rejected ?? 0} verworfen</p>
      </div>
    </section>
  );
}

function ShadowCard({ seen, book }: { seen: number; book: Snapshot['shadow'] }) {
  const cell = (value: string) => (seen > 0 ? value : '—');
  const rate = (value: number | null | undefined) => (seen > 0 && value != null ? `${(value * 100).toLocaleString('de-DE', { maximumFractionDigits: 1 })} %` : '—');
  const rows = [
    { id: 'streng', label: 'Streng', row: book?.streng },
    { id: 'locker', label: 'Locker', row: book?.locker },
    { id: 'anzeigen', label: 'Nur anzeigen', row: book?.anzeigen },
  ];
  return (
    <div className="shadow-card" data-testid="shadow">
      <div className="kicker">Schattenvergleich</div>
      <table className="shadow-table">
        <thead>
          <tr>
            <th>Modus</th>
            <th className="num">Trades</th>
            <th className="num">Treffer</th>
            <th className="num">Netto</th>
            <th className="num">Gebühren</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((item) => (
            <tr key={item.id}>
              <td>{item.label}</td>
              <td className="num">{cell(String(item.row?.entries ?? 0))}</td>
              <td className="num">{rate(item.row?.winRate)}</td>
              <td className={`num ${seen > 0 && item.row ? tone(item.row.net) : ''}`}>{cell(formatSigned(item.row?.net ?? 0))}</td>
              <td className="num">{cell(formatMoney(item.row?.fees ?? 0))}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FlussPanel({ snap }: { snap: Snapshot }) {
  const flow = snap.flow;
  const rate = flow?.perMinute;
  const count = (value: number | undefined) => (value == null ? '—' : String(value));
  return (
    <section className="panel fluss" data-testid="fluss">
      <div className="panel-h">
        <span className="kicker">Fluss</span>
        <span className="meta">letzte 60 Sekunden · Geld heute UTC</span>
      </div>
      <div className="panel-body">
        <div className="flow-grid">
          <Cell k="Kurse" v={count(rate?.ticks)} />
          <Cell k="Bücher" v={count(rate?.books)} />
          <Cell k="Polymarket" v={count(rate?.polymarket)} />
          <Cell k="Simulationen" v={count(rate?.simulations)} />
          <Cell k="Orders" v={count(rate?.orders)} />
          <Cell k="Fills" v={count(rate?.fills)} />
        </div>
        <div className="flow-money">
          <Cell k="Gewinne" v={flow ? formatSigned(flow.gains) : '—'} klass={flow && flow.gains > 0 ? 'up' : undefined} />
          <Cell k="Verluste" v={flow ? formatSigned(flow.losses) : '—'} klass={flow && flow.losses < 0 ? 'down' : undefined} />
          <Cell k="Gebühren" v={flow ? formatMoney(flow.fees) : '—'} />
          <Cell k="Netto" v={flow ? formatSigned(flow.net) : '—'} klass={flow ? tone(flow.net) : undefined} />
        </div>
        <div className="kicker">Realisiert · 60 Minuten</div>
        <div className="flow-line-box"><FlowTimeline points={flow?.timeline ?? []} /></div>
      </div>
    </section>
  );
}

function Cell({ k, v, klass }: { k: string; v: string; klass?: string }) {
  return (
    <div className="hud-cell">
      <small>{k}</small>
      <b className={klass}>{v}</b>
    </div>
  );
}

function Ring({ share, color }: { share: number | null; color: string }) {
  const r = 14;
  const c = 2 * Math.PI * r;
  const pct = share == null ? 0 : Math.max(0, Math.min(1, share));
  return (
    <svg viewBox="0 0 36 36" aria-hidden="true">
      <circle cx="18" cy="18" r={r} fill="none" stroke="rgba(120,180,255,0.16)" strokeWidth="3" />
      <circle
        cx="18"
        cy="18"
        r={r}
        fill="none"
        stroke={color}
        strokeWidth="3"
        strokeDasharray={`${pct * c} ${c}`}
        strokeLinecap="round"
        transform="rotate(-90 18 18)"
      />
    </svg>
  );
}

function boundCapital(snap: Snapshot): { total: number; bySymbol: Map<string, number> } {
  const bySymbol = new Map<string, number>();
  for (const pos of snap.account.positions) {
    const mark = pos.mark > 0 ? pos.mark : pos.entry;
    bySymbol.set(pos.symbol, (bySymbol.get(pos.symbol) ?? 0) + pos.qty * mark);
  }
  for (const bet of snap.pattern?.open ?? []) {
    bySymbol.set(bet.symbol, (bySymbol.get(bet.symbol) ?? 0) + bet.cost);
  }
  let total = 0;
  for (const value of bySymbol.values()) total += value;
  return { total, bySymbol };
}

function decisionFor(decisions: PatternDecision[], symbol?: string): PatternDecision | undefined {
  if (!symbol) return decisions[0];
  return decisions.find((item) => item.symbol === symbol) ?? decisions[0];
}

function sourceName(source: string): string {
  if (source === 'polymarket') return 'Polymarket';
  if (source === 'teilweise') return 'teilweise';
  if (source === 'simuliert') return 'simuliert';
  return source || '—';
}

function pct(value: number): string {
  return `${(value * 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} %`;
}

function num(value: number): string {
  return value.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function ladderRows(levels: [number, number][], side: 'ask' | 'bid') {
  const rows = (side === 'ask' ? levels.slice(0, 6).reverse() : levels.slice(0, 6));
  const max = rows.reduce((peak, [, qty]) => Math.max(peak, qty), 0) || 1;
  return rows.map(([price, qty]) => (
    <div className={`ob-row ${side}`} key={`${side}${price}`}>
      <span className="bar" style={{ width: `${Math.min(100, (qty / max) * 100)}%` }} />
      <span>{formatPrice(price)}</span><span>{formatQty(qty)}</span>
    </div>
  ));
}

function TickerButton({ market, active }: { market: MarketRow; active: boolean }) {
  const dash = useDash();
  const flash = dash.flash[market.symbol];
  return (
    <button type="button" className={`tick${active ? ' active' : ''}`} onClick={() => dash.setSelected(market.symbol)}>
      <span className="sym" style={{ color: market.color }}>{market.symbol}</span>
      <span className={`px ${flash === 'up' ? 'flash-up' : flash === 'down' ? 'flash-down' : ''}`}>{formatPrice(market.price)}</span>
      <span className={`chg ${tone(market.changePct)}`}>{formatPct(market.changePct)}</span>
      <Sparkline values={dash.sparks[market.symbol] ?? []} up={market.changePct >= 0} />
    </button>
  );
}

function AgentTile({ agent, color }: { agent: AgentView; color?: string }) {
  const dash = useDash();
  async function toggle() {
    if (!dash.snap) return;
    const next = structuredClone(dash.snap.config);
    const found = next.agents.find((item) => item.id === agent.id);
    if (!found) return;
    found.enabled = !found.enabled;
    await dash.act('/api/config', next);
  }
  return (
    <article className="tile" style={{ boxShadow: `inset 2px 0 0 ${color ?? '#39f3ff'}` }}>
      <header>
        <b>{agent.symbol} · {agent.strategyLabel}</b>
        <span className={`badge ${agent.status}`}>{agent.statusLabel}</span>
      </header>
      <div className="note">{agent.note}</div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <b className={tone(agent.pnl)}>{formatSigned(agent.pnl)}</b>
        <label className="switch">
          <input type="checkbox" checked={agent.enabled} onChange={() => void toggle()} disabled={dash.busy} />
          {agent.enabled ? 'an' : 'aus'}
        </label>
      </div>
    </article>
  );
}
