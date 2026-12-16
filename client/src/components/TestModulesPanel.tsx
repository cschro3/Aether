import { useEffect, useState } from 'react';

interface ModuleRow {
  id: string;
  enabled: boolean;
  orders: boolean;
  result: string;
}

interface Payload {
  modules: ModuleRow[];
  qwen: {
    name: string;
    connected: boolean;
    orders: boolean;
    result: string;
    note: string;
    model?: string;
  };
}

const LABELS: Record<string, string> = {
  'clob-guard': 'CLOB-Schutz',
  'snapshot-check': 'Snapshot-Prüfung',
  'complement-gap': 'Komplement-Lücke',
  'window-hold': 'Fenster halten',
  'forecast-budget': 'Prognose-Budget',
  'mean-variance': 'Mittelwert-Varianz',
  'subset-score': 'Teilmengen-Bewertung',
  'analogy-base': 'Analogie-Basis',
  'distance-rank': 'Distanz-Rang',
};

export function TestModulesPanel() {
  const [data, setData] = useState<Payload | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () => {
      void fetch('/api/testmodules')
        .then((res) => (res.ok ? res.json() : Promise.reject(new Error('nicht geladen'))))
        .then((body: Payload) => {
          if (!alive) return;
          setData(body);
          setFailed(false);
        })
        .catch(() => {
          if (alive) setFailed(true);
        });
    };
    load();
    const id = window.setInterval(load, 15000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  return (
    <section className="deck testmods">
      <section className="panel">
        <div className="panel-h">
          <span className="kicker">Prüfmodule</span>
          <span className="meta">standardmäßig aus · keine Orders</span>
        </div>
        <div className="panel-body">
          {failed && !data && <p className="empty">Prüfmodule nicht geladen.</p>}
          {!failed && !data && <p className="empty">Prüfmodule werden geladen.</p>}
          {data && (
            <ul className="testmod-list">
              {data.modules.map((mod) => (
                <li key={mod.id}>
                  <span>{LABELS[mod.id] ?? mod.id}</span>
                  <span className="meta">{mod.enabled ? 'an' : 'aus'}</span>
                  <span>{mod.result || '—'}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
      <section className="panel">
        <div className="panel-h">
          <span className="kicker">Qwen</span>
          <span className="meta">lokal · nur Anzeige · keine Orders</span>
        </div>
        <div className="panel-body">
          <div className="hud-grid">
            <div>
              <small>Status</small>
              <b>{data ? (data.qwen.connected ? 'verbunden' : 'nicht verbunden') : '—'}</b>
            </div>
            <div>
              <small>Modell</small>
              <b>{data?.qwen.model ?? '—'}</b>
            </div>
          </div>
          <p className="qwen-out">{data?.qwen.result ?? '—'}</p>
          <p className="empty">{data?.qwen.note ?? '—'}</p>
        </div>
      </section>
    </section>
  );
}
