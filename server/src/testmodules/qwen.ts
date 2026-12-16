/**
 * Lokales Qwen nur zur Anzeige.
 * Liest Paper-Zahlen und lässt das Modell einen kurzen Kommentar schreiben.
 * Es sendet keine Order und ändert keine Strategie.
 */

const QWEN_URL = process.env.QWEN_URL || 'http://127.0.0.1:8099';
const MODEL = 'Qwen2.5-0.5B-Instruct';

export interface QwenView {
  name: string;
  model: string;
  connected: boolean;
  orders: false;
  result: string;
  note: string;
  updatedAt: number | null;
}

interface AccountFacts {
  mode: string;
  equity: number;
  realized: number;
  fees: number;
  wins: number;
  losses: number;
  winRate: number | null;
}

let cache: QwenView = {
  name: 'Qwen',
  model: MODEL,
  connected: false,
  orders: false,
  result: '—',
  note: 'Qwen läuft lokal und schreibt nur einen Kommentar. Es sendet keine Order.',
  updatedAt: null,
};

let running = false;
let lastFacts = '';

function fmt(n: number): string {
  return n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function promptFor(facts: AccountFacts): string {
  const rate = facts.winRate == null ? '—' : `${(facts.winRate * 100).toLocaleString('de-DE', { maximumFractionDigits: 1 })} Prozent`;
  return [
    'Paper-Konto, nur Anzeige, keine Order.',
    `Modus ${facts.mode}.`,
    `Equity ${fmt(facts.equity)} USDT.`,
    `Realisiert ${fmt(facts.realized)} USDT.`,
    `Gebühren ${fmt(facts.fees)} USDT.`,
    `${facts.wins} Gewinne, ${facts.losses} Verluste.`,
    `Trefferquote ${rate}.`,
    'Fasse diese Lage in einem deutschen Satz zusammen und nenne die Trefferquote. Erfinde keine Zahlen.',
  ].join(' ');
}

async function healthy(): Promise<boolean> {
  try {
    const res = await fetch(`${QWEN_URL}/health`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return false;
    const body = (await res.json()) as { status?: string };
    return body.status === 'ok';
  } catch {
    return false;
  }
}

async function ask(facts: AccountFacts): Promise<string | null> {
  const res = await fetch(`${QWEN_URL}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(20000),
    body: JSON.stringify({
      messages: [{ role: 'user', content: promptFor(facts) }],
      temperature: 0.1,
      max_tokens: 80,
    }),
  });
  if (!res.ok) return null;
  const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const text = body.choices?.[0]?.message?.content?.replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 400) : null;
}

export function qwenView(): QwenView {
  return cache;
}

export function refreshQwen(facts: AccountFacts): void {
  if (running) return;
  const key = JSON.stringify(facts);
  if (key === lastFacts && cache.connected && Date.now() - (cache.updatedAt ?? 0) < 60_000) return;
  running = true;
  void (async () => {
    try {
      const up = await healthy();
      if (!up) {
        cache = {
          ...cache,
          connected: false,
          result: '—',
          note: 'Das lokale Qwen-Modell antwortet gerade nicht. Es wird nichts berechnet und keine Order gesendet.',
          updatedAt: Date.now(),
        };
        return;
      }
      const text = await ask(facts);
      if (!text) {
        cache = {
          ...cache,
          connected: true,
          result: '—',
          note: 'Qwen ist verbunden, hat aber keinen Kommentar geliefert. Es sendet keine Order.',
          updatedAt: Date.now(),
        };
        return;
      }
      lastFacts = key;
      cache = {
        name: 'Qwen',
        model: MODEL,
        connected: true,
        orders: false,
        result: text,
        note: 'Lokales Qwen2.5-0.5B-Instruct. Nur Kommentar zur Anzeige, keine Order und kein nachgewiesener Vorteil.',
        updatedAt: Date.now(),
      };
    } catch {
      cache = {
        ...cache,
        connected: false,
        result: '—',
        note: 'Das lokale Qwen-Modell antwortet gerade nicht. Es wird nichts berechnet und keine Order gesendet.',
        updatedAt: Date.now(),
      };
    } finally {
      running = false;
    }
  })();
}
