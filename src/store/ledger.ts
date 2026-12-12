import { createStore, get, update } from 'idb-keyval';
import { monotonicFactory } from 'ulid';
import type { Trip } from '../content/schema';
import {
  balances, emptyLedger, expenseHome, mergeLedger, me, parseLedger, referencedMembers, suggestTransfers,
  type Expense, type Ledger, type Member, type Transfer,
} from '../ledger/model';

const database = createStore('trip-guide-ledger', 'ledger');
const ulid = monotonicFactory();
export const newExpenseId = () => 'e_' + ulid();
export const newMemberId = () => 'm_' + ulid();
const now = () => new Date().toISOString();
const pending = new Set<Promise<void>>();
export const ledgerEvents = new EventTarget();

export const readLedger = async (trip: Trip) => await get<Ledger>(trip.id, database) ?? emptyLedger(trip);

export function updateLedger(trip: Trip, mutate: (current: Ledger) => Ledger) {
  let result = emptyLedger(trip);
  const writing = update<Ledger>(trip.id, saved => {
    result = mutate(saved ?? emptyLedger(trip));
    balances(result);
    return result;
  }, database);
  pending.add(writing);
  return writing.then(() => {
    ledgerEvents.dispatchEvent(new CustomEvent('change', { detail: trip.id }));
    return result;
  }).finally(() => pending.delete(writing));
}

export async function flushLedger() {
  return (await Promise.allSettled(pending)).every(result => result.status === 'fulfilled');
}

export function saveExpense(trip: Trip, expense: Expense, original?: Expense) {
  expenseHome(expense);
  return updateLedger(trip, current => {
    const previous = current.entries.find(entry => entry.id === expense.id);
    if (current.deleted.includes(expense.id) || (original ? JSON.stringify(previous) !== JSON.stringify(original) : !!previous)) {
      throw new Error('这笔记录已在另一页面更改，请重新打开');
    }
    if (expense.budget && current.entries.some(entry => entry.type === 'expense' &&
      entry.budget === expense.budget && entry.id !== expense.id)) throw new Error('该预付项目已记入账本');
    const members = new Set(current.members.map(member => member.id));
    if ([expense.payer, ...expense.participants].some(id => !members.has(id))) {
      throw new Error('参与成员已更改，请重新打开');
    }
    const updatedAt = new Date(Math.max(Date.now(), Date.parse(original?.updatedAt ?? expense.ts) + 1)).toISOString();
    return { ...current, entries: [...current.entries.filter(entry => entry.id !== expense.id), { ...expense, updatedAt }] };
  });
}

export function removeEntry(trip: Trip, entry: Ledger['entries'][number]) {
  return updateLedger(trip, current => {
    const previous = current.entries.find(value => value.id === entry.id);
    if (!previous || JSON.stringify(previous) !== JSON.stringify(entry)) throw new Error('这笔记录已更改，请刷新后再试');
    return { ...current, entries: current.entries.filter(value => value.id !== entry.id), deleted: [...current.deleted, entry.id] };
  });
}

export function saveSettings(trip: Trip, change: (settings: Ledger['settings']) => Ledger['settings']) {
  return updateLedger(trip, current => ({
    ...current, settings: { ...change(current.settings), updatedAt: now() },
  }));
}

export function saveMember(trip: Trip, member: Member) {
  return updateLedger(trip, current => {
    if (current.deletedMembers?.includes(member.id)) throw new Error('该成员已被删除');
    return { ...current, members: [...current.members.filter(item => item.id !== member.id), { ...member, updatedAt: now() }] };
  });
}

export function removeMember(trip: Trip, member: Member) {
  return updateLedger(trip, current => {
    if (member.id === me || referencedMembers(current.entries).has(member.id)) {
      throw new Error('该成员仍关联记录，可以归档');
    }
    return { ...current, members: current.members.filter(item => item.id !== member.id),
      deletedMembers: [...new Set([...current.deletedMembers ?? [], member.id])] };
  });
}

export function recordSettlement(trip: Trip, suggestion: Transfer) {
  return updateLedger(trip, current => {
    if (!current.settings.split || !suggestTransfers(balances(current)).some(value =>
      value.from === suggestion.from && value.to === suggestion.to && value.amount === suggestion.amount)) {
      throw new Error('建议转账已变化，请查看最新结算');
    }
    return { ...current, entries: [...current.entries, {
      ...suggestion, id: newExpenseId(), type: 'settlement', ts: now(), currency: 'CNY', fx: 1,
    }] };
  });
}

export function importLedger(trip: Trip, input: unknown) {
  const incoming = parseLedger(input, trip.id);
  return updateLedger(trip, current => mergeLedger(current, incoming));
}
