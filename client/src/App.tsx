import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Dashboard } from './components/Dashboard';
import type { Snapshot } from './types';

interface Dash {
  snap: Snapshot | null;
  link: 'connecting' | 'live' | 'down';
  selected: string;
  setSelected: (symbol: string) => void;
  sparks: Record<string, number[]>;
  flash: Record<string, 'up' | 'down'>;
  toast: string | null;
  busy: boolean;
  act: (path: string, body?: unknown) => Promise<Snapshot | null>;
  dismiss: () => void;
}

const Ctx = createContext<Dash | null>(null);
export function useDash(): Dash {
  const value = useContext(Ctx);
  if (!value) throw new Error('Dashboard ohne Kontext');
  return value;
}

async function post(path: string, body?: unknown): Promise<Snapshot> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const data = (await res.json()) as Snapshot & { error?: string };
  if (!res.ok) throw new Error(data.error || 'Anfrage fehlgeschlagen');
  return data;
}

export function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [link, setLink] = useState<Dash['link']>('connecting');
  const [selected, setSelected] = useState('BTC');
  const [sparks, setSparks] = useState<Record<string, number[]>>({});
  const [flash, setFlash] = useState<Record<string, 'up' | 'down'>>({});
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const seeded = useRef(new Set<string>());
  const prev = useRef<Record<string, number>>({});

  useEffect(() => {
    let socket: WebSocket | null = null;
    let timer = 0;
    let closed = false;
    const apply = (next: Snapshot) => {
      setSnap(next);
      setSparks((current) => {
        const out = { ...current };
        for (const market of next.markets) {
          if (!(market.price > 0)) continue;
          if (!seeded.current.has(market.symbol)) {
            const seed = (next.candles[market.symbol] ?? []).slice(-36).map((c) => c.c);
            out[market.symbol] = seed.length ? seed : [market.price];
            seeded.current.add(market.symbol);
          } else {
            const arr = (out[market.symbol] ?? []).slice();
            if (arr[arr.length - 1] !== market.price) arr.push(market.price);
            out[market.symbol] = arr.slice(-40);
          }
          const before = prev.current[market.symbol];
          if (before != null && before !== market.price) {
            const dir = market.price > before ? 'up' : 'down';
            setFlash((f) => ({ ...f, [market.symbol]: dir }));
          }
          prev.current[market.symbol] = market.price;
        }
        return out;
      });
    };
    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      socket = new WebSocket(`${proto}://${location.host}/ws`);
      socket.onopen = () => setLink('live');
      socket.onclose = () => {
        if (closed) return;
        setLink('down');
        timer = window.setTimeout(connect, 1500);
      };
      socket.onmessage = (event) => {
        const msg = JSON.parse(String(event.data)) as { type?: string; data?: Snapshot };
        if (msg.type === 'snapshot' && msg.data) apply(msg.data);
      };
    };
    void fetch('/api/state')
      .then((res) => res.json())
      .then((data: Snapshot) => apply(data))
      .catch(() => setLink('down'));
    connect();
    return () => {
      closed = true;
      window.clearTimeout(timer);
      socket?.close();
    };
  }, []);

  const api = useMemo<Dash>(() => {
    return {
      snap,
      link,
      selected,
      setSelected,
      sparks,
      flash,
      toast,
      busy,
      dismiss: () => setToast(null),
      act: async (path, body) => {
        setBusy(true);
        try {
          const data = await post(path, body);
          if (data && data.account) setSnap(data);
          return data;
        } catch (error) {
          setToast(error instanceof Error ? error.message : 'Fehler');
          return null;
        } finally {
          setBusy(false);
        }
      },
    };
  }, [snap, link, selected, sparks, flash, toast, busy]);

  return (
    <Ctx.Provider value={api}>
      <Dashboard />
    </Ctx.Provider>
  );
}
