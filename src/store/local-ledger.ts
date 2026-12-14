import { balances, expenseHome, me, parseLedger, referencedMembers, type Ledger } from '../ledger/model';

export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      : item) ?? '';
}

export const sameValue = (a: unknown, b: unknown) => a === b || canonical(a) === canonical(b);

export function validateLedger(input: unknown, trip: string): Ledger {
  const data = parseLedger(input, trip);
  const entries = new Set(data.entries.map(entry => entry.id));
  const members = new Set(data.members.map(member => member.id));
  if (data.deleted.some(id => entries.has(id)) || data.deletedMembers?.includes(me)) {
    throw new Error('账本中的有效记录与删除标记冲突');
  }
  if ([...referencedMembers(data.entries)].some(id => !members.has(id))) {
    throw new Error('账本记录引用了缺失的成员');
  }
  // Check the trip-wide expense total separately from the per-member AA totals.
  let total = 0;
  for (const entry of data.entries) {
    if (entry.type === 'expense') total += expenseHome(entry);
    if (!Number.isSafeInteger(total)) throw new Error('账本总额超过计算范围');
  }
  balances(data);
  return data;
}

export function mergeLocalLedger(current: Ledger, incoming: Ledger, defaults: Ledger, previous?: Ledger) {
  const conflicts = new Set<string>();
  const take = <T>(key: string, local: T, next: T, base: T, initial: T): T => {
    if (sameValue(local, next) || previous && sameValue(next, base)) return local;
    if (sameValue(local, previous ? base : initial)) return next;
    conflicts.add(key);
    return local;
  };
  const union = <T extends { id: string }>(key: string, local: T[], next: T[], base: T[], initial: T[] = []) => {
    const records = new Map(local.map(item => [item.id, item]));
    const before = new Map(base.map(item => [item.id, item]));
    const first = new Map(initial.map(item => [item.id, item]));
    for (const item of next) {
      const value = take(key + ' ' + item.id, records.get(item.id), item, before.get(item.id), first.get(item.id));
      if (value) records.set(item.id, value);
    }
    return [...records.values()];
  };

  const tombstones = <T extends { id: string }>(key: string, saved: string[], next: string[], live: T[], base: T[]) => {
    const current = new Map(live.map(item => [item.id, item]));
    const before = new Map(base.map(item => [item.id, item]));
    const result = new Set(saved);
    for (const id of next) {
      if (result.has(id)) continue;
      if (!current.has(id) || sameValue(current.get(id), before.get(id))) result.add(id);
      else conflicts.add(key + ' ' + id);
    }
    return [...result];
  };
  const deleted = tombstones('删除记录', current.deleted, incoming.deleted, current.entries, previous?.entries ?? []);
  const deletedMembers = tombstones('删除成员', current.deletedMembers ?? [], incoming.deletedMembers ?? [],
    current.members, previous?.members ?? []);
  const removed = new Set(deleted);
  const removedMembers = new Set(deletedMembers);
  const base = previous ?? defaults;
  const incomingEntries = incoming.entries.filter(entry => !removed.has(entry.id));
  const oldEntries = new Map(previous?.entries.map(entry => [entry.id, entry]));
  for (const entry of incoming.entries) {
    if (current.deleted.includes(entry.id) && previous && !sameValue(entry, oldEntries.get(entry.id))) {
      conflicts.add('已删除记录 ' + entry.id);
    }
  }
  const entries = union('记录', current.entries.filter(entry => !removed.has(entry.id)), incomingEntries, previous?.entries ?? []);
  const prepaid = new Map<string, Set<string>>();
  for (const entry of current.entries) {
    if (entry.type !== 'expense' || !entry.budget || removed.has(entry.id)) continue;
    if (!prepaid.has(entry.budget)) prepaid.set(entry.budget, new Set());
    prepaid.get(entry.budget)!.add(entry.id);
  }
  const acceptedEntries = entries.filter(entry => {
    if (entry.type !== 'expense' || !entry.budget) return true;
    const linked = prepaid.get(entry.budget);
    if (linked?.size && !linked.has(entry.id)) {
      conflicts.add('预付 ' + entry.budget);
      return false;
    }
    if (!linked) prepaid.set(entry.budget, new Set([entry.id]));
    return true;
  });
  const used = referencedMembers(acceptedEntries);
  const members = union('成员', current.members, incoming.members, previous?.members ?? [], defaults.members)
    .flatMap(member => removedMembers.has(member.id) ? used.has(member.id) ? [{ ...member, archived: true }] : [] : [member]);
  const local = current.settings, next = incoming.settings;
  const fx = { ...local.fx };
  for (const pair of new Set([...Object.keys(next.fx), ...Object.keys(previous?.settings.fx ?? {})])) {
    const rate = take('汇率 ' + pair, local.fx[pair], next.fx[pair], base.settings.fx[pair], defaults.settings.fx[pair]);
    if (rate === undefined) delete fx[pair];
    else fx[pair] = rate;
  }
  const settings = {
    ...local, fx,
    split: previous || next.updatedAt || next.split !== defaults.settings.split
      ? take('多人分账', local.split, next.split, base.settings.split, defaults.settings.split) : local.split,
    alwaysShow: previous || next.alwaysShow !== undefined
      ? take('快捷记账', local.alwaysShow, next.alwaysShow, base.settings.alwaysShow, defaults.settings.alwaysShow) : local.alwaysShow,
  };
  if (!sameValue(settings, local) && next.updatedAt) settings.updatedAt = next.updatedAt;

  return {
    ledger: { ...current, settings, members, entries: acceptedEntries, deleted,
      ...(deletedMembers.length || current.deletedMembers || incoming.deletedMembers ? { deletedMembers } : {}) },
    conflicts: [...conflicts],
  };
}

export function ledgerRecords(ledger: Ledger) {
  const records = new Map<string, unknown>([
    ['ledger/settings/split', ledger.settings.split],
    ['ledger/settings/alwaysShow', ledger.settings.alwaysShow],
    ['ledger/settings/updatedAt', ledger.settings.updatedAt],
  ]);
  for (const [pair, rate] of Object.entries(ledger.settings.fx)) records.set('ledger/rate/' + pair, rate);
  for (const [kind, items, deleted] of [
    ['entry', ledger.entries, ledger.deleted],
    ['member', ledger.members, ledger.deletedMembers ?? []],
  ] as const) {
    for (const item of items) records.set(`ledger/${kind}/${item.id}`, { value: item, deleted: false });
    for (const id of deleted) {
      records.set(`ledger/${kind}/${id}`, { value: items.find(item => item.id === id), deleted: true });
    }
  }
  return records;
}
