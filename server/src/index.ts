import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { acceptUpgrade, applyHttpGate, configuredToken } from './access.js';
import { sanitizeConfig } from './bot/config.js';
import { TradingEngine } from './bot/engine.js';
import { decideMode, FLATTEN_PHRASE, LiveBroker, liveConfigStatus, RESUME_PHRASE } from './bot/live.js';
import { Store } from './bot/store.js';
import { MarketHub } from './market/hub.js';
import { PatternService } from './bot/pattern.js';
import { PATTERN_SYMBOLS } from './bot/patternMatch.js';
import { buildSnapshot } from './snapshot.js';
import { redact } from './util.js';
import { testModules } from './testmodules/index.js';
import { qwenView, refreshQwen } from './testmodules/qwen.js';

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');
const CLIENT_DIR = path.join(process.cwd(), 'dist', 'client');

const store = new Store(DATA_DIR);
const engine = new TradingEngine(store, new LiveBroker());
const pattern = new PatternService(store);
const hub = new MarketHub();

function snapshot() {
  return buildSnapshot(engine, hub.view(), Date.now());
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > 100_000) throw new Error('Anfrage ist zu groß.');
    chunks.push(buf);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

function contentType(file: string): string {
  if (file.endsWith('.html')) return 'text/html; charset=utf-8';
  if (file.endsWith('.js')) return 'text/javascript; charset=utf-8';
  if (file.endsWith('.css')) return 'text/css; charset=utf-8';
  if (file.endsWith('.svg')) return 'image/svg+xml';
  if (file.endsWith('.json')) return 'application/json; charset=utf-8';
  if (file.endsWith('.woff2')) return 'font/woff2';
  if (file.endsWith('.woff')) return 'font/woff';
  if (file.endsWith('.png')) return 'image/png';
  return 'application/octet-stream';
}

function serveClient(req: http.IncomingMessage, res: http.ServerResponse): void {
  const url = new URL(req.url || '/', 'http://localhost');
  const requested = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
  const file = path.normalize(path.join(CLIENT_DIR, requested));
  const root = CLIENT_DIR.endsWith(path.sep) ? CLIENT_DIR : CLIENT_DIR + path.sep;
  if (file !== CLIENT_DIR && !file.startsWith(root)) {
    send(res, 403, { error: 'Pfad abgelehnt.' });
    return;
  }
  if (fs.existsSync(file) && fs.statSync(file).isFile()) {
    res.writeHead(200, { 'content-type': contentType(file), 'cache-control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
    return;
  }
  const index = path.join(CLIENT_DIR, 'index.html');
  if (fs.existsSync(index)) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
    fs.createReadStream(index).pipe(res);
    return;
  }
  send(res, 503, { error: 'Oberfläche ist nicht gebaut. Im Entwicklungsmodus npm run dev verwenden.' });
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  if (!applyHttpGate(req, res)) return;
  const url = new URL(req.url || '/', 'http://localhost');
  const route = `${req.method} ${url.pathname}`;
  try {
    if (route === 'GET /api/health') {
      const snap = snapshot();
      send(res, 200, { ok: true, source: snap.sourceLabel, ready: snap.ready, mode: snap.mode, halted: snap.halted, liveConfigured: snap.liveConfigured });
      return;
    }
    if (route === 'GET /api/state') {
      send(res, 200, snapshot());
      return;
    }
    if (route === 'GET /api/live-status') {
      const live = liveConfigStatus();
      send(res, 200, {
        configured: live.configured,
        exchangeId: live.configured ? live.exchangeId : null,
        sandbox: live.sandbox,
        quote: live.quote,
        sessionArmed: engine.sessionArmed,
        mode: engine.state.mode,
      });
      return;
    }
    if (route === 'POST /api/mode') {
      const body = (await readJson(req)) as { mode?: string; confirmation?: string };
      const requested = body.mode === 'live' ? 'live' : body.mode === 'paper' ? 'paper' : null;
      if (!requested) return send(res, 400, { error: 'Modus muss paper oder live sein.' });
      const decision = decideMode({ requested, confirmation: body.confirmation });
      if (!decision.ok) return send(res, decision.status, { error: decision.error });
      if (requested === 'live') await engine.requestArm(Date.now());
      else await engine.requestDisarm(Date.now());
      send(res, 200, snapshot());
      return;
    }
    if (route === 'POST /api/kill') {
      await engine.requestKill(Date.now());
      send(res, 200, snapshot());
      return;
    }
    if (route === 'POST /api/resume') {
      const body = (await readJson(req)) as { confirmation?: string };
      if (engine.state.mode === 'live' && (body.confirmation ?? '').trim() !== RESUME_PHRASE) {
        return send(res, 400, { error: 'Zum Fortsetzen im Live-Modus bitte exakt BOT STARTEN eingeben.' });
      }
      await engine.requestResume(Date.now());
      send(res, 200, snapshot());
      return;
    }
    if (route === 'POST /api/flatten') {
      const body = (await readJson(req)) as { confirmation?: string };
      if (engine.state.mode === 'live' && (body.confirmation ?? '').trim() !== FLATTEN_PHRASE) {
        return send(res, 400, { error: 'Zum Glattstellen im Live-Modus bitte exakt POSITIONEN SCHLIESSEN eingeben.' });
      }
      await engine.requestFlatten(Date.now());
      send(res, 200, snapshot());
      return;
    }
    if (route === 'POST /api/reset') {
      const body = (await readJson(req)) as { confirm?: boolean };
      if (body.confirm !== true) return send(res, 400, { error: 'Bitte das Zurücksetzen bestätigen.' });
      await engine.requestReset(Date.now());
      send(res, 200, snapshot());
      return;
    }
    if (route === 'POST /api/replay') {
      const summary = await engine.enqueueReplay(hub.candleMap(), Date.now());
      engine.adoptMarks(hub.view().markets, Date.now());
      engine.anchorDay(Date.now());
      store.state.replayed = true;
      store.saveNow();
      send(res, 200, { ...snapshot(), replay: summary });
      return;
    }
    if (route === 'POST /api/sim-mode') {
      const body = (await readJson(req)) as { mode?: string };
      const mode = body.mode;
      if (mode !== 'streng' && mode !== 'locker' && mode !== 'anzeigen') {
        return send(res, 400, { error: 'Unbekannter Simulationsmodus.' });
      }
      await engine.requestConfig(() => engine.setSimMode(mode, Date.now()));
      send(res, 200, snapshot());
      return;
    }
    if (route === 'POST /api/config') {
      const parsed = sanitizeConfig(await readJson(req));
      if (!parsed.ok) return send(res, 400, { error: parsed.error });
      await engine.requestConfig(() => engine.applyConfig(parsed.config, Date.now()));
      send(res, 200, snapshot());
      return;
    }
    if (route === 'GET /api/testmodules') {
      send(res, 200, {
        modules: testModules.map((mod) => ({
          id: mod.id,
          enabled: mod.enabled,
          orders: mod.orders,
          result: '—',
        })),
        qwen: (() => {
          const snap = snapshot();
          refreshQwen({
            mode: snap.mode,
            equity: snap.account.equity,
            realized: snap.account.realized,
            fees: snap.account.fees,
            wins: snap.account.wins,
            losses: snap.account.losses,
            winRate: snap.account.winRate,
          });
          return qwenView();
        })(),
      });
      return;
    }
    if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'Unbekannte Schnittstelle.' });
    if (req.method === 'GET' || req.method === 'HEAD') return serveClient(req, res);
    send(res, 405, { error: 'Methode nicht erlaubt.' });
  } catch (error) {
    const message = redact(error instanceof Error ? error.message : 'Unbekannter Fehler');
    send(res, 400, { error: message });
  }
}

function broadcast(wss: WebSocketServer): void {
  const payload = JSON.stringify({ type: 'snapshot', data: snapshot() });
  for (const client of wss.clients) {
    if (client.readyState === 1) client.send(payload);
  }
}

async function main(): Promise<void> {
  console.log('[aether] verbinde öffentliche Marktdaten …');
  await hub.start();
  engine.setCandleSource((symbol) => hub.candlesOf(symbol));
  const candleMap = hub.candleMap();
  const enough = Object.values(candleMap).some((list) => list.length >= 40);
  if (!store.state.replayed && store.state.mode === 'paper' && store.state.paper.fills.length === 0 && !Object.keys(store.state.paper.positions).length && enough) {
    try {
      const summary = await engine.replay(candleMap, Date.now());
      store.state.replayed = true;
      engine.adoptMarks(hub.view().markets, Date.now());
      engine.anchorDay(Date.now());
      console.log(`[aether] Nachspiel: ${summary.fills} Ausführungen, realisiert ${summary.realized.toFixed(2)}`);
    } catch (error) {
      console.error('[aether] Nachspiel fehlgeschlagen:', error instanceof Error ? error.message : error);
    }
  } else {
    engine.adoptMarks(hub.view().markets, Date.now());
  }
  engine.noteRestart(Date.now());
  hub.onTicker = (symbol, ticker) => engine.onTicker(symbol, ticker);
  engine.patternHook = (symbol, now) => pattern.onMinute(symbol, now);
  hub.onCandleClose = (symbol, candle) => {
    pattern.ingest(symbol, candle);
    engine.onCandleClose(symbol);
  };
  hub.arm();
  void pattern.loadHistory().then(() =>
    engine.runTask(async () => {
      pattern.settleAll(Date.now());
      for (const symbol of PATTERN_SYMBOLS) await pattern.onMinute(symbol, Date.now());
    }),
  );

  const server = http.createServer((req, res) => {
    void handle(req, res);
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => acceptUpgrade(req, socket, head, wss));
  wss.on('connection', (socket) => {
    socket.send(JSON.stringify({ type: 'snapshot', data: snapshot() }));
  });
  const push = setInterval(() => broadcast(wss), 500);
  const sample = setInterval(() => void engine.requestSample(Date.now()), 10_000);
  const balance = setInterval(() => void engine.refreshBalance(), 30_000);
  const beat = setInterval(() => {
    const snap = snapshot();
    console.log(`[aether] ${snap.mode}${snap.halted ? ' gestoppt' : ''} · ${snap.sourceLabel} · Eigenkapital ${snap.account.equity.toFixed(2)} ${snap.quote}`);
  }, 60_000);

  const shutdown = () => {
    clearInterval(push);
    clearInterval(sample);
    clearInterval(balance);
    clearInterval(beat);
    try {
      store.saveNow();
    } catch (error) {
      console.error('[aether] Speichern beim Beenden fehlgeschlagen', error instanceof Error ? error.message : error);
    }
    hub.stop();
    wss.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('unhandledRejection', (error) => {
    console.error('[aether] unbehandelt', redact(error instanceof Error ? error.message : String(error)));
  });

  server.listen(PORT, HOST, () => {
    const view = hub.view();
    const gate = configuredToken() ? 'an' : 'aus';
    console.log(`[aether] bereit auf http://${HOST}:${PORT} · Quelle ${view.source || '—'} · ${view.markets.filter((m) => m.price > 0).length} Märkte · Zugangstor ${gate}`);
  });
}

const invokedDirectly = process.argv[1]?.includes('index.') || process.argv[1] === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().catch((error) => {
    console.error('[aether] Start fehlgeschlagen', error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
