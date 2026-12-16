import { timingSafeEqual } from 'node:crypto';
import type { Duplex } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { WebSocketServer } from 'ws';

export const ACCESS_COOKIE = 'aether_access';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 30;

/** Gesetztes ACCESS_TOKEN schaltet das Tor ein. Leer oder fehlend: aus. */
export function configuredToken(): string | null {
  const raw = process.env.ACCESS_TOKEN;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length ? trimmed : null;
}

export function safeEqual(presented: string | null | undefined, expected: string): boolean {
  const left = Buffer.from(presented ?? '', 'utf8');
  const right = Buffer.from(expected, 'utf8');
  if (left.length !== right.length) {
    timingSafeEqual(right, right);
    return false;
  }
  return timingSafeEqual(left, right);
}

export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

function secureRequest(req: IncomingMessage): boolean {
  const forwarded = req.headers['x-forwarded-proto'];
  const proto = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  if (typeof proto === 'string' && proto.split(',')[0]?.trim().toLowerCase() === 'https') return true;
  return Boolean((req.socket as { encrypted?: boolean }).encrypted);
}

export function cookieHeader(token: string, req: IncomingMessage): string {
  const parts = [
    `${ACCESS_COOKIE}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'Path=/',
    `Max-Age=${COOKIE_MAX_AGE}`,
    'SameSite=Lax',
  ];
  if (secureRequest(req)) parts.push('Secure');
  return parts.join('; ');
}

function requestUrl(req: IncomingMessage): URL {
  return new URL(req.url || '/', 'http://localhost');
}

function safePath(url: URL): string {
  const path = url.pathname.startsWith('/') && !url.pathname.startsWith('//') ? url.pathname : '/';
  return path + (url.search || '');
}

function deny(req: IncomingMessage, res: ServerResponse): void {
  const api = requestUrl(req).pathname.startsWith('/api/');
  if (api) {
    const payload = JSON.stringify({ error: 'Zugang verweigert.' });
    res.writeHead(401, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(payload),
    });
    res.end(payload);
    return;
  }
  const html = `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>AETHER</title></head><body style="margin:0;min-height:100dvh;display:grid;place-items:center;background:#07090f;color:#e7f1ff;font-family:ui-monospace,monospace;text-align:center;padding:24px"><p>Zugang verweigert.<br>Öffne den Link mit dem Zugangstoken.</p></body></html>`;
  res.writeHead(401, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(html),
  });
  res.end(html);
}

/**
 * Prüft Oberfläche, API und spätere Requests.
 * Ein gültiges `?token=` setzt ein HttpOnly-Cookie und leitet Seitenaufrufe
 * auf dieselbe Adresse ohne Token um. Gibt false zurück, wenn die Antwort
 * bereits gesendet wurde.
 */
export function applyHttpGate(req: IncomingMessage, res: ServerResponse): boolean {
  const expected = configuredToken();
  if (!expected) return true;
  const url = requestUrl(req);
  const fromQuery = url.searchParams.get('token');
  if (fromQuery != null) {
    if (!safeEqual(fromQuery, expected)) {
      deny(req, res);
      return false;
    }
    const cookie = cookieHeader(expected, req);
    const navigation = (req.method === 'GET' || req.method === 'HEAD') && !url.pathname.startsWith('/api/');
    if (navigation) {
      url.searchParams.delete('token');
      res.writeHead(302, {
        Location: safePath(url),
        'Set-Cookie': cookie,
        'Cache-Control': 'no-store',
      });
      res.end();
      return false;
    }
    res.setHeader('Set-Cookie', cookie);
    return true;
  }
  if (!safeEqual(readCookie(req.headers.cookie, ACCESS_COOKIE), expected)) {
    deny(req, res);
    return false;
  }
  return true;
}

export function allowRequest(url: URL, cookieHeaderValue: string | undefined): boolean {
  const expected = configuredToken();
  if (!expected) return true;
  const fromQuery = url.searchParams.get('token');
  if (fromQuery != null) return safeEqual(fromQuery, expected);
  return safeEqual(readCookie(cookieHeaderValue, ACCESS_COOKIE), expected);
}

export function acceptUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, wss: WebSocketServer): void {
  const url = requestUrl(req);
  if (url.pathname !== '/ws') {
    socket.destroy();
    return;
  }
  if (!allowRequest(url, req.headers.cookie)) {
    const body = 'Zugang verweigert.';
    socket.write(
      `HTTP/1.1 401 Unauthorized\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n${body}`,
    );
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req);
  });
}
