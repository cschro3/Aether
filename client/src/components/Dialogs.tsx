import { useState } from 'react';
import { useDash } from '../App';
import type { AgentConfig, BotConfig, StrategyId } from '../types';
import { STRATEGY_OPTIONS } from '../types';

export function LiveDialog({ onClose }: { onClose: () => void }) {
  const dash = useDash();
  const snap = dash.snap!;
  const [phrase, setPhrase] = useState('');
  const [checked, setChecked] = useState(false);
  const ready = snap.liveConfigured && checked && phrase.trim() === 'LIVE HANDELN';
  return (
    <div className="backdrop" onMouseDown={onClose}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="live-title" data-testid="live-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <h2 id="live-title">Live-Handel</h2>
        <p>Live sendet echte Market-Orders an die Börse, die auf dem Server konfiguriert ist. Schlüssel werden nicht im Browser eingegeben und nie angezeigt.</p>
        {snap.liveConfigured ? (
          <p>Server meldet eine scharfe Konfiguration{snap.exchangeId ? ` für ${snap.exchangeId}` : ''}{snap.sandbox ? ' (Sandbox)' : ''}. Hartes Orderlimit {snap.config.maxOrderNotional} {snap.quote}, Tagesverlust {snap.config.maxDailyLoss} {snap.quote}, Budget {snap.config.liveBudget} {snap.quote}.</p>
        ) : (
          <div className="warn-box">
            Live ist gesperrt. Auf dem Server müssen <b>LIVE_TRADING_ENABLED=true</b>, <b>EXCHANGE_API_KEY</b> und <b>EXCHANGE_API_SECRET</b> gesetzt sein. Ohne diese Werte kann dieser Prozess keine echte Order schicken.
          </div>
        )}
        <label className="field">
          Zur Bestätigung exakt LIVE HANDELN eingeben
          <input value={phrase} onChange={(e) => setPhrase(e.target.value)} autoComplete="off" disabled={!snap.liveConfigured} />
        </label>
        <label className="switch">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} disabled={!snap.liveConfigured} />
          Ich weiß, dass echtes Geld verloren gehen kann.
        </label>
        <div className="row-actions">
          <button className="btn" type="button" onClick={onClose}>Abbrechen</button>
          <button
            className="btn btn-danger"
            type="button"
            disabled={!ready || dash.busy}
            onClick={() => void dash.act('/api/mode', { mode: 'live', confirmation: phrase.trim() }).then((saved) => saved && onClose())}
          >
            Live einschalten
          </button>
        </div>
      </div>
    </div>
  );
}

export function ResumeDialog({ onClose }: { onClose: () => void }) {
  const dash = useDash();
  const [phrase, setPhrase] = useState('');
  return (
    <div className="backdrop" onMouseDown={onClose}>
      <div className="dialog" role="dialog" aria-modal="true" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Bot fortsetzen</h2>
        <p>Im Live-Modus werden danach wieder echte Orders möglich. Stop-Loss und Signale laufen wieder. Das Tageslimit bleibt, falls es erreicht ist.</p>
        <label className="field">
          Exakt BOT STARTEN eingeben
          <input value={phrase} onChange={(e) => setPhrase(e.target.value)} autoComplete="off" />
        </label>
        <div className="row-actions">
          <button className="btn" type="button" onClick={onClose}>Abbrechen</button>
          <button
            className="btn btn-danger"
            type="button"
            disabled={phrase.trim() !== 'BOT STARTEN' || dash.busy}
            onClick={() => void dash.act('/api/resume', { confirmation: phrase.trim() }).then((saved) => saved && onClose())}
          >
            Fortsetzen
          </button>
        </div>
      </div>
    </div>
  );
}

export function FlattenDialog({ onClose }: { onClose: () => void }) {
  const dash = useDash();
  const live = dash.snap?.mode === 'live';
  const [phrase, setPhrase] = useState('');
  const [sure, setSure] = useState(false);
  const ok = live ? phrase.trim() === 'POSITIONEN SCHLIESSEN' : sure;
  return (
    <div className="backdrop" onMouseDown={onClose}>
      <div className="dialog" role="dialog" aria-modal="true" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Positionen schließen</h2>
        <p>{live ? 'Es werden Market-Sell-Orders an die Börse geschickt, jeweils höchstens in Höhe des Orderlimits.' : 'Papierpositionen werden zum aktuellen Bid mit Gebühr und Schlupf geschlossen.'}</p>
        {live ? (
          <label className="field">
            Exakt POSITIONEN SCHLIESSEN eingeben
            <input value={phrase} onChange={(e) => setPhrase(e.target.value)} autoComplete="off" />
          </label>
        ) : (
          <label className="switch"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> Papierpositionen jetzt schließen.</label>
        )}
        <div className="row-actions">
          <button className="btn" type="button" onClick={onClose}>Abbrechen</button>
          <button className="btn btn-danger" type="button" disabled={!ok || dash.busy} onClick={() => void dash.act('/api/flatten', { confirmation: phrase.trim() }).then((saved) => saved && onClose())}>
            Schließen
          </button>
        </div>
      </div>
    </div>
  );
}

export function SettingsDrawer({ onClose }: { onClose: () => void }) {
  const dash = useDash();
  const snap = dash.snap!;
  const [draft, setDraft] = useState<BotConfig>(() => structuredClone(snap.config));
  const [resetSure, setResetSure] = useState(false);
  const used = new Set(draft.agents.map((agent) => agent.symbol));
  const free = (dash.snap?.markets ?? []).filter((market) => !used.has(market.symbol));

  function patchAgent(id: string, patch: Partial<AgentConfig>) {
    setDraft((current) => ({
      ...current,
      agents: current.agents.map((agent) => (agent.id === id ? { ...agent, ...patch } : agent)),
    }));
  }

  function addAgent(symbol: string) {
    const id = `agent-${symbol.toLowerCase()}`.replace(/[^a-z0-9-]/g, '').slice(0, 40);
    if (draft.agents.some((agent) => agent.id === id)) return;
    setDraft((current) => ({
      ...current,
      agents: [
        ...current.agents,
        {
          id,
          symbol,
          strategy: 'ma_cross',
          enabled: false,
          positionPct: 5,
          stopLossPct: 1.2,
          takeProfitPct: 1.6,
          params: { fast: 8, slow: 21, lookback: 20, bandK: 1.6, stepPct: 0.35, levels: 3 },
        },
      ],
    }));
  }

  return (
    <aside className="drawer" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <h2 id="settings-title">Einstellungen</h2>
      <p>Gebühr und Schlupf gelten für künftige Papierfills. Das Startkapital gilt erst nach dem Zurücksetzen. Bestehende Stop-Preise bleiben am Einstieg.</p>
      <div className="form-grid">
        <Num label="Startkapital" value={draft.initialCash} onChange={(v) => setDraft({ ...draft, initialCash: v })} />
        <Num label="Live-Budget" value={draft.liveBudget} onChange={(v) => setDraft({ ...draft, liveBudget: v })} />
        <Num label="Gebühr (bps)" value={draft.feeBps} onChange={(v) => setDraft({ ...draft, feeBps: v })} />
        <Num label="Schlupf (bps)" value={draft.slippageBps} onChange={(v) => setDraft({ ...draft, slippageBps: v })} />
        <Num label="Max. Order" value={draft.maxOrderNotional} onChange={(v) => setDraft({ ...draft, maxOrderNotional: v })} />
        <Num label="Tagesverlust-Limit" value={draft.maxDailyLoss} onChange={(v) => setDraft({ ...draft, maxDailyLoss: v })} />
      </div>
      {draft.sim && (
        <>
          <h2>Simulation</h2>
          <p>Vor jedem neuen Kauf. Verkäufe, Stop-Loss, Take-Profit und Glattstellen laufen ohne diese Schwelle.</p>
          <label className="switch">
            <input type="checkbox" checked={draft.sim.enabled} onChange={(e) => setDraft({ ...draft, sim: { ...draft.sim!, enabled: e.target.checked } })} />
            Simulation vor dem Kauf
          </label>
          <div className="seg sim-toggle" role="group" aria-label="Simulationstor">
            {([
              ['streng', 'Streng'],
              ['locker', 'Locker'],
              ['anzeigen', 'Nur anzeigen'],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={(draft.sim?.mode ?? 'anzeigen') === id ? 'on' : ''}
                disabled={snap.mode === 'live' && id === 'anzeigen'}
                onClick={() => setDraft({ ...draft, sim: { ...draft.sim!, mode: id } })}
              >
                {label}
              </button>
            ))}
          </div>
          <p>Nur anzeigen blockiert im Papierhandel nicht. Live fällt auf Streng zurück. Locker lässt einen Erwartungswert bis −0,05 % des Einsatzes zu, ab 45 % Treffer.</p>
          <div className="form-grid">
            <Num label="Pfade" value={draft.sim.paths} onChange={(v) => setDraft({ ...draft, sim: { ...draft.sim!, paths: v } })} />
            <Num label="Horizont (Min.)" value={draft.sim.horizonMin} onChange={(v) => setDraft({ ...draft, sim: { ...draft.sim!, horizonMin: v } })} />
            <Num label="Jüngste Kurse" value={draft.sim.recentBars} onChange={(v) => setDraft({ ...draft, sim: { ...draft.sim!, recentBars: v } })} />
            <Num label="Mindest-Treffer" value={draft.sim.minWinRate} onChange={(v) => setDraft({ ...draft, sim: { ...draft.sim!, minWinRate: v } })} />
            <Num label="Mindest-EV" value={draft.sim.minEv} onChange={(v) => setDraft({ ...draft, sim: { ...draft.sim!, minEv: v } })} />
            <Num label="Max. Drawdown %" value={draft.sim.maxDrawdownPct} onChange={(v) => setDraft({ ...draft, sim: { ...draft.sim!, maxDrawdownPct: v } })} />
          </div>
        </>
      )}
      {draft.quantum && (
        <>
          <h2>Quanten-Kern</h2>
          <p>Simulierter QAOA auf diesem Rechner, kein Quantencomputer. Neigt nur die Positionsgröße. Die Vorprüfung bleibt das letzte Tor. Es wird kein Vorteil behauptet.</p>
          <label className="switch">
            <input type="checkbox" checked={draft.quantum.enabled} onChange={(e) => setDraft({ ...draft, quantum: { ...draft.quantum!, enabled: e.target.checked } })} />
            Quanten-Kern an
          </label>
          <div className="form-grid">
            <Num label="Tiefe p" value={draft.quantum.depth} onChange={(v) => setDraft({ ...draft, quantum: { ...draft.quantum!, depth: v } })} />
            <Num label="Budget (Münzen)" value={draft.quantum.budget} onChange={(v) => setDraft({ ...draft, quantum: { ...draft.quantum!, budget: v } })} />
            <Num label="Risiko" value={draft.quantum.risk} onChange={(v) => setDraft({ ...draft, quantum: { ...draft.quantum!, risk: v } })} />
            <Num label="Fenster (Min.)" value={draft.quantum.lookback} onChange={(v) => setDraft({ ...draft, quantum: { ...draft.quantum!, lookback: v } })} />
            <Num label="Intervall (Min.)" value={draft.quantum.intervalMin} onChange={(v) => setDraft({ ...draft, quantum: { ...draft.quantum!, intervalMin: v } })} />
            <Num label="Neigung ungewählt" value={draft.quantum.tilt} onChange={(v) => setDraft({ ...draft, quantum: { ...draft.quantum!, tilt: v } })} />
          </div>
        </>
      )}
      {draft.pattern && (
        <>
          <h2>Muster-Agent</h2>
          <p>Papier auf Up/Down-Fenstern. Einsatz fest oder als gedeckelter Kelly-Bruchteil. Es gehen keine Orders an Polymarket.</p>
          <label className="switch">
            <input type="checkbox" checked={draft.pattern.enabled} onChange={(e) => setDraft({ ...draft, pattern: { ...draft.pattern!, enabled: e.target.checked } })} />
            Muster-Agent aktiv
          </label>
          <div className="form-grid">
            <Num label="Bandbreite h" value={draft.pattern.bandwidth} onChange={(v) => setDraft({ ...draft, pattern: { ...draft.pattern!, bandwidth: v } })} />
            <Num label="N_eff Minimum" value={draft.pattern.minNeff} onChange={(v) => setDraft({ ...draft, pattern: { ...draft.pattern!, minNeff: v } })} />
            <Num label="Mindest-Edge" value={draft.pattern.minEdge} onChange={(v) => setDraft({ ...draft, pattern: { ...draft.pattern!, minEdge: v } })} />
            <Num label="Fester Einsatz" value={draft.pattern.fixedStake} onChange={(v) => setDraft({ ...draft, pattern: { ...draft.pattern!, fixedStake: v } })} />
            <Num label="Kelly-Anteil" value={draft.pattern.kellyFraction} onChange={(v) => setDraft({ ...draft, pattern: { ...draft.pattern!, kellyFraction: v } })} />
            <Num label="Max. Einsatz" value={draft.pattern.maxStake} onChange={(v) => setDraft({ ...draft, pattern: { ...draft.pattern!, maxStake: v } })} />
          </div>
          <label className="field">
            Einsatz
            <select value={draft.pattern.sizing} onChange={(e) => setDraft({ ...draft, pattern: { ...draft.pattern!, sizing: e.target.value === 'kelly' ? 'kelly' : 'fixed' } })}>
              <option value="fixed">Fest</option>
              <option value="kelly">Kelly, gedeckelt</option>
            </select>
          </label>
        </>
      )}
      {draft.agents.map((agent) => (
        <details key={agent.id} className="agent-edit">
          <summary>{agent.symbol} · {STRATEGY_OPTIONS.find((item) => item.id === agent.strategy)?.label}</summary>
          <label className="switch">
            <input type="checkbox" checked={agent.enabled} onChange={(e) => patchAgent(agent.id, { enabled: e.target.checked })} />
            Agent aktiv
          </label>
          <label className="field">
            Strategie
            <select value={agent.strategy} onChange={(e) => patchAgent(agent.id, { strategy: e.target.value as StrategyId })}>
              {STRATEGY_OPTIONS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          <div className="form-grid">
            <Num label="Größe %" value={agent.positionPct} onChange={(v) => patchAgent(agent.id, { positionPct: v })} />
            <Num label="Stop %" value={agent.stopLossPct} onChange={(v) => patchAgent(agent.id, { stopLossPct: v })} />
            <Num label="Ziel %" value={agent.takeProfitPct} onChange={(v) => patchAgent(agent.id, { takeProfitPct: v })} />
            {agent.strategy === 'ma_cross' && (
              <>
                <Num label="GD schnell" value={agent.params.fast} onChange={(v) => patchAgent(agent.id, { params: { ...agent.params, fast: v } })} />
                <Num label="GD langsam" value={agent.params.slow} onChange={(v) => patchAgent(agent.id, { params: { ...agent.params, slow: v } })} />
              </>
            )}
            {agent.strategy === 'mean_reversion' && (
              <>
                <Num label="Fenster" value={agent.params.lookback} onChange={(v) => patchAgent(agent.id, { params: { ...agent.params, lookback: v } })} />
                <Num label="Band k" value={agent.params.bandK} onChange={(v) => patchAgent(agent.id, { params: { ...agent.params, bandK: v } })} />
              </>
            )}
            {agent.strategy === 'grid' && (
              <>
                <Num label="Stufe %" value={agent.params.stepPct} onChange={(v) => patchAgent(agent.id, { params: { ...agent.params, stepPct: v } })} />
                <Num label="Stufen" value={agent.params.levels} onChange={(v) => patchAgent(agent.id, { params: { ...agent.params, levels: v } })} />
              </>
            )}
          </div>
        </details>
      ))}
      {free.length > 0 && (
        <label className="field">
          Agent hinzufügen
          <select defaultValue="" onChange={(e) => { if (e.target.value) addAgent(e.target.value); e.target.value = ''; }}>
            <option value="">Münze wählen …</option>
            {free.map((market) => <option key={market.symbol} value={market.symbol}>{market.symbol}</option>)}
          </select>
        </label>
      )}
      <div className="row-actions">
        <button className="btn" type="button" disabled={dash.busy} onClick={() => void dash.act('/api/config', draft).then((saved) => saved && onClose())}>Speichern</button>
        <button className="btn btn-ghost" type="button" onClick={onClose}>Schließen</button>
      </div>
      <h2>Papierkonto</h2>
      <p>Zurücksetzen löscht Fills, Positionen und die Kurve. Nachspielen geht nur auf leerem Konto und simuliert die geladenen Kerzen mit denselben Regeln.</p>
      <label className="switch"><input type="checkbox" checked={resetSure} onChange={(e) => setResetSure(e.target.checked)} /> Zurücksetzen bestätigen</label>
      <div className="row-actions">
        <button className="btn btn-danger" type="button" disabled={!resetSure || dash.busy} onClick={() => void dash.act('/api/reset', { confirm: true })}>Zurücksetzen</button>
        <button className="btn" type="button" disabled={dash.busy} onClick={() => void dash.act('/api/replay', {})}>Kerzen nachspielen</button>
      </div>
    </aside>
  );
}

function Num({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return (
    <label className="field">
      {label}
      <input
        type="number"
        value={Number.isFinite(value) ? value : 0}
        step="any"
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}
