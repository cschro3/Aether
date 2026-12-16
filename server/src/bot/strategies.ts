/**
 * Strategien — bewusst einfach, long-only, auf geschlossenen 1-Minuten-Kerzen.
 *
 * Momentum (GD-Kreuz)
 *   Kauf, wenn der schnelle einfache GD den langsamen von unten nach oben kreuzt.
 *   Verkauf, wenn er von oben nach unten kreuzt. Kein Leerverkauf.
 *
 * Mittelwert-Rückkehr
 *   Kauf, wenn der Schlusskurs mindestens `bandK` Standardabweichungen unter dem
 *   Mittel der letzten `lookback` Kerzen liegt. Verkauf, wenn der z-Wert wieder
 *   bei 0 oder darüber ist (Rückkehr zum Mittel).
 *
 * Raster
 *   Um einen Anker liegen Stufen im Abstand `stepPct` Prozent. Es wird eine Stufe
 *   gekauft, wenn der Preis sie berührt, und genau diese Stufe eine Stufe höher
 *   wieder verkauft. Höchstens `levels` Stufen gleichzeitig. Die Orderlogik selbst
 *   steht in der Engine; hier ist nur die Stufenentscheidung.
 *
 * Keine dieser Regeln ist eine Anlageempfehlung. Sie können Verluste erzeugen.
 */

export type Signal = 'buy' | 'sell' | 'hold';

export function sma(values: number[], period: number): number | null {
  if (period <= 0 || values.length < period) return null;
  let sum = 0;
  for (let i = values.length - period; i < values.length; i++) sum += values[i]!;
  return sum / period;
}

export function maCrossSignal(closes: number[], fast: number, slow: number): Signal {
  if (!(fast > 1) || !(slow > fast) || closes.length < slow + 1) return 'hold';
  const prev = closes.slice(0, -1);
  const prevFast = sma(prev, fast);
  const prevSlow = sma(prev, slow);
  const curFast = sma(closes, fast);
  const curSlow = sma(closes, slow);
  if (prevFast == null || prevSlow == null || curFast == null || curSlow == null) return 'hold';
  const prevDiff = prevFast - prevSlow;
  const curDiff = curFast - curSlow;
  if (prevDiff <= 0 && curDiff > 0) return 'buy';
  if (prevDiff >= 0 && curDiff < 0) return 'sell';
  return 'hold';
}

export function meanReversionSignal(
  closes: number[],
  lookback: number,
  bandK: number,
): { signal: Signal; z: number | null } {
  if (lookback < 5 || closes.length < lookback || !(bandK > 0)) return { signal: 'hold', z: null };
  const window = closes.slice(-lookback);
  let mean = 0;
  for (const x of window) mean += x;
  mean /= lookback;
  let variance = 0;
  for (const x of window) variance += (x - mean) ** 2;
  const std = Math.sqrt(variance / lookback);
  const price = closes[closes.length - 1]!;
  if (!(std > 0)) return { signal: 'hold', z: 0 };
  const z = (price - mean) / std;
  if (z <= -bandK) return { signal: 'buy', z };
  if (z >= 0) return { signal: 'sell', z };
  return { signal: 'hold', z };
}

export interface GridRung {
  price: number;
  qty: number;
}

/** Nächste Kauf- und Verkaufsgrenze des long-only Rasters. */
export function gridLevels(input: {
  anchor: number;
  rungs: GridRung[];
  stepPct: number;
  levels: number;
}): { buy: number | null; sell: number | null; sellQty: number } {
  const step = input.stepPct / 100;
  if (!(input.anchor > 0) || !(step > 0) || !(input.levels > 0)) {
    return { buy: null, sell: null, sellQty: 0 };
  }
  const ref = input.rungs.length ? input.rungs[input.rungs.length - 1]!.price : input.anchor;
  const buy = input.rungs.length < input.levels ? ref * (1 - step) : null;
  const last = input.rungs[input.rungs.length - 1];
  const sell = last ? ref * (1 + step) : null;
  return { buy, sell, sellQty: last?.qty ?? 0 };
}
