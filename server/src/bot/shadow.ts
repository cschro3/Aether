import { flow } from '../flow.js';
import type { Ledger, Position, ShadowAccount, ShadowBet, ShadowBook, SimMode } from '../types.js';
import { emptyLedger, paperBuy, paperSell, patternEntry, patternSettlement, type BuyInput, type SellInput } from './accounting.js';

export const SIM_MODES: SimMode[] = ['streng', 'locker', 'anzeigen'];

function emptyAccount(cash: number): ShadowAccount {
  return { cash, positions: {}, bets: [], entries: 0, wins: 0, losses: 0, realized: 0, fees: 0 };
}

export function emptyShadow(baseline: number): ShadowBook {
  return {
    baseline,
    seen: 0,
    streng: emptyAccount(baseline),
    locker: emptyAccount(baseline),
    anzeigen: emptyAccount(baseline),
  };
}

function ledgerOf(book: ShadowBook, account: ShadowAccount): Ledger {
  const ledger = emptyLedger(book.baseline, 0);
  ledger.cash = account.cash;
  ledger.positions = account.positions;
  ledger.feesPaid = account.fees;
  ledger.realizedPnl = account.realized;
  ledger.wins = account.wins;
  ledger.losses = account.losses;
  return ledger;
}

function pull(account: ShadowAccount, ledger: Ledger): void {
  account.cash = ledger.cash;
  account.positions = ledger.positions;
  account.fees = ledger.feesPaid;
  account.realized = ledger.realizedPnl;
  account.wins = ledger.wins;
  account.losses = ledger.losses;
}

export function shadowBuy(book: ShadowBook, mode: SimMode, input: BuyInput): boolean {
  const account = book[mode];
  if (account.positions[input.symbol]) return false;
  const ledger = ledgerOf(book, account);
  const filled = flow.mute(() => paperBuy(ledger, input));
  if (!filled.ok) return false;
  pull(account, ledger);
  account.entries += 1;
  return true;
}

export function shadowSell(book: ShadowBook, mode: SimMode, input: Omit<SellInput, 'origin'> & { symbol: string }): boolean {
  const account = book[mode];
  if (!account.positions[input.symbol]) return false;
  const ledger = ledgerOf(book, account);
  const filled = flow.mute(() => paperSell(ledger, { ...input, origin: 'stream' }));
  if (!filled.ok) return false;
  pull(account, ledger);
  return true;
}

export function shadowPatternBuy(
  book: ShadowBook,
  mode: SimMode,
  input: { symbol: string; ask: number; stake: number; feeBps: number; maxOrder: number; now: number; reason: string; windowStart: number; windowEnd: number; side: 'up' | 'down'; openPx: number },
): boolean {
  const account = book[mode];
  const ledger = ledgerOf(book, account);
  const filled = flow.mute(() =>
    patternEntry(ledger, {
      symbol: input.symbol,
      ask: input.ask,
      stake: input.stake,
      feeBps: input.feeBps,
      maxOrder: input.maxOrder,
      now: input.now,
      reason: input.reason,
    }),
  );
  if (!filled.ok) return false;
  pull(account, ledger);
  account.entries += 1;
  account.bets.push({
    symbol: input.symbol,
    windowStart: input.windowStart,
    windowEnd: input.windowEnd,
    side: input.side,
    shares: filled.shares,
    cost: filled.cost,
    fee: filled.fee,
    openPx: input.openPx,
  });
  if (account.bets.length > 40) account.bets.splice(0, account.bets.length - 40);
  return true;
}

export function shadowPatternSettle(book: ShadowBook, mode: SimMode, bet: ShadowBet, won: boolean, now: number, reason: string): void {
  const account = book[mode];
  const ledger = ledgerOf(book, account);
  flow.mute(() =>
    patternSettlement(ledger, {
      symbol: bet.symbol,
      shares: bet.shares,
      cost: bet.cost,
      fee: bet.fee,
      won,
      now,
      reason,
    }),
  );
  pull(account, ledger);
  account.bets = account.bets.filter((item) => item !== bet);
}

export function shadowSummary(account: ShadowAccount): { entries: number; winRate: number | null; net: number; fees: number } {
  const closed = account.wins + account.losses;
  return {
    entries: account.entries,
    winRate: closed > 0 ? account.wins / closed : null,
    net: account.realized,
    fees: account.fees,
  };
}

export function isPosition(value: unknown): value is Position {
  if (!value || typeof value !== 'object') return false;
  const pos = value as Partial<Position>;
  return typeof pos.symbol === 'string' && typeof pos.qty === 'number' && typeof pos.costBasis === 'number' && typeof pos.stopPrice === 'number';
}
