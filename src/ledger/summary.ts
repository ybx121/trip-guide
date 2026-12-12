import { budgetAmount } from '../content/components/budget';
import type { Budget, Trip } from '../content/schema';
import { expenseHome, type Ledger } from './model';

type Item = Budget['items'][number];
type Cost = { cat: Item['cat']; day?: string; amount: number | null };
export const currentRates = (trip: Trip, ledger: Ledger) => ({ ...trip.fx, ...ledger.settings.fx });
export const costTotal = (costs: Cost[]) => costs.some(cost => cost.amount === null) ? null
  : costs.reduce((total, cost) => total + (cost.amount ?? 0), 0);

export function summarize(trip: Trip, budget: Budget | undefined, ledger: Ledger) {
  const ledgerExpenses = ledger.entries.filter(entry => entry.type === 'expense');
  const converted = new Set(ledgerExpenses.flatMap(entry => entry.budget ? [entry.budget] : []));
  const planned = (budget?.items ?? []).map(item => ({
    ...item, amount: budgetAmount(item, budget!, trip, 'CNY', currentRates(trip, ledger)),
  }));
  const prepaid = (budget?.items ?? []).filter(item => item.prepaid && !converted.has(item.id));
  const actual: Cost[] = [
    ...ledgerExpenses.map(entry => ({ cat: entry.cat, day: entry.day, amount: expenseHome(entry) })),
    ...planned.filter(item => item.prepaid && !converted.has(item.id)),
  ];
  return { planned, actual, prepaid };
}
