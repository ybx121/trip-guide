import { convertMinor, exchangeRate, minorMoney, toMinor } from '../../ledger/money';
import { categories, categoryNames } from '../finance-options';
import type { Budget, Trip } from '../schema';

type Item = Budget['items'][number];
export { money } from '../../ledger/money';

export function budgetAmount(item: Item, budget: Budget, trip: Trip, target: string, fx = trip.fx) {
  const source = item.currency ?? budget.currency;
  if (!item.amount) return 0;
  const multiplier = exchangeRate(fx, source, target, trip.homeCurrency);
  return multiplier ? convertMinor(toMinor(item.amount, source), source, target, multiplier) : null;
}

function sum(items: Item[], budget: Budget, trip: Trip, target: string) {
  let total = 0;
  for (const item of items) {
    const part = budgetAmount(item, budget, trip, target);
    if (part === null) return '—';
    total += part;
  }
  return minorMoney(total, target);
}

export function budgetTotals(trip: Trip, budget: Budget, items: Item[]) {
  return [...new Set([trip.homeCurrency, trip.currency])].map(code => sum(items, budget, trip, code));
}

export function budgetHtml(trip: Trip, budget: Budget | undefined, day: string, category: string, escape: (value: string) => string) {
  if (!budget) return '';
  const items = budget.items.filter(item => (!day || item.day === day) && (!category || item.cat === category));
  if (!items.length) return '';
  const currencies = [...new Set([trip.homeCurrency, trip.currency])];
  const cells = (values: string[]) => values.map(value => `<td>${escape(value)}</td>`).join('');
  const table = categories.map(cat => {
    const group = items.filter(item => item.cat === cat);
    if (!group.length) return '';
    return `<tbody><tr class="budget-category"><th colspan="${currencies.length + 1}" scope="rowgroup">${categoryNames[cat]}</th></tr>${
      group.map(item => `<tr><th scope="row">${escape(item.label)}${item.prepaid ? ' <small>已预付</small>' : ''}</th>${cells(budgetTotals(trip, budget, [item]))}</tr>`).join('')
    }<tr><th scope="row">小计</th>${cells(budgetTotals(trip, budget, group))}</tr></tbody>`;
  }).join('');
  const totals = budgetTotals(trip, budget, items);
  return `<div class="table-wrap"><table class="budget-table"><thead><tr><th scope="col">项目</th>${currencies.map(code => `<th scope="col">${code}</th>`).join('')}</tr></thead>${table}<tfoot><tr><th scope="row">总计</th>${cells(totals)}</tr></tfoot></table></div>${
    totals.includes('—') ? '<small>— 表示尚未设置换算所需的汇率。</small>' : ''
  }`;
}
