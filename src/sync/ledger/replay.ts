import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { Expense, Ledger } from '../../ledger/model';
import { canonical, sameValue } from '../../store/local-ledger';
import { checkedBaseline, packExpense, unpackExpense, validateForSync, type PackedExpense } from './amount';
import { equivalent, mergeExpense } from './merge';
import type { Decision, SettlementClaim } from './decisions';

export type Scope = { owner: string; trip: string; epoch: string };
export type Book = {
  scope: Scope;
  revision: number;
  ledger: Ledger;
  versions: Map<string, number>;
  prepaid: Map<string, number>;
  history: Map<string, Expense[]>;
  mergedInputs: Map<string, { version: number; expense: Expense }>;
  conflicts: Map<string, Conflict>;
  claims: Map<string, SettlementClaim>;
};

export type Conflict = {
  operation: Operation;
  openedAt: number;
  base?: Expense;
  confirmed?: Expense;
  candidate?: Expense;
  resolvedAt?: number;
};

export type Action = { kind: 'create' | 'edit'; expense: Expense } | { kind: 'delete'; id: string };
export type Operation = {
  protocol: 1;
  scope: Scope;
  opId: string;
  baseVersion: number;
  original?: PackedExpense;
  previous?: string;
  prepaidVersion?: number;
  change: { kind: 'create' | 'edit'; expense: PackedExpense } | { kind: 'delete'; id: string; budget?: string };
};
export type Receipt = {
  opId: string;
  digest: string;
  revision: number;
  outcome: 'applied' | 'unchanged' | 'review';
};

export const digest = (op: Operation | Decision) => bytesToHex(sha256(new TextEncoder().encode(canonical(op))));
export const entryId = (op: Operation) => op.change.kind === 'delete' ? op.change.id : op.change.expense.id;
const version = (book: Book, id: string) => book.versions.get(id) ?? 0;

export function startBook(scope: Scope, input: Ledger, prepaidIds: string[] = []): Book {
  const ledger = checkedBaseline(input, scope.trip);
  const versions = new Map(ledger.deleted.map(id => [id, 1]));
  const history = new Map<string, Expense[]>();
  const prepaid = new Map(prepaidIds.map(id => [id, 0]));
  for (const entry of ledger.entries) {
    versions.set(entry.id, 1);
    if (entry.type === 'expense') history.set(entry.id, [entry]);
    if (entry.type === 'expense' && entry.budget) {
      if (prepaid.get(entry.budget) !== 0) throw new Error('预付项目缺失或重复');
      prepaid.set(entry.budget, 1);
    }
  }
  return { scope, revision: 0, ledger, versions, prepaid, history,
    mergedInputs: new Map(), conflicts: new Map(), claims: new Map() };
}

// Per-record versions count accepted writes, independently of other records.
// Consecutive offline edits use the previous edit's projected version. Never
// replace that base with a newer snapshot's version when retrying.
export function prepare(book: Book, action: Action): Operation {
  const id = action.kind === 'delete' ? action.id : action.expense.id;
  const current = book.ledger.entries.find(entry => entry.id === id);
  let change: Operation['change'];
  if (action.kind === 'delete') {
    change = { kind: 'delete', id, budget: current?.type === 'expense' ? current.budget : undefined };
  } else change = { kind: action.kind, expense: packExpense(action.expense) };
  const budget = change.kind === 'create' && change.expense.budget;
  return {
    protocol: 1, scope: book.scope, opId: crypto.randomUUID(), change,
    baseVersion: version(book, id),
    ...(current?.type === 'expense' && action.kind !== 'create' ? { original: packExpense(current) } : {}),
    ...(budget ? { prepaidVersion: book.prepaid.get(budget) } : {}),
  };
}

// An offline follow-up can be based on the first edit as typed, before that
// edit was merged with a remote change. Only accept a witnessed original.
function originalFor(book: Book, op: Operation) {
  if (!op.original) return;
  const original = unpackExpense(op.original);
  const stored = book.history.get(entryId(op))?.[op.baseVersion - 1];
  if (stored && equivalent(stored, original)) return stored;
  const prior = op.previous && book.mergedInputs.get(op.previous);
  if (prior && prior.version === op.baseVersion && equivalent(prior.expense, original)) return prior.expense;
  const held = op.previous && book.conflicts.get(op.previous)?.candidate;
  if (held && equivalent(held, original)) return held;
}

export function applyOperation(book: Book, op: Operation): { book: Book; outcome: Receipt['outcome'] } {
  if (op.protocol !== 1 || !sameValue(op.scope, book.scope) || !op.opId ||
      !Number.isSafeInteger(op.baseVersion) || op.baseVersion < 0) throw new Error('账本范围或操作版本无效');
  const { ledger } = book;
  const id = entryId(op);
  const current = ledger.entries.find(entry => entry.id === id);
  const { change } = op;
  const review = { book, outcome: 'review' as const };
  const unchanged = { book, outcome: 'unchanged' as const };
  if (op.previous && book.conflicts.has(op.previous)) return review;
  if (ledger.deleted.includes(id)) return change.kind === 'delete' ? unchanged : review;
  if (current?.type === 'settlement') throw new Error('结清记录不能按消费操作');
  const typed = change.kind === 'delete' ? undefined : unpackExpense(change.expense);
  let incoming = typed;
  if (incoming && current && equivalent(incoming, current)) return unchanged;
  if (change.kind === 'create') {
    if (current || op.baseVersion !== 0) return review;
  } else {
    const base = originalFor(book, op);
    if (!current || !base) return review;
    if (change.kind === 'delete') {
      if (change.budget !== current.budget || op.baseVersion !== version(book, id) || !equivalent(base, current)) return review;
    } else {
      incoming = mergeExpense(base, current, incoming!);
      if (!incoming) return review;
      if (equivalent(incoming, current)) return unchanged;
    }
  }

  const prepaid = new Map(book.prepaid);
  const budget = incoming?.budget ?? current?.budget;
  if (budget && change.kind !== 'edit') {
    const prior = prepaid.get(budget);
    if (prior === undefined) throw new Error('未登记的预付项目');
    if (change.kind === 'create' && (op.prepaidVersion !== prior ||
      ledger.entries.some(e => e.type === 'expense' && e.budget === budget))) return review;
    // Keep the counter after release, even when an old device uses a different entry ID.
    prepaid.set(budget, prior + 1);
  }
  const entries = ledger.entries.filter(entry => entry.id !== id);
  if (incoming) entries.push(incoming);
  const deleted = incoming ? ledger.deleted : [...ledger.deleted, id];
  const next = validateForSync({ ...ledger, entries, deleted }, book.scope.trip);
  const versions = new Map(book.versions).set(id, version(book, id) + 1);
  const history = new Map(book.history);
  if (incoming) history.set(id, [...history.get(id) ?? [], incoming]);
  const mergedInputs = new Map(book.mergedInputs);
  if (typed && incoming && (versions.get(id) !== op.baseVersion + 1 || !equivalent(typed, incoming))) {
    mergedInputs.set(op.opId, { version: op.baseVersion + 1, expense: typed });
  }
  return { book: { ...book, ledger: next, versions, prepaid, history, mergedInputs, revision: book.revision + 1 }, outcome: 'applied' };
}

// Only a committed request can publish a conflict. A local projection must
// never create shared state or add a second expense to the balance calculation.
export function commitOperation(book: Book, op: Operation) {
  const result = applyOperation(book, op);
  if (result.outcome !== 'review') return result;
  const id = entryId(op);
  const current = book.ledger.entries.find(e => e.id === id);
  const conflicts = new Map(book.conflicts);
  conflicts.set(op.opId, {
    operation: op, openedAt: book.revision + 1,
    base: originalFor(book, op),
    confirmed: current?.type === 'expense' ? current : undefined,
    candidate: op.change.kind === 'delete' ? undefined : unpackExpense(op.change.expense),
  });
  return { book: { ...book, conflicts, revision: book.revision + 1 }, outcome: 'review' as const };
}

export type Replica = {
  confirmed: Book;
  view: Book;
  pending: Operation[];
  reviews: Operation[];
};

export function enqueue(device: Replica, action: Action) {
  const operation = prepare(device.view, action);
  const targets = keys(operation);
  for (let i = device.pending.length - 1; i >= 0; i--) {
    const prior = device.pending[i];
    if (keys(prior).some(key => targets.includes(key))) {
      operation.previous = prior.opId;
      break;
    }
  }
  const next = applyOperation(device.view, operation);
  if (next.outcome === 'review') throw new Error('本机账目或预付关联已变化');
  if (next.outcome === 'applied') {
    device.pending.push(operation);
    device.view = next.book;
  }
}

// Deleting and rebooking a prepaid expense changes its entry ID. The budget
// reference must therefore participate in dependency tracking as well.
function keys(op: Operation) {
  const budget = op.change.kind === 'delete' ? op.change.budget : op.change.expense.budget;
  return ['entry/' + entryId(op), ...(budget ? ['budget/' + budget] : [])];
}

// The local transport always returns a fresh book, even on replay of an old receipt.
// Pending requests keep their original content until their own receipt arrives.
export function receive(device: Replica, book: Book, receipt?: Receipt) {
  if (!sameValue(book.scope, device.confirmed.scope) || book.ledger.trip !== book.scope.trip ||
      !Number.isSafeInteger(book.revision) || book.revision < device.confirmed.revision) {
    throw new Error('账本范围或进度不匹配');
  }
  if (receipt) {
    const first = device.pending[0];
    if (!first || first.opId !== receipt.opId || digest(first) !== receipt.digest ||
        !Number.isSafeInteger(receipt.revision) || receipt.revision < 0 || receipt.revision > book.revision ||
        (receipt.outcome === 'applied' && (!receipt.revision || version(book, entryId(first)) <= first.baseVersion)) ||
        (receipt.outcome === 'review' && !book.conflicts.has(first.opId)) ||
        !['applied', 'unchanged', 'review'].includes(receipt.outcome)) throw new Error('账本回执不匹配');
    device.pending.shift();
  }
  device.confirmed = book;
  device.reviews = [...book.conflicts.values()].filter(c => !c.resolvedAt).map(c => c.operation);
  device.view = book;
  const waiting = new Set<string>();
  for (const op of device.pending) {
    const targets = keys(op);
    if (!targets.some(key => waiting.has(key))) {
      const next = applyOperation(device.view, op);
      if (next.outcome !== 'review') {
        device.view = next.book;
        continue;
      }
    }
    targets.forEach(key => waiting.add(key));
  }
}
