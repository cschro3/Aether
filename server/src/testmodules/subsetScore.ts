/**
 * Exakte k-Auswahl gegen eine gierige k-Auswahl.
 * Idee aus johngeorgea157-stack/quantum-portfolio-opt (MIT): Brute Force als
 * Boden, Greedy als Vergleich. Deren Q-Matrix und die veröffentlichten
 * Aktienzahlen sind nicht übernommen. Der Score ist Summe der Renditen minus
 * Risiko mal Varianz der gewählten Werte. Kein Qiskit, kein IBM-Token,
 * kein Eingriff in den Quanten-Kern.
 */
import { finite } from './finite.js';

export interface SubsetPick {
  bits: boolean[] | null;
  score: number | null;
}

export interface SubsetReport {
  brute: SubsetPick;
  greedy: SubsetPick;
  match: boolean | null;
  order: null;
  note: string;
}

const none: SubsetPick = { bits: null, score: null };

function scoreOf(mu: number[], cov: number[][], bits: boolean[], risk: number): number {
  let ret = 0;
  let variance = 0;
  for (let i = 0; i < bits.length; i++) {
    if (!bits[i]) continue;
    ret += mu[i]!;
    for (let j = 0; j < bits.length; j++) {
      if (bits[j]) variance += cov[i]![j]!;
    }
  }
  return ret - risk * variance;
}

function ready(mu: number[] | null, cov: number[][] | null, k: number | null, risk: number | null): { mu: number[]; cov: number[][]; k: number; risk: number } | null {
  const aversion = finite(risk);
  const take = finite(k);
  if (!mu || !cov || aversion == null || take == null || !Number.isInteger(take)) return null;
  const n = mu.length;
  if (n < 1 || n > 16 || take < 1 || take > n || cov.length !== n) return null;
  const cleanMu: number[] = [];
  for (const value of mu) {
    const item = finite(value);
    if (item == null) return null;
    cleanMu.push(item);
  }
  const cleanCov: number[][] = [];
  for (let i = 0; i < n; i++) {
    const row = cov[i];
    if (!row || row.length !== n) return null;
    const cleanRow: number[] = [];
    for (let j = 0; j < n; j++) {
      const item = finite(row[j]);
      if (item == null) return null;
      cleanRow.push(item);
    }
    cleanCov.push(cleanRow);
  }
  return { mu: cleanMu, cov: cleanCov, k: take, risk: aversion };
}

export function compareSubsets(mu: number[] | null, cov: number[][] | null, k: number | null, risk: number | null): SubsetReport {
  const data = ready(mu, cov, k, risk);
  if (!data) return { brute: none, greedy: none, match: null, order: null, note: 'Renditen n/a' };
  const n = data.mu.length;
  const best: { bits: boolean[] | null; score: number } = { bits: null, score: Number.NEGATIVE_INFINITY };
  const bits = new Array<boolean>(n).fill(false);
  const walk = (start: number, left: number) => {
    if (left === 0) {
      const score = scoreOf(data.mu, data.cov, bits, data.risk);
      if (score > best.score) {
        best.score = score;
        best.bits = bits.slice();
      }
      return;
    }
    for (let i = start; i <= n - left; i++) {
      bits[i] = true;
      walk(i + 1, left - 1);
      bits[i] = false;
    }
  };
  walk(0, data.k);

  const greedyBits = new Array<boolean>(n).fill(false);
  for (let pick = 0; pick < data.k; pick++) {
    let choice = -1;
    let choiceScore = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < n; i++) {
      if (greedyBits[i]) continue;
      greedyBits[i] = true;
      const score = scoreOf(data.mu, data.cov, greedyBits, data.risk);
      if (score > choiceScore) {
        choiceScore = score;
        choice = i;
      }
      greedyBits[i] = false;
    }
    if (choice < 0) break;
    greedyBits[choice] = true;
  }
  const greedyScore = scoreOf(data.mu, data.cov, greedyBits, data.risk);
  const match = best.bits != null && best.bits.every((bit, i) => bit === greedyBits[i]);
  return {
    brute: { bits: best.bits, score: best.bits ? best.score : null },
    greedy: { bits: greedyBits, score: greedyScore },
    match,
    order: null,
    note: 'Vergleich, keine Order',
  };
}
