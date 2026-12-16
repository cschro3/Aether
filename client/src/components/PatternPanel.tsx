import { useDash } from '../App';
import { formatMoney, formatSigned, formatTime, tone } from '../format';
import type { PatternDecision } from '../types';

function pct(value: number | null, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${(value * 100).toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits })} %`;
}

function num(value: number | null, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return value.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function PatternTile() {
  const dash = useDash();
  const pattern = dash.snap?.pattern;
  const cfg = dash.snap?.config.pattern;
  if (!pattern || !cfg) return null;
  async function toggle() {
    if (!dash.snap?.config.pattern) return;
    const next = structuredClone(dash.snap.config);
    next.pattern!.enabled = !next.pattern!.enabled;
    await dash.act('/api/config', next);
  }
  const status = !cfg.enabled ? 'aus' : pattern.loading ? 'beobachtet' : pattern.ready ? 'long' : 'pause';
  const label = !cfg.enabled ? 'AUS' : pattern.loading ? 'LÄDT' : pattern.ready ? 'BEREIT' : 'WARTET';
  return (
    <article className="tile pattern-tile" style={{ boxShadow: 'inset 2px 0 0 #c084fc' }}>
      <header>
        <b>Muster-Agent</b>
        <span className={`badge ${status}`}>{label}</span>
      </header>
      <div className="note">Up/Down 15m und 1h · BTC ETH SOL XRP LINK · nur Papier</div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <b className={tone(pattern.realized)}>{formatSigned(pattern.realized)}</b>
        <label className="switch">
          <input type="checkbox" checked={cfg.enabled} onChange={() => void toggle()} disabled={dash.busy} />
          {cfg.enabled ? 'an' : 'aus'}
        </label>
      </div>
    </article>
  );
}

export function PatternPanel() {
  const { snap } = useDash();
  const pattern = snap?.pattern;
  if (!pattern) return null;
  const decision = pattern.decisions[0];
  const backtest = pattern.backtest;
  return (
    <section className="panel pattern-panel" data-testid="pattern-panel">
      <div className="panel-h">
        <span className="kicker">Muster-Agent</span>
        <span className="meta">
          {pattern.loading ? 'Historie wird geladen' : pattern.ready ? `${pattern.bars.toLocaleString('de-DE')} Minuten` : 'Historie fehlt'}
          {pattern.error ? ` · ${pattern.error}` : ''}
          {' · '}
          {pattern.wins} getroffen / {pattern.losses} verloren · Gebühr {formatMoney(pattern.fees)}
        </span>
      </div>
      <div className="panel-body pattern-body">
        <DecisionView decision={decision} waiting={pattern.loading || !pattern.ready} />
        {pattern.open.length > 0 && (
          <div className="pattern-open">
            {pattern.open.map((bet) => (
              <span key={`${bet.symbol}${bet.window}${bet.windowEnd}`}>
                Offen {bet.symbol} {bet.window} {bet.side === 'up' ? 'Auf' : 'Ab'} @ {formatMoney(bet.ask)} · {bet.source} · bis {formatTime(bet.windowEnd)}
              </span>
            ))}
          </div>
        )}
        <div className="pattern-backtest">
          <div className="kicker">Walk-forward · feste Parameter, nicht am Test justiert</div>
          {!backtest && <p className="empty">Backtest liegt noch nicht vor.</p>}
          {backtest && (
            <>
              <p className="empty">
                {backtest.days} Tage Binance, {backtest.warmupDays} Tage nur Bibliothek, Einsatz {formatMoney(backtest.stake)}, Gebühr {backtest.feeBps} bp, h {num(backtest.bandwidth, 0)}, N_eff ≥ {num(backtest.minNeff, 0)}, Edge ≥ {pct(backtest.minEdge, 0)}. Festpreis, weil historische Bücher fehlen. Der Gewinn gilt nur, wenn der Kontrakt danach noch so billig ist.
              </p>
              {backtest.runs.every((run) => run.byWindow.filter((row) => row.window === '1h').every((row) => row.trades === 0)) && (
                <p className="empty">Stundenfenster: keine Trades. Bei h = 1 bleibt N_eff unter 25. Das wurde nicht nachjustiert.</p>
              )}
              <div className="pattern-runs">
                {backtest.runs.map((run) => (
                  <div key={run.entry}>
                    <b>{pct(run.entry, 0)} Einstieg</b>
                    <span>{run.trades.toLocaleString('de-DE')} Trades</span>
                    <span>Treffer {run.hitRate == null ? '—' : pct(run.hitRate)}</span>
                    <span className={tone(run.pnl)}>P&amp;L {formatSigned(run.pnl)}</span>
                    <span>Gebühr {formatMoney(run.fees)}</span>
                    {run.byWindow.map((row) => (
                      <span key={row.window}>{row.window}: {row.trades} · {row.wins} Treffer · {formatSigned(row.pnl)}</span>
                    ))}
                  </div>
                ))}
              </div>
              {backtest.baseline && backtest.baseline.length > 0 && (
                <div className="pattern-cal">
                  <span>Vergleich, jedes Fenster in Richtung der bisherigen Bewegung:</span>
                  {backtest.baseline.map((row) => (
                    <span key={`${row.window}${row.entry}`}>
                      {row.window} {pct(row.entry, 0)} · {row.trades.toLocaleString('de-DE')} · Treffer {row.hitRate == null ? '—' : pct(row.hitRate)} · {formatSigned(row.pnl)}
                    </span>
                  ))}
                </div>
              )}
              <div className="pattern-cal">
                {backtest.calibration.filter((bin) => bin.n > 0).map((bin) => (
                  <span key={`${bin.from}-${bin.to}`}>
                    p {pct(bin.from, 0)}–{pct(bin.to, 0)} · Ist {pct(bin.realized)} · n {bin.n.toLocaleString('de-DE')}
                  </span>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function DecisionView({ decision, waiting }: { decision?: PatternDecision; waiting: boolean }) {
  if (!decision) {
    return <p className="empty">{waiting ? 'Noch kein Entscheid. Die Minutenhistorie wird geladen.' : 'Noch kein Entscheid in diesem Fenster.'}</p>;
  }
  const ask = decision.side === 'down' ? decision.askDown : decision.askUp;
  return (
    <div className="pattern-decision">
      <div className="pattern-stats">
        <div><span className="kicker">p Auf</span><b>{pct(decision.pUp)}</b></div>
        <div><span className="kicker">N_eff</span><b>{num(decision.nEff)}</b></div>
        <div><span className="kicker">Ask</span><b>{ask == null ? '—' : formatMoney(ask)}</b></div>
        <div><span className="kicker">Edge</span><b>{decision.edge == null ? '—' : pct(decision.edge)}</b></div>
        <div><span className="kicker">{decision.symbol} {decision.window}</span><b className={decision.traded ? 'up' : 'flat'}>{decision.traded ? 'Trade' : 'Skip'}</b></div>
      </div>
      <p className="pattern-reason">{formatTime(decision.ts)} · {decision.reason}</p>
      {decision.matches.length > 0 && (
        <div className="pattern-matches">
          {decision.matches.map((match, index) => (
            <span key={`${match.d}-${index}`} className={match.up ? 'up' : 'down'}>
              {num(match.d, 3)} {match.up ? 'Auf' : 'Ab'}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
