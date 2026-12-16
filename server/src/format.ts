export function fmt(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('de-DE', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function fmtPx(n: number): string {
  const abs = Math.abs(n);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 3 : abs >= 0.1 ? 4 : 6;
  return fmt(n, digits);
}

export function fmtSigned(n: number, digits = 2): string {
  const body = fmt(n, digits);
  return n > 0 ? `+${body}` : body;
}
