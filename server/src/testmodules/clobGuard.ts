/**
 * Lesen oder verweigern für CLOB-Aufrufe.
 * Idee aus Polymarket/clob-client-v2 und py-clob-client-v2 (beide MIT):
 * GET auf öffentliche Marktdaten ist Lesen, jedes Anlegen oder Stornieren
 * einer Order braucht einen Schlüssel und wird hier abgelehnt.
 * Es wird nichts gesendet.
 */

export interface ClobVerdict {
  access: 'lesen' | 'verweigert';
  order: null;
  reason: string;
}

const READ_EXACT = new Set([
  '/ok',
  '/time',
  '/book',
  '/books',
  '/midpoint',
  '/midpoints',
  '/price',
  '/prices',
  '/spread',
  '/spreads',
  '/markets',
  '/sampling-markets',
  '/sampling-simplified-markets',
  '/simplified-markets',
  '/tick-size',
  '/neg-risk',
  '/fee-rate',
  '/last-trade-price',
  '/last-trades-prices',
  '/prices-history',
]);

const READ_PREFIX = ['/markets/', '/markets-by-token/', '/clob-markets/'];

const HOSTS = new Set(['clob.polymarket.com', 'gamma-api.polymarket.com', 'data-api.polymarket.com']);

function refuse(reason: string): ClobVerdict {
  return { access: 'verweigert', order: null, reason };
}

function read(reason: string): ClobVerdict {
  return { access: 'lesen', order: null, reason };
}

export function classifyClobCall(method: string, target: string): ClobVerdict {
  const verb = method.trim().toUpperCase();
  if (verb !== 'GET') return refuse(verb ? `${verb} ist kein Lesezugriff` : 'Methode —');
  let host: string | null = null;
  let path = target.trim();
  if (!path) return refuse('Pfad —');
  if (/^https?:\/\//i.test(path)) {
    let url: URL;
    try {
      url = new URL(path);
    } catch {
      return refuse('Adresse ungültig');
    }
    host = url.host.toLowerCase();
    if (!HOSTS.has(host)) return refuse('Host nicht freigegeben');
    path = url.pathname;
  } else {
    path = path.split('?')[0] ?? path;
  }
  if (!path.startsWith('/')) path = `/${path}`;
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  if (path.includes('..') || path.includes('\\')) return refuse('Pfad ungültig');

  if (host === 'gamma-api.polymarket.com') {
    if (/order|auth|key/i.test(path)) return refuse('Gamma-Pfad nicht freigegeben');
    return read('Gamma lesen');
  }
  if (host === 'data-api.polymarket.com') {
    if (path === '/prices-history' || path === '/v2/prices-history') return read('Verlauf lesen');
    return refuse('Data-API-Pfad nicht freigegeben');
  }
  if (READ_EXACT.has(path) || READ_PREFIX.some((prefix) => path.startsWith(prefix))) return read('CLOB lesen');
  return refuse('Pfad nicht freigegeben');
}
