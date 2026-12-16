/**
 * Prüfmodule, standardmäßig aus. Der Handelskern importiert dieses Verzeichnis nicht.
 * runIsolated rechnet nur, wenn ein Modul ausdrücklich eingeschaltet ist, und auch
 * dann nur die reine Prüfung. Keines sendet eine Order.
 */
import { analogyReport } from './analogyBase.js';
import { classifyClobCall } from './clobGuard.js';
import { complementGap } from './complementGap.js';
import { rankNeighbors, type SeriesRef } from './distanceRank.js';
import { budgetPenalty } from './forecastBudget.js';
import { minVarianceLongOnly } from './meanVariance.js';
import { assessSnapshot, type QuoteSide } from './snapshotCheck.js';
import { compareSubsets } from './subsetScore.js';
import { paperWindowHint } from './windowHold.js';

export interface TestModule {
  id: string;
  enabled: boolean;
  orders: false;
}

export const testModules: readonly TestModule[] = [
  { id: 'clob-guard', enabled: false, orders: false },
  { id: 'snapshot-check', enabled: false, orders: false },
  { id: 'complement-gap', enabled: false, orders: false },
  { id: 'window-hold', enabled: false, orders: false },
  { id: 'forecast-budget', enabled: false, orders: false },
  { id: 'mean-variance', enabled: false, orders: false },
  { id: 'subset-score', enabled: false, orders: false },
  { id: 'analogy-base', enabled: false, orders: false },
  { id: 'distance-rank', enabled: false, orders: false },
];

export function enabledTestModules(): TestModule[] {
  return testModules.filter((mod) => mod.enabled);
}

interface ClobInput {
  method: string;
  target: string;
}
interface GapInput {
  askUp: number | null;
  askDown: number | null;
  feeBps: number | null;
}
interface SnapshotInput {
  up: QuoteSide | null;
  down: QuoteSide | null;
  stake: number | null;
}
interface BudgetInput {
  mu: Array<number | null>;
  kappa: Array<number | null>;
  selected: boolean[];
  maxInvest: number[];
}
interface FrontierInput {
  mu: number[] | null;
  cov: number[][] | null;
  target: number | null;
  step: number | null;
}
interface SubsetInput {
  mu: number[] | null;
  cov: number[][] | null;
  k: number | null;
  risk: number | null;
}
interface AnalogyInput {
  neighborOutcomes: Array<0 | 1> | null;
  libraryUps: number | null;
  libraryCount: number | null;
  minNeighbors: number | null;
}
interface RankInput {
  query: number[] | null;
  candidates: SeriesRef[];
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input != null;
}

function dispatch(id: string, input: unknown): { order: null; note: string } {
  if (!isRecord(input)) return { order: null, note: 'Eingabe n/a' };
  if (id === 'clob-guard' && typeof input.method === 'string' && typeof input.target === 'string') {
    const call = input as unknown as ClobInput;
    const verdict = classifyClobCall(call.method, call.target);
    return { ...verdict, note: verdict.reason };
  }
  if (id === 'snapshot-check') return assessSnapshot(input as unknown as SnapshotInput);
  if (id === 'complement-gap') {
    const gap = input as unknown as GapInput;
    return complementGap(gap.askUp, gap.askDown, gap.feeBps);
  }
  if (id === 'window-hold') return paperWindowHint(input as unknown as Parameters<typeof paperWindowHint>[0]);
  if (id === 'forecast-budget') {
    const budget = input as unknown as BudgetInput;
    return budgetPenalty(budget.mu, budget.kappa, budget.selected, budget.maxInvest);
  }
  if (id === 'mean-variance') {
    const frontier = input as unknown as FrontierInput;
    return minVarianceLongOnly(frontier.mu, frontier.cov, frontier.target, frontier.step);
  }
  if (id === 'subset-score') {
    const subset = input as unknown as SubsetInput;
    return compareSubsets(subset.mu, subset.cov, subset.k, subset.risk);
  }
  if (id === 'analogy-base') return analogyReport(input as unknown as AnalogyInput);
  if (id === 'distance-rank') {
    const rank = input as unknown as RankInput;
    return rankNeighbors(rank.query, rank.candidates);
  }
  return { order: null, note: 'Modul n/a' };
}

/** Registry-Lauf. Ausgeschaltete Module rechnen nicht und legen nichts an. */
export function runIsolated(id: string, input: unknown): { order: null; note: string } {
  const mod = testModules.find((item) => item.id === id);
  if (!mod) return { order: null, note: 'Modul n/a' };
  if (!mod.enabled) return { order: null, note: 'Modul aus' };
  return dispatch(id, input);
}
