import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { acceptUpgrade, ACCESS_COOKIE, applyHttpGate, configuredToken } from '../src/access.js';

const TOKEN = 'tor-test+token=1';

function restoreEnv(previous: string | undefined) {
  if (previous === undefined) delete process.env.ACCESS_TOKEN;
  else process.env.ACCESS_TOKEN = previous;
}

async function withServer(run: (base: string) => Promise<void>): Promise<void> {
  const wss = new WebSocketServer({ noServer: true });
  const server = http.createServer((req, res) => {
    if (!applyHttpGate(req, res)) return;
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('ok');
  });
  server.on('upgrade', (req, socket, head) => acceptUpgrade(req, socket, head, wss));
  wss.on('connection', (socket) => {
    socket.send('offen');
    socket.close();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => wss.close(() => server.close(() => resolve())));
  }
}

describe('Zugangstor', () => {
  const previous = process.env.ACCESS_TOKEN;
  afterEach(() => restoreEnv(previous));

  it('lässt ohne ACCESS_TOKEN alles durch', async () => {
    delete process.env.ACCESS_TOKEN;
    expect(configuredToken()).toBeNull();
    await withServer(async (base) => {
      const res = await fetch(`${base}/`);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('ok');
      expect(res.headers.get('set-cookie')).toBeNull();
    });
  });

  it('verlangt das Token für Seiten, API und WebSocket und setzt danach ein Cookie', async () => {
    process.env.ACCESS_TOKEN = TOKEN;
    await withServer(async (base) => {
      const denied = await fetch(`${base}/`);
      expect(denied.status).toBe(401);
      const deniedBody = await denied.text();
      expect(deniedBody).toContain('Zugang verweigert');
      expect(deniedBody).not.toContain(TOKEN);

      const apiDenied = await fetch(`${base}/api/state`);
      expect(apiDenied.status).toBe(401);
      expect(await apiDenied.json()).toEqual({ error: 'Zugang verweigert.' });

      const wrong = await fetch(`${base}/?token=falsch`);
      expect(wrong.status).toBe(401);

      const first = await fetch(`${base}/?token=${encodeURIComponent(TOKEN)}`, { redirect: 'manual' });
      expect(first.status).toBe(302);
      expect(first.headers.get('location')).toBe('/');
      const cookie = first.headers.get('set-cookie') ?? '';
      expect(cookie.startsWith(`${ACCESS_COOKIE}=`)).toBe(true);
      expect(cookie).toContain('HttpOnly');
      expect(cookie).not.toContain('Secure');
      expect(decodeURIComponent(cookie.split(';')[0]!.slice(ACCESS_COOKIE.length + 1))).toBe(TOKEN);

      const page = await fetch(`${base}/`, { headers: { cookie: cookie.split(';')[0]! } });
      expect(page.status).toBe(200);

      const api = await fetch(`${base}/api/state?token=${encodeURIComponent(TOKEN)}`);
      expect(api.status).toBe(200);
      expect(api.headers.get('set-cookie')).toContain('HttpOnly');

      const secure = await fetch(`${base}/api/health?token=${encodeURIComponent(TOKEN)}`, {
        headers: { 'x-forwarded-proto': 'https' },
      });
      expect(secure.headers.get('set-cookie')).toContain('Secure');

      await expect(openSocket(`${base.replace('http', 'ws')}/ws`)).rejects.toThrow(/401/);
      const message = await openSocket(`${base.replace('http', 'ws')}/ws`, cookie.split(';')[0]);
      expect(message).toBe('offen');
      const viaQuery = await openSocket(`${base.replace('http', 'ws')}/ws?token=${encodeURIComponent(TOKEN)}`);
      expect(viaQuery).toBe('offen');
    });
  });
});

function openSocket(url: string, cookie?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, cookie ? { headers: { cookie } } : undefined);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error('Zeitüberschreitung'));
    }, 3000);
    ws.on('message', (data) => {
      clearTimeout(timer);
      resolve(String(data));
      ws.close();
    });
    ws.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    ws.on('unexpected-response', (_req, res) => {
      clearTimeout(timer);
      reject(new Error(String(res.statusCode)));
    });
  });
}
