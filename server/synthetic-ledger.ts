import { z } from 'zod';
import { balances, expenseHome, me, type Expense, type Ledger } from '../src/ledger/model';
import type { TestTrip } from '../src/sync/demo';
import { sample, type Command } from '../src/sync/ledger/protocol';
export { commandSchema, ledgerPath, ledgerRequest, ledgerTrip, type Command } from '../src/sync/ledger/protocol';
import { commitOperation, prepare, startBook, type Book } from '../src/sync/ledger/replay';
import { commitDecision, proposals, type Choice } from '../src/sync/ledger/decisions';
import { packExpense } from '../src/sync/ledger/amount';
import { AuthError } from './auth/policy';

export type Channel = 'session' | 'probe';

// Fixed fixtures, including the timestamp. Neither requests nor D1 can supply
// amounts, rates, identities, arbitrary ledger objects, labels or free text.
const ts = '2026-12-18T00:00:00Z';
export function initialBook(channel: Channel, trip: TestTrip) {
  const scope = { owner: 'synthetic-' + channel, trip, epoch: 'test-1' };
  const ledger: Ledger = {
    schema: 1, trip, settings: { split: true, fx: {} }, entries: [], deleted: [],
    members: [{ id: me, name: '甲', color: 'orange', me: true },
      { id: 'm_b', name: '乙', color: 'teal' }, { id: 'm_c', name: '丙', color: 'blue' }],
  };
  return startBook(scope, ledger, ['hotel']);
}

function fixture(trip: string, key: string, price: z.infer<typeof sample>): Expense {
  const currency = trip === 'jeju' ? 'KRW' : 'JPY';
  const value = price === 'fractional'
    ? { amount: 11111, hundredths: 5, currency, fx: trip === 'jeju' ? .0052 : .05 }
    : { amount: price === 'shared' ? 101 : 303, currency: 'CNY', fx: 1 };
  return { ...value, id: key, ts, updatedAt: ts, type: 'expense', payer: me, participants: ['m_b', 'm_c'],
    method: 'card', cat: key === 'bus' ? 'transport' : key === 'meal' ? 'food' : 'lodging',
    ...(key === 'hotel' ? { budget: 'hotel' } : {}) };
}

export function perform(book: Book, command: Command) {
  const stale = () => new AuthError('stale_ledger', 409);
  if ('slot' in command) {
    const { slot, base } = command;
    if (base > (book.versions.get(slot) ?? 0)) throw stale();
    const op = prepare(book, command.kind === 'delete' ? { kind: 'delete', id: slot }
      : { kind: command.kind, expense: fixture(book.scope.trip, slot, command.sample) });
    op.opId = command.id;
    op.baseVersion = base;
    if (base) {
      const original = book.history.get(slot)?.[base - 1];
      if (!original) throw stale();
      op.original = packExpense(original);
      if (op.change.kind === 'delete') op.change.budget = original.budget;
    }
    return commitOperation(book, op);
  }
  const basisRevision = command.basis;
  let decision: Choice;
  if (command.kind === 'resolve') {
    decision = { kind: 'resolve', conflictId: command.conflictId, pick: command.pick, basisRevision };
  } else if (command.kind === 'undo') {
    decision = { kind: 'undo', settlementId: 's_' + command.suggestionId, basisRevision };
  } else {
    const proposal = book.claims.get(command.suggestionId)?.proposal ??
      available(book).find(p => p.suggestionId === command.suggestionId);
    if (!proposal || proposal.basisRevision !== basisRevision) throw stale();
    decision = { kind: 'settle', proposal };
  }
  try { return commitDecision(book, { scope: book.scope, protocol: 1, opId: command.id, decision }, ts); }
  catch { throw stale(); }
}

const available = (book: Book) => [...book.conflicts.values()].some(c => !c.resolvedAt) ? [] : proposals(book);

export function summary(book: Book) {
  return {
    protocol: 1, environment: 'test', synthetic: true, trip: book.scope.trip, revision: book.revision,
    entries: book.ledger.entries.filter(e => e.type === 'expense').map(e => ({
      slot: e.id, version: book.versions.get(e.id), amountFen: expenseHome(e),
    })),
    deleted: book.ledger.deleted, balances: balances(book.ledger).map(row => row.balance),
    suggestions: available(book), settlements: [...book.claims].map(([suggestionId, c]) =>
      ({ suggestionId, from: c.entry.from, to: c.entry.to, revoked: !!c.revokedAt, amountFen: c.entry.amount })),
    conflicts: [...book.conflicts].filter(([, c]) => !c.resolvedAt).map(([id, c]) => ({
      id, slot: c.operation.change.kind === 'delete' ? c.operation.change.id : c.operation.change.expense.id,
      baseFen: c.base ? expenseHome(c.base) : null, confirmedFen: c.confirmed ? expenseHome(c.confirmed) : null, candidateFen: c.candidate ? expenseHome(c.candidate) : null,
    })),
  };
}
