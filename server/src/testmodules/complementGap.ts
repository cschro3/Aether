/**
 * Papier-Abstand zwischen den beiden Asks und 1, nach bekannter Gebühr.
 * Idee aus MrFadiAi/Polymarket-bot (MIT): beide Seiten zusammen billiger als 1.
 * Deren Service legt mit privatem Schlüssel echte Orders. Dieses Modul nicht.
 * Gebühr 0 wird nicht angenommen, wenn sie fehlt.
 */
import { finite } from './finite.js';

export interface GapReport {
  cost: number | null;
  gap: number | null;
  order: null;
  note: string;
}

export function complementGap(askUp: number | null, askDown: number | null, feeBps: number | null): GapReport {
  const up = finite(askUp);
  const down = finite(askDown);
  const fee = finite(feeBps);
  if (up == null || down == null || !(up > 0) || !(up < 1) || !(down > 0) || !(down < 1)) {
    return { cost: null, gap: null, order: null, note: 'Ask — · Lücke —' };
  }
  if (fee == null || fee < 0) {
    return { cost: null, gap: null, order: null, note: 'Gebühr n/a · Lücke —' };
  }
  const factor = 1 + fee / 10_000;
  const cost = up * factor + down * factor;
  const gap = 1 - cost;
  return { cost, gap, order: null, note: 'Papier, keine Order' };
}
