import { budgetSchema, tripSchema } from '../../src/content/schema';
import { emptyLedger, me, type Expense, type Ledger } from '../../src/ledger/model';
import { startBook } from '../../src/sync/ledger/replay';

export const trip = tripSchema.parse({
  id: 'synthetic-ledger', name: '合成账本', locale: 'ko', currency: 'KRW', fx: { KRW_CNY: .0052 }, ledger: { split: true },
});
export const budget = budgetSchema.parse({ currency: 'KRW', items: [
  { id: 'hotel', label: '合成预付', amount: 40000, cat: 'lodging', prepaid: true },
] });
export const scope = { owner: 'synthetic-owner', trip: trip.id, epoch: 'local-1' };
const ts = '2026-12-18T00:00:00Z';

export function expense(id: string, fields: Partial<Expense> = {}): Expense {
  return { type: 'expense', id, ts, updatedAt: ts, currency: 'CNY', amount: 101, fx: 1,
    payer: me, participants: ['m_b', 'm_c'], method: 'card', cat: 'food', ...fields };
}

export function ledger(entries: Ledger['entries'] = []): Ledger {
  const data = emptyLedger(trip);
  data.members.push({ id: 'm_b', name: '乙', color: 'teal' }, { id: 'm_c', name: '丙', color: 'blue' });
  data.entries = entries;
  return data;
}

export const seed = (entries: Ledger['entries'] = []) => startBook(scope, ledger(entries), ['hotel']);
