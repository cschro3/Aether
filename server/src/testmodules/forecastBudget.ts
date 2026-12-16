/**
 * Budget-Strafe, wenn Prognosefehler und Prognose beide vorliegen.
 * Idee aus alejomonbar/Quantum-Counselor-for-Portfolio-Investment, ohne Lizenz,
 * letzter Push 2022-06-02. Die Strafe für ein Abweichen von Budget 1 wird mit
 * Summe(kappa) / Summe(mu) gewichtet. Fehlt Prognose oder Fehler, bleibt das
 * Ergebnis leer. QNN, Qiskit und Docplex sind nicht übernommen. Keine Order.
 */
import { finite } from './finite.js';

export interface BudgetReport {
  invested: number | null;
  weight: number | null;
  penalty: number | null;
  order: null;
  note: string;
}

export function budgetPenalty(mu: Array<number | null>, kappa: Array<number | null>, selected: boolean[], maxInvest: number[]): BudgetReport {
  if (mu.length !== kappa.length || mu.length !== selected.length || mu.length !== maxInvest.length || mu.length === 0) {
    return { invested: null, weight: null, penalty: null, order: null, note: 'Längen n/a' };
  }
  let invested = 0;
  let sumMu = 0;
  let sumKappa = 0;
  for (let i = 0; i < mu.length; i++) {
    const forecast = finite(mu[i]);
    const error = finite(kappa[i]);
    const cap = finite(maxInvest[i]);
    if (forecast == null || error == null || cap == null || !(cap > 0) || cap > 1 || error < 0) {
      return { invested: null, weight: null, penalty: null, order: null, note: 'Prognose oder Fehler n/a' };
    }
    sumMu += forecast;
    sumKappa += error;
    if (selected[i]) invested += cap;
  }
  if (!(sumMu > 0)) return { invested, weight: null, penalty: null, order: null, note: 'Prognosesumme n/a' };
  const weight = sumKappa / sumMu;
  const gap = invested - 1;
  return { invested, weight, penalty: weight * gap * gap, order: null, note: 'Strafe, keine Order' };
}
