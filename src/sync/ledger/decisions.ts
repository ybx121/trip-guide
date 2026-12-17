import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { balances, suggestTransfers, type Expense, type Settlement, type Transfer } from '../../ledger/model';
import { canonical, sameValue } from '../../store/local-ledger';
import { validateForSync } from './amount';
import { mergeExpense } from './merge';
import { applyOperation, entryId, prepare, type Action, type Book, type Replica, type Scope } from './replay';

export type Proposal = Transfer & { basisRevision: number; suggestionId: string };
export type SettlementClaim = { proposal: Proposal; entry: Settlement; revokedAt?: number };
export type Resolution = 'current' | 'candidate' | { newId: string } | { edited: Expense };
export type Choice =
  | { kind: 'resolve'; conflictId: string; basisRevision: number; pick: Resolution }
  | { kind: 'settle'; proposal: Proposal }
  | { kind: 'undo'; settlementId: string; basisRevision: number };
export type Decision = { scope: Scope; opId: string; protocol: 1; decision: Choice };

function requireReady(book: Book) {
  if (!book.ledger.settings.split) throw new Error('多人分账未开启');
  if ([...book.conflicts.values()].some(conflict => !conflict.resolvedAt)) throw new Error('先处理账本冲突');
}

export function proposals(book: Book): Proposal[] {
  requireReady(book);
  // Use the same balance algorithm, with a language-independent member ID tie-breaker.
  const transfers = suggestTransfers(balances(book.ledger), (a, b) => a < b ? -1 : a > b ? 1 : 0);
  return transfers.map(transfer => {
    const value = { ...transfer, basisRevision: book.revision };
    const identity = canonical([1, book.scope, value]);
    return { ...value, suggestionId: bytesToHex(sha256(new TextEncoder().encode(identity))) };
  });
}

// Decisions require an explicit online confirmation. They never enter the
// ordinary offline expense queue. The shared store checks the basis again.
export function decisionRequest(device: Replica, choice: Choice, online: boolean): Decision {
  if (!online) throw new Error('确认或撤销需要联网');
  if (device.pending.length) throw new Error('还有待上传的账目');
  if (choice.kind !== 'resolve') {
    requireReady(device.confirmed);
    if (device.reviews.length) throw new Error('还有待核对的本机修改');
  }
  return { scope: device.confirmed.scope, opId: crypto.randomUUID(), protocol: 1, decision: choice };
}

function checkRevision(book: Book, basis: number) {
  if (basis !== book.revision) throw new Error('账本版本已变化，请刷新并重新确认');
}

function resolve(book: Book, choice: Extract<Choice, { kind: 'resolve' }>): Book {
  const conflict = book.conflicts.get(choice.conflictId);
  if (!conflict) throw new Error('找不到该冲突');
  if (conflict.resolvedAt) return book;
  checkRevision(book, choice.basisRevision);
  const id = entryId(conflict.operation);
  const pick = choice.pick;
  const candidate = conflict.candidate;
  let change: Action | undefined;
  if (pick === 'candidate') {
    if (book.ledger.deleted.includes(id)) throw new Error('已删除记录只能另建新 ID');
    const current = book.ledger.entries.find(e => e.id === id);
    if (!candidate) change = { kind: 'delete', id };
    else if (current?.type === 'expense' && conflict.base) {
      const merged = mergeExpense(conflict.base, current, candidate, 'candidate');
      if (!merged) throw new Error('请重新核对预付关联');
      change = { kind: 'edit', expense: merged };
    } else change = { kind: current ? 'edit' : 'create', expense: candidate };
  } else if (typeof pick === 'object' && 'newId' in pick) {
    if (!candidate || !book.ledger.deleted.includes(id) || book.versions.has(pick.newId)) {
      throw new Error('必须使用未占用的新 ID');
    }
    change = { kind: 'create', expense: { ...candidate, id: pick.newId } };
  } else if (typeof pick === 'object' && 'edited' in pick) {
    if (pick.edited.id !== id) throw new Error('不能改写其他记录');
    change = { kind: 'edit', expense: pick.edited };
  } else if (pick !== 'current') throw new Error('无效的冲突选择');

  let next = book;
  if (change) {
    const result = applyOperation(book, prepare(book, change));
    if (result.outcome === 'review') throw new Error('当前记录或预付关联不允许此选择');
    next = result.book;
  }
  const revision = book.revision + 1;
  const conflicts = new Map(book.conflicts).set(choice.conflictId, { ...conflict, resolvedAt: revision });
  return { ...next, revision, conflicts };
}

function settle(book: Book, proposal: Proposal, timestamp: string): Book {
  const prior = book.claims.get(proposal.suggestionId);
  if (prior) {
    if (!sameValue(prior.proposal, proposal)) throw new Error('结清建议内容不匹配');
    return book; // A revoked suggestion remains consumed.
  }
  requireReady(book);
  checkRevision(book, proposal.basisRevision);
  if (!proposals(book).some(next => sameValue(next, proposal))) throw new Error('结清建议与当前余额不匹配');
  const id = 's_' + proposal.suggestionId;
  if (book.versions.has(id)) throw new Error('结清 ID 已占用');
  const { from, to, amount } = proposal;
  const entry: Settlement = { id, type: 'settlement', ts: timestamp, from, to, amount, currency: 'CNY', fx: 1 };
  const claims = new Map(book.claims).set(proposal.suggestionId, { proposal, entry });
  const ledger = validateForSync({ ...book.ledger, entries: [...book.ledger.entries, entry] }, book.scope.trip);
  return { ...book, claims, ledger, revision: book.revision + 1, versions: new Map(book.versions).set(id, 1) };
}

function undo(book: Book, id: string, basis: number): Book {
  const claim = [...book.claims.values()].find(item => item.entry.id === id);
  if (!claim) throw new Error('找不到本次实验的结清记录');
  if (claim.revokedAt) return book;
  requireReady(book);
  checkRevision(book, basis);
  const current = book.ledger.entries.find(entry => entry.id === id);
  if (!sameValue(current, claim.entry)) throw new Error('原结清记录不匹配');
  const revision = book.revision + 1;
  const claims = new Map(book.claims).set(claim.proposal.suggestionId, { ...claim, revokedAt: revision });
  const ledger = validateForSync({
    ...book.ledger,
    entries: book.ledger.entries.filter(entry => entry.id !== id),
    deleted: [...book.ledger.deleted, id],
  }, book.scope.trip);
  return { ...book, claims, ledger, revision, versions: new Map(book.versions).set(id, 2) };
}

export function commitDecision(book: Book, request: Decision, timestamp = new Date().toISOString()) {
  if (request.protocol !== 1 || !request.opId || !sameValue(request.scope, book.scope)) throw new Error('账本范围不匹配');
  const choice = request.decision;
  let next: Book;
  switch (choice.kind) {
    case 'resolve': next = resolve(book, choice); break;
    case 'settle': next = settle(book, choice.proposal, timestamp); break;
    case 'undo': next = undo(book, choice.settlementId, choice.basisRevision); break;
    default: throw new Error('未知账本确认操作');
  }
  return { book: next, outcome: next === book ? 'unchanged' as const : 'applied' as const };
}
