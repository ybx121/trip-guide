import type { Trip } from '../content/schema';
import type { CompiledTrip } from '../content/types';
import { categories, categoryNames } from '../content/finance-options';
import { balances, suggestTransfers, type Ledger } from '../ledger/model';
import { minorMoney } from '../ledger/money';
import { costTotal, summarize } from '../ledger/summary';
import { element } from '../ui/dom';
import { memberName } from '../ui/ledger-fields';

export const cny = (value: number | null) => minorMoney(value, 'CNY');
export const dayLabel = (trip: CompiledTrip, day?: string) =>
  trip.sections.find(section => section.meta.id === day)?.meta.tab ?? day ?? '未关联日程';

export function dayToday(trip: Trip) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: trip.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

export function dataTable(labels: string[], rows: (string | HTMLElement)[][]) {
  const wrap = element('div', 'table-wrap');
  const table = element('table', 'ledger-table');
  const head = table.createTHead().insertRow();
  for (const label of labels) {
    const cell = element('th', '', label);
    cell.scope = 'col';
    head.append(cell);
  }
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    row.forEach((value, index) => {
      const cell = index ? tr.insertCell() : element('th');
      if (!index) { cell.scope = 'row'; tr.append(cell); }
      if (typeof value === 'string') cell.textContent = value; else cell.append(value);
    });
  }
  wrap.append(table);
  return wrap;
}

export function ledgerOverview(trip: CompiledTrip, ledger: Ledger, withBars = true) {
  const content = element('div', 'ledger-overview');
  const { planned, actual } = summarize(trip.meta, trip.budget, ledger);
  const expected = planned.length ? costTotal(planned) : null;
  const spent = costTotal(actual);
  const totals = element('dl', 'ledger-totals');
  for (const [label, value] of [['计划预算', expected], ['已支出', spent],
    ['预算剩余', expected === null || spent === null ? null : expected - spent]] as const) {
    const group = element('div');
    group.append(element('dt', '', label), element('dd', '', cny(value)));
    totals.append(group);
  }
  content.append(totals);
  if (!planned.length) content.append(element('p', 'ledger-muted', '尚未填写计划预算。'));
  if (spent === null || (planned.length && expected === null)) {
    content.append(element('p', 'ledger-muted', '部分预算或预付款缺少汇率，请在账本设置中补充。'));
  }
  const day = trip.sections.find(section => section.meta.date === dayToday(trip.meta))?.meta.id;
  if (day) {
    const plan = planned.filter(item => item.day === day);
    const dayPlanned = costTotal(plan);
    const daySpent = costTotal(actual.filter(item => item.day === day));
    if (plan.length && dayPlanned !== null && daySpent !== null) {
      const left = dayPlanned - daySpent;
      content.append(element('p', 'ledger-today', left >= 0 ? `今天还可花 ${cny(left)}` : `今天已超出预算 ${cny(-left)}`));
    }
  }
  const groupTotals = categories.map(cat => ({
    cat, planned: planned.some(item => item.cat === cat) ? costTotal(planned.filter(item => item.cat === cat)) : null, actual: costTotal(actual.filter(item => item.cat === cat)),
  }));
  const active = new Set([...planned, ...actual].map(item => item.cat));
  const maxSpend = Math.max(1, ...groupTotals.flatMap(group => [group.planned ?? 0, group.actual ?? 0]));
  if (active.size) {
    content.append(element('h3', '', '按类别'), dataTable(['类别', '预算', '实际'], groupTotals.filter(group => active.has(group.cat)).map(group => {
      const label = element('span', 'ledger-category', categoryNames[group.cat]);
      label.style.setProperty('--category', `var(--cat-${group.cat})`);
      if (withBars) {
        const bar = element('meter', 'ledger-meter');
        bar.min = 0;
        bar.max = maxSpend;
        bar.value = group.actual ?? 0;
        bar.setAttribute('aria-label', `${categoryNames[group.cat]}实际支出`);
        label.append(bar);
      }
      return [label, cny(group.planned), cny(group.actual)];
    })));
  }
  const distinctDays = new Set([...planned, ...actual].map(item => item.day));
  const orderedDays = [...new Set([...trip.sections.map(section => section.meta.id).filter(id => distinctDays.has(id)), ...distinctDays])];
  if (orderedDays.length) {
    content.append(element('h3', '', '按日程'), dataTable(['日程', '预算', '实际', '剩余'], orderedDays.map(id => {
      const plan = planned.filter(item => item.day === id);
      const planTotal = plan.length ? costTotal(plan) : null;
      const actualTotal = costTotal(actual.filter(item => item.day === id));
      return [dayLabel(trip, id), cny(planTotal), cny(actualTotal),
        cny(planTotal === null || actualTotal === null ? null : planTotal - actualTotal)];
    })));
  }
  return content;
}

export function settlementReport(ledger: Ledger) {
  const rows = balances(ledger).sort((a, b) => Number(!!b.member.me) - Number(!!a.member.me));
  const transfers = suggestTransfers(rows);
  const names = new Map(ledger.members.map(member => [member.id, member.name]));
  const content = element('div', 'ledger-settlement');
  content.append(dataTable(['成员', '已付', '应摊', '差额'], rows.map(({ member, paid, share, balance }) => [
    memberName(member.name + (member.archived ? '（已归档）' : ''), member.color), cny(paid), cny(share),
    balance > 0 ? `+${cny(balance)} 应收` : balance < 0 ? `−${cny(-balance)} 应付` : cny(0),
  ])));
  return { content, rows, transfers, names, transferLabel: ({ from, to, amount }: (typeof transfers)[number]) =>
    `${names.get(from)} → ${names.get(to)}  ${cny(amount)}` };
}
