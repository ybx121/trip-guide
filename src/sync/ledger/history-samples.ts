// Fixed fixtures shared by the test Worker and test client. No installation data.
import { me, type Expense, type Ledger } from '../../ledger/model';
import { startBook } from './replay';
import type { HistoryBatch } from './historical';

const scope = { owner: 'synthetic-owner', trip: 'synthetic-ledger', epoch: 'local-1' };
const ts = '2026-12-18T00:00:00Z';
function expense(id: string, fields: Partial<Expense>): Expense {
  return { type: 'expense', id, ts, updatedAt: ts, currency: 'CNY', amount: 101, fx: 1,
    payer: me, participants: ['m_b', 'm_c'], method: 'card', cat: 'food', ...fields };
}

function ledger(entries: Ledger['entries']): Ledger {
  return { schema: 1, trip: scope.trip, settings: { split: true, fx: {} }, entries, deleted: [],
    members: [{ id: me, name: '我', color: 'orange', me: true }] };
}

export function emptyHistory() {
  return startBook({ ...scope }, ledger([]), ['hotel']);
}

export function historicalCopy(source: 'pad' | 'pc'): HistoryBatch {
  const pad = source === 'pad';
  const b = pad ? 'm_b' : 'm_alt_b';
  const c = 'm_c';
  const shared = { participants: [b, c] };
  const data = ledger([
    expense('meal', { ...shared, amount: 101 }),
    expense('hotel', { ...shared, currency: 'KRW', amount: 40000, fx: .005, budget: 'hotel', cat: 'lodging' }),
    expense('rail', { ...shared, currency: 'JPY', amount: 1000, fx: .046, payer: b, cat: 'transport' }),
    { type: 'settlement', id: 'paid', ts: '2026-12-18T12:00:00Z', from: b, to: me, amount: 100, currency: 'CNY', fx: 1 },
  ]);
  data.members.push({ id: b, name: '乙', color: 'teal' }, { id: c, name: '丙', color: 'blue', archived: true });
  data.deleted = ['removed', 'removed-' + source];
  data.deletedMembers = ['m_removed'];
  // Current defaults deliberately differ from the rates stored on each expense.
  data.settings = { split: pad, fx: { KRW_CNY: pad ? .006 : .007, JPY_CNY: pad ? .049 : .051 }, alwaysShow: true };
  if (pad) {
    for (let n = 1; n <= 17; n++) {
      data.entries.push(expense('pad-' + n, { ...shared, amount: 200 + n }));
    }
  } else {
    data.schema = 2;
    data.entries.push(
      expense('won', { ...shared, currency: 'KRW', amount: 11111, hundredths: 5, fx: .0052 }),
      expense('yen', { ...shared, currency: 'JPY', amount: 11111, hundredths: 5, fx: .05 }),
      expense('half-a', { ...shared, currency: 'JPY', amount: 0, hundredths: 10, fx: .05 }),
      expense('half-b', { ...shared, currency: 'JPY', amount: 0, hundredths: 10, fx: .05 }),
      expense('tiny', { ...shared, currency: 'JPY', amount: 0, hundredths: 1, fx: .05 }),
      expense('own', { amount: 200, payer: b, participants: [b] }),
      expense('loan', { amount: 75, payer: b, participants: [c] }),
    );
  }
  return { scope: { ...scope }, source, through: pad ? 42 : 18, ledger: data, mapping: {} };
}

// Explicit choice made after comparing the two copies, never inferred from “乙”.
export function mappedCopy(source: 'pad' | 'pc' = 'pc') {
  const batch = historicalCopy(source);
  batch.mapping = source === 'pc' ? { m_alt_b: 'm_b' } : { m_b: 'm_alt_b' };
  return batch;
}
