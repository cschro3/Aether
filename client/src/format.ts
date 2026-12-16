export function formatPrice(value: number): string {
  if (!Number.isFinite(value) || value === 0) return '—';
  const abs = Math.abs(value);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 3 : abs >= 0.1 ? 4 : 6;
  return value.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function formatMoney(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return '—';
  return value.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function formatSigned(value: number, digits = 2): string {
  const body = formatMoney(value, digits);
  return value > 0 ? `+${body}` : body;
}

export function formatPct(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const body = value.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${value > 0 ? '+' : ''}${body} %`;
}

export function formatQty(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const digits = Math.abs(value) >= 100 ? 2 : Math.abs(value) >= 1 ? 4 : 6;
  return value.toLocaleString('de-DE', { maximumFractionDigits: digits });
}

export function formatClock(date: Date): string {
  return date.toISOString().slice(11, 19);
}

export function formatTime(ts: number): string {
  if (!ts) return '—';
  return new Date(ts).toISOString().slice(11, 19);
}

export function tone(value: number): 'up' | 'down' | 'flat' {
  if (value > 0) return 'up';
  if (value < 0) return 'down';
  return 'flat';
}
