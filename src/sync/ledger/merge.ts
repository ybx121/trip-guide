import type { Expense } from '../../ledger/model';
import { sameValue } from '../../store/local-ledger';

// A change on either side of the split affects who owes how much. Do not
// combine an amount edit with a different change to the participants.
const groups = [
  ['currency', 'amount', 'hundredths', 'fx', 'payer', 'participants'],
  ['day', 'anchor'], ['cat'], ['method'], ['note'], ['ts'],
] as const;

function values(entry: Expense, keys: readonly (keyof Expense)[]) {
  return keys.map(key => key === 'participants' ? [...entry.participants].sort() : entry[key]);
}

export function equivalent(a: Expense, b: Expense) {
  return a.id === b.id && a.budget === b.budget &&
    groups.every(keys => sameValue(values(a, keys), values(b, keys)));
}

// The stored original defines intent, including clearing an optional field.
// Device timestamps are metadata, never a tie-breaker.
export function mergeExpense(base: Expense, current: Expense, candidate: Expense, choice?: 'candidate'): Expense | undefined {
  if (base.id !== current.id || base.id !== candidate.id ||
      base.budget !== current.budget || base.budget !== candidate.budget) return;
  const merged = { ...current };
  for (const keys of groups) {
    const original = values(base, keys), saved = values(current, keys), next = values(candidate, keys);
    if (sameValue(original, next) || sameValue(saved, next)) continue;
    if (!sameValue(original, saved) && choice !== 'candidate') return;
    for (const key of keys) {
      if (candidate[key] === undefined) Reflect.deleteProperty(merged, key);
      else Reflect.set(merged, key, candidate[key]);
    }
    merged.updatedAt = candidate.updatedAt;
  }
  return merged;
}
