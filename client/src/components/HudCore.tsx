import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { formatMoney, formatPct, formatPrice, formatSigned, tone } from '../format';
import type { Snapshot } from '../types';

/**
 * Neural-Shell-Rahmen um den Nervenkern (Optik nach Christophs Videos).
 * Links: echte Kurs-Eingänge, rechts: echte Agenten. Linien sind reine Optik
 * und verbinden nur Daten, die es in der App wirklich gibt.
 */
export function NeuralShell({ snap, selectedSymbol, children }: { snap: Snapshot; selectedSymbol?: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const core = useRef<HTMLDivElement>(null);
  const inputs = useRef<(HTMLDivElement | null)[]>([]);
  const rows = useRef<(HTMLDivElement | null)[]>([]);
  const [geo, setGeo] = useState<{ w: number; h: number; ins: { x: number; y: number }[]; act: { x: number; y: number } | null; c: { x: number; y: number; r: number } } | null>(null);

  const markets = snap.markets.slice(0, 6);
  const latest = snap.pattern?.decisions[0] ?? null;
  const lastFill = snap.account.fills[0] ?? null;
  const focusSymbol = latest?.symbol ?? lastFill?.symbol ?? selectedSymbol ?? markets[0]?.symbol ?? '';
  const agents = [...snap.agents];
  const activeIdx = Math.max(0, agents.findIndex((a) => a.symbol === focusSymbol));
  const shown = agents.slice(0, 6);
  if (agents.length > 6 && activeIdx >= 6) shown[5] = agents[activeIdx]!;
  const activeId = agents[activeIdx]?.id;

  const measure = useCallback(() => {
    const el = box.current;
    const c = core.current;
    if (!el || !c) return;
    const b = el.getBoundingClientRect();
    const cr = c.getBoundingClientRect();
    const ins = inputs.current.slice(0, markets.length).map((node) => {
      if (!node) return { x: 0, y: 0 };
      const r = node.getBoundingClientRect();
      return { x: r.right - b.left, y: r.top - b.top + r.height / 2 };
    });
    const ai = shown.findIndex((a) => a.id === activeId);
    const an = ai >= 0 ? rows.current[ai] : null;
    let act: { x: number; y: number } | null = null;
    if (an) {
      const r = an.getBoundingClientRect();
      act = { x: r.left - b.left, y: r.top - b.top + r.height / 2 };
    }
    const cx = cr.left - b.left + cr.width / 2;
    const cy = cr.top - b.top + cr.height / 2;
    setGeo({ w: b.width, h: b.height, ins, act, c: { x: cx, y: cy, r: Math.min(cr.width, cr.height) * 0.22 } });
  }, [markets.length, shown.map((a) => a.id).join(','), activeId]);

  useLayoutEffect(() => {
    measure();
    const obs = new ResizeObserver(measure);
    if (box.current) obs.observe(box.current);
    return () => obs.disconnect();
  }, [measure]);

  const sideTxt = latest?.side == null ? 'kein Trade' : latest.side === 'up' ? 'AUF' : 'AB';
  return (
    <div className="nshell" ref={box} data-testid="neural-shell">
      <div className="ns-scene">{children}</div>
      <div className="ns-core" ref={core} aria-hidden="true" />
      {geo && (
        <svg className="ns-lines" width={geo.w} height={geo.h} viewBox={'0 0 ' + geo.w + ' ' + geo.h} aria-hidden="true">
          <defs>
            <filter id="ns-glow" x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur stdDeviation="2.4" result="b" />
              <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
            </filter>
          </defs>
          {geo.ins.map((p, i) => {
            const m = markets[i];
            if (!m || (!p.x && !p.y)) return null;
            const ty = geo.c.y + (i - (geo.ins.length - 1) / 2) * (geo.c.r * 0.35);
            const tx = geo.c.x - geo.c.r * 0.9;
            const mid = (p.x + tx) / 2;
            const d = 'M' + p.x + ' ' + p.y + ' C' + mid + ' ' + p.y + ' ' + mid + ' ' + ty + ' ' + tx + ' ' + ty;
            return (
              <g key={m.symbol}>
                <path d={d} stroke={m.color} strokeWidth={1.2} fill="none" opacity={0.75} />
                <path d={d} className="ns-flow" stroke={m.color} strokeWidth={2} fill="none" filter="url(#ns-glow)" style={{ animationDelay: (i * 0.37) + 's' }} />
              </g>
            );
          })}
          {geo.act && (() => {
            const sx = geo.c.x + geo.c.r * 0.6;
            const sy = geo.c.y;
            const mid = (sx + geo.act.x) / 2;
            const d = 'M' + sx + ' ' + sy + ' C' + mid + ' ' + sy + ' ' + mid + ' ' + geo.act.y + ' ' + geo.act.x + ' ' + geo.act.y;
            return (
              <g className="ns-tether">
                <path d={d} stroke="#ffc14a" strokeWidth={3} fill="none" opacity={0.35} filter="url(#ns-glow)" />
                <path d={d} stroke="#ffe3a3" strokeWidth={1.4} fill="none" />
                <path d={d} className="ns-flow fast" stroke="#fff" strokeWidth={2} fill="none" />
                <circle cx={geo.act.x} cy={geo.act.y} r={3} fill="#ffc14a" filter="url(#ns-glow)" />
                <circle cx={sx} cy={sy} r={2.5} fill="#ffc14a" />
              </g>
            );
          })()}
        </svg>
      )}
      <div className="ns-col ns-left">
        <div className="ns-h">Eingänge</div>
        {markets.map((m, i) => (
          <div key={m.symbol} className="ns-in" ref={(n) => { inputs.current[i] = n; }} style={{ borderColor: m.color }}>
            <b style={{ color: m.color }}>{m.symbol}</b>
            <span>{formatPrice(m.price)}</span>
            <small className={tone(m.changePct)}>{formatPct(m.changePct)}</small>
          </div>
        ))}
      </div>
      <div className="ns-col ns-right">
        <div className="ns-h">Agent-Orbit</div>
        <div className="ns-focus" data-testid="ns-focus">
          <small>{latest ? 'Letzter Entscheid' : 'Kein Entscheid'}</small>
          <b>{latest ? latest.symbol + ' ' + latest.window + ' · ' + sideTxt : focusSymbol || '—'}</b>
          <span>p Auf {latest?.pUp == null ? '—' : (latest.pUp * 100).toLocaleString('de-DE', { maximumFractionDigits: 1 }) + ' %'}</span>
        </div>
        {shown.map((a, i) => (
          <div key={a.id} ref={(n) => { rows.current[i] = n; }} className={'ns-row' + (a.id === activeId ? ' active' : '')}>
            <span className={'ns-tag ' + a.status}>{a.symbol}</span>
            <span className="ns-name">{a.strategyLabel}</span>
            <b className={tone(a.pnl)}>{formatSigned(a.pnl)}</b>
          </div>
        ))}
        {shown.length === 0 && <div className="ns-row">—</div>}
      </div>
    </div>
  );
}

/** Statusleiste unten wie im Video, nur mit echten Werten aus Snapshot und Konfiguration. */
export function StatusChips({ snap }: { snap: Snapshot }) {
  const cfg = snap.config;
  const live = snap.mode === 'live' && snap.sessionArmed;
  const chips: { k: string; v: string; cls?: string }[] = [
    { k: 'MODUS', v: live ? 'LIVE' : snap.mode === 'live' ? 'LIVE GESPERRT' : 'PAPIER', cls: live ? 'bad' : 'ok' },
    { k: 'LIVE-SPERRE', v: live ? 'OFFEN' : 'ZU', cls: live ? 'bad' : 'ok' },
    { k: 'NOT-AUS', v: snap.halted ? 'AKTIV' : 'BEREIT', cls: snap.halted ? 'warn' : undefined },
    { k: 'MAX ORDER', v: formatMoney(cfg.maxOrderNotional) + ' ' + snap.quote },
    { k: 'TAGESLIMIT', v: formatMoney(cfg.maxDailyLoss) + ' ' + snap.quote, cls: snap.account.dailyHalt ? 'warn' : undefined },
    { k: 'SIM-GATE', v: snap.simulation ? String(snap.simulation.effective).toUpperCase() : '—' },
    { k: 'QUANTEN', v: snap.quantum ? (snap.quantum.enabled ? 'AN · SIMULIERT' : 'AUS') : '—' },
    { k: 'QUELLE', v: snap.sourceLabel || '—' },
  ];
  return (
    <div className="chipbar" data-testid="statuschips">
      {chips.map((c) => (
        <span key={c.k} className={'chip' + (c.cls ? ' ' + c.cls : '')}><i>{c.k}</i>{c.v}</span>
      ))}
    </div>
  );
}
