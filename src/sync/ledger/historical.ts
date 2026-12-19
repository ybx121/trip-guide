// Pure first-merge rehearsal. Shared by the isolated synthetic test client and Worker.
// There is deliberately no file reader, live ledger store, HTTP or backup adapter.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { balances, expenseHome, me, referencedMembers, type Ledger } from '../../ledger/model';
import { canonical, sameValue } from '../../store/local-ledger';
import { checkedBaseline, packExpense } from './amount';
import { equivalent } from './merge';
import type { Book, Scope } from './replay';

export type HistoryBatch = {
  scope: Scope;
  source: string;
  through: number;
  ledger: Ledger;
  mapping: Record<string, string>;
};
type Entry = Ledger['entries'][number];
const hash = (value: unknown) => bytesToHex(sha256(new TextEncoder().encode(canonical(value))));
export const ledgerDigest = (ledger: Ledger) => hash(ledger);

function identify(book: Book, batch: HistoryBatch) {
  if (!sameValue(book.scope, batch.scope) || !batch.scope.owner.startsWith('synthetic-') ||
      !batch.source || !Number.isSafeInteger(batch.through) || batch.through < 0) {
    throw new Error('历史副本范围或序号不符');
  }
  return { source: batch.source, through: batch.through, digest: hash(batch) };
}

// A name can prompt a question, never establish identity. An explicit identity
// mapping means “keep separate” when a new member has the same display name.
function mapMembers(target: Ledger, source: Ledger, mapping: HistoryBatch['mapping']) {
  const choices = new Map(Object.entries(mapping));
  const existing = new Map(target.members.map(m => [m.id, m]));
  const ids = new Map<string, string>();
  const used = new Set<string>();
  const removed = new Set(target.deletedMembers);
  const incomingRemoved = new Set(source.deletedMembers);
  const members = [...target.members];
  for (const member of source.members) {
    const { id } = member;
    const dest = choices.get(id) ?? id;
    const current = existing.get(dest);
    if (dest !== id && (id === me || dest === me || existing.has(id) || !current)) {
      throw new Error('无效的成员映射 ' + id);
    }
    if (used.has(dest)) throw new Error('成员映射不能合并两人 ' + dest);
    // Legacy ledgers keep a deleted member as archived while older expense
    // rows still reference them. Preserve both facts without reactivating them.
    if (incomingRemoved.has(id)) {
      if (dest !== id || !member.archived || (current ? !current.archived || !removed.has(id) : removed.has(id))) {
        throw new Error('成员删除与历史记录冲突 ' + id);
      }
    } else if (removed.has(id) || removed.has(dest)) throw new Error('成员已有删除标记 ' + id);
    if (!choices.has(id) && (current
      ? current.name !== member.name || !!current.archived !== !!member.archived || current.color !== member.color
      : target.members.some(other => other.name === member.name))) {
      throw new Error('请确认成员映射 ' + id);
    }
    choices.delete(id);
    ids.set(id, dest);
    used.add(dest);
    if (!current) members.push(member);
  }
  if (choices.size) throw new Error('映射包含未知成员');
  for (const id of incomingRemoved) {
    if (!ids.has(id) && (existing.has(id) || used.has(id))) throw new Error('成员删除与历史记录冲突 ' + id);
    removed.add(id);
  }
  const resolve = (id: string) => ids.get(id)!; // checkedBaseline verified every reference.
  const entries = source.entries.map((entry): Entry => entry.type === 'expense'
    ? { ...entry, payer: resolve(entry.payer), participants: entry.participants.map(resolve) }
    : { ...entry, from: resolve(entry.from), to: resolve(entry.to) });
  return { members, deletedMembers: [...removed], entries, mapping: Object.fromEntries(ids) };
}

function signature(entry: Entry) {
  const { id, ...value } = entry;
  if (value.type === 'settlement') return canonical(value);
  const { updatedAt, participants, ...rest } = value;
  return canonical({ ...rest, participants: [...participants].sort() });
}

export function historyTotals(ledger: Ledger) {
  const units = new Map<string, bigint>();
  let fen = 0, expenses = 0;
  for (const entry of ledger.entries) {
    if (entry.type !== 'expense') continue;
    const amount = packExpense(entry);
    units.set(entry.currency, (units.get(entry.currency) ?? 0n) + BigInt(amount.units));
    fen += expenseHome(entry);
    expenses++;
  }
  return {
    expenses, settlements: ledger.entries.length - expenses, fen,
    hundredths: Object.fromEntries([...units].map(([currency, value]) => [currency, String(value)])),
    net: Object.fromEntries(balances(ledger).map(row => [row.member.id, row.balance])),
  };
}

function calculate(book: Book, batch: HistoryBatch) {
  const identity = identify(book, batch);
  if ([...book.conflicts.values()].some(item => !item.resolvedAt)) throw new Error('请先处理已有账本冲突');
  const target = book.ledger;
  const source = checkedBaseline(batch.ledger, book.scope.trip);
  const mapped = mapMembers(target, source, batch.mapping);
  const records = new Map(target.entries.map(entry => [entry.id, entry]));
  const similar = new Map(target.entries.map(entry => [signature(entry), entry.id]));
  const deleted = new Set(target.deleted);
  const removedMembers = new Set(target.deletedMembers);
  const versions = new Map(book.versions);
  const prepaid = new Map(book.prepaid);
  const history = new Map(book.history);
  const added: string[] = [], skipped: string[] = [], possibleDuplicates: string[][] = [];
  for (const id of source.deleted) {
    if (records.has(id)) throw new Error('删除与现有记录冲突 ' + id);
    if (!deleted.has(id)) versions.set(id, 1);
    deleted.add(id);
  }
  for (const entry of mapped.entries) {
    const { id } = entry;
    if (deleted.has(id)) throw new Error('历史记录已删除 ' + id);
    const current = records.get(id);
    if (current) {
      const matches = current.type === 'expense' && entry.type === 'expense'
        ? equivalent(current, entry) : sameValue(current, entry);
      if (!matches) throw new Error('同一记录内容不同，请核对 ' + id);
      skipped.push(id);
      continue;
    }
    if ([...referencedMembers([entry])].some(person => removedMembers.has(person))) {
      throw new Error('新增记录引用已删除成员 ' + id);
    }
    if (entry.type === 'expense') {
      if (entry.budget) {
        // A released prepaid slot also has a nonzero version. A stale copy
        // cannot reclaim it with a new expense ID.
        if (prepaid.get(entry.budget) !== 0) throw new Error('预付项目缺失或已使用 ' + entry.budget);
        prepaid.set(entry.budget, 1);
      }
      history.set(id, [entry]);
    }
    const key = signature(entry);
    if (similar.has(key)) possibleDuplicates.push([similar.get(key)!, id]);
    else similar.set(key, id);
    records.set(id, entry);
    versions.set(id, 1);
    added.push(id);
  }

  // Only an untouched empty book may adopt historical defaults. alwaysShow
  // belongs to this installation. No setting participates in revaluing entries.
  const initial = book.revision === 0 && !book.versions.size && target.members.length === 1 &&
    !target.deletedMembers?.length && !target.settings.updatedAt && !Object.keys(target.settings.fx).length;
  const { alwaysShow, ...defaults } = source.settings;
  const settings = initial ? { ...defaults, ...(target.settings.alwaysShow === undefined
    ? {} : { alwaysShow: target.settings.alwaysShow }) } : target.settings;
  const ledger = checkedBaseline({
    ...target, schema: target.schema === 2 ? 2 : source.schema, settings,
    members: mapped.members, entries: [...records.values()], deleted: [...deleted],
    ...(mapped.deletedMembers.length ? { deletedMembers: mapped.deletedMembers } : {}),
  }, book.scope.trip);
  const changed = !sameValue(target, ledger);
  const next = changed ? { ...book, revision: book.revision + 1, ledger, versions, prepaid, history } : book;
  const preview = {
    ...identity, basis: book.revision, result: ledgerDigest(ledger), added, skipped, possibleDuplicates,
    mapping: mapped.mapping, deleted: ledger.deleted, deletedMembers: ledger.deletedMembers ?? [],
    settings: { split: settings.split, fx: { ...settings.fx } },
    keptDefaults: !initial && (settings.split !== defaults.split || !sameValue(settings.fx, defaults.fx)),
    totals: historyTotals(ledger),
  };
  return { next, preview };
}

export type HistoryPreview = ReturnType<typeof calculate>['preview'];
export type HistoryReceipt = ReturnType<typeof identify> & { revision: number };

export function previewHistory(book: Book, batch: HistoryBatch) {
  return calculate(book, batch).preview;
}

// Recompute from the frozen input, never accept a client-provided merged book.
// An acknowledged batch remains acknowledged even if later expense edits or
// deletions have invalidated the old preview.
export function commitHistory(book: Book, batch: HistoryBatch, preview: HistoryPreview, prior?: HistoryReceipt) {
  const identity = identify(book, batch);
  if (prior) {
    if (prior.source !== identity.source || prior.through !== identity.through ||
        !Number.isSafeInteger(prior.revision) || prior.revision < 0 || prior.revision > book.revision) {
      throw new Error('历史副本回执不匹配');
    }
    if (prior.digest !== identity.digest) throw new Error('同一批次的历史副本或映射已变化');
    return { book, receipt: prior };
  }
  if (preview.basis !== book.revision) throw new Error('账本版本已变化，请重新预览');
  const calculated = calculate(book, batch);
  if (!sameValue(calculated.preview, preview)) throw new Error('副本或预览已变化，请重新核对');
  return { book: calculated.next, receipt: { ...identity, revision: calculated.next.revision } };
}
