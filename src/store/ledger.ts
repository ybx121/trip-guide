import { monotonicFactory } from 'ulid';
import { authSandbox } from '../auth/runtime';
import type { Trip } from '../content/schema';
import {
  balances, emptyLedger, expenseHome, me, referencedMembers, suggestTransfers,
  type Expense, type Ledger, type Member, type Transfer,
} from '../ledger/model';
import { changeLocalTrip, localEvents, mergeLocalInput, readLocalTrip } from './local';
import { sameValue, validateLedger } from './local-ledger';

const ulid = monotonicFactory();
export const newExpenseId = () => 'e_' + ulid();
export const newMemberId = () => 'm_' + ulid();
const now = () => new Date().toISOString();
export const ledgerEvents = localEvents;

export const readLedger = async (trip: Trip) => (await readLocalTrip(trip)).ledger;

export async function updateLedger(trip: Trip, mutate: (current: Ledger) => Ledger) {
  const { ledger } = await changeLocalTrip(trip, 'edit', view => ({
    ...view, ledger: validateLedger(mutate(structuredClone(view.ledger)), trip.id),
  }));
  return ledger;
}

export function saveExpense(trip: Trip, expense: Expense, original?: Expense) {
  expenseHome(expense);
  return updateLedger(trip, current => {
    const previous = current.entries.find(entry => entry.id === expense.id);
    if (current.deleted.includes(expense.id) || (original ? !sameValue(previous, original) : !!previous)) {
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
    if (!sameValue(previous, entry)) throw new Error('这笔记录已更改，请刷新后再试');
    return { ...current, entries: current.entries.filter(value => value.id !== entry.id), deleted: [...current.deleted, entry.id] };
  });
}

export function saveSettings(trip: Trip, change: (settings: Ledger['settings']) => Ledger['settings']) {
  return updateLedger(trip, current => {
    const settings = change(current.settings);
    return sameValue(settings, current.settings) ? current : { ...current, settings: { ...settings, updatedAt: now() } };
  });
}

export function saveMember(trip: Trip, member: Member, original?: Member) {
  return updateLedger(trip, current => {
    if (current.deletedMembers?.includes(member.id)) throw new Error('该成员已被删除');
    if (original && !sameValue(current.members.find(item => item.id === member.id), original)) {
      throw new Error('该成员已在另一页面更改，请重新打开');
    }
    return { ...current, members: [...current.members.filter(item => item.id !== member.id), { ...member, updatedAt: now() }] };
  });
}

export function removeMember(trip: Trip, member: Member) {
  return updateLedger(trip, current => {
    if (!sameValue(current.members.find(item => item.id === member.id), member)) {
      throw new Error('该成员已在另一页面更改，请重新打开');
    }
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

export async function importLedger(trip: Trip, input: unknown) {
  if (authSandbox) throw new Error('测试环境仅使用合成资料，旅行文件导入已关闭。');
  const ledger = validateLedger(input, trip.id);
  const result = await changeLocalTrip(trip, 'import', view => mergeLocalInput(view, emptyLedger(trip), { ledger }));
  return result.ledger;
}
