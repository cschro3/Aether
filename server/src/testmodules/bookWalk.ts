/** Nur für das Prüfmodul snapshot-check. Wird vom Handelskern nicht importiert. */
/** Eine Stufe im Polymarket-Buch. size ist die Stückzahl, nicht der Gegenwert. */
export interface BookLevel {
  price: number;
  size: number;
}

export interface AskSide {
  bid: number | null;
  ask: number | null;
  asks: BookLevel[];
}

export interface WalkResult {
  filled: boolean;
  assumed: number | null;
  real: number | null;
  slippage: number | null;
  shares: number;
}

const DUST = 1e-6;

/** Kauf für einen Gegenwert. Der reale Preis ist der mengengewichtete Ask. Reicht die Tiefe nicht, gibt es keinen Preis. */
export function walkAsk(asks: BookLevel[], quote: number): WalkResult {
  const levels = asks
    .filter((level) => level.price > 0 && level.price < 1 && level.size > 0)
    .sort((a, b) => a.price - b.price);
  const assumed = levels[0]?.price ?? null;
  if (!levels.length || !(quote > 0)) {
    return { filled: false, assumed, real: null, slippage: null, shares: 0 };
  }
  let left = quote;
  let spent = 0;
  let shares = 0;
  for (const level of levels) {
    if (left <= DUST) break;
    const room = level.price * level.size;
    const take = Math.min(left, room);
    shares += take / level.price;
    spent += take;
    left -= take;
  }
  if (left > 1e-4 || !(shares > 0)) {
    return { filled: false, assumed, real: null, slippage: null, shares };
  }
  const real = spent / shares;
  return { filled: true, assumed, real, slippage: real - assumed, shares };
}

