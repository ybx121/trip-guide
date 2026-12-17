import { z } from 'zod/mini';
import { categories, isCurrency } from '../content/finance-options';
import type { Trip } from '../content/schema';
import { convertMinor } from './money';

export const paymentNames = { cash: '现金', card: '信用卡', transit: '交通卡', mobile: '移动支付', other: '其他' };
export const memberColors = ['orange', 'teal', 'blue', 'purple', 'red', 'green', 'pink', 'slate'] as const;
export const me = 'm_me';
const timestamp = z.iso.datetime({ offset: true });
const id = z.string().check(z.regex(/^[a-zA-Z0-9_#-]{1,200}$/));
const currency = z.string().check(z.refine(isCurrency));
const rate = z.number().check(z.positive());
const memberSchema = z.object({
  id, name: z.string().check(z.trim(), z.minLength(1), z.maxLength(40)), color: z.enum(memberColors),
  me: z.optional(z.literal(true)), archived: z.optional(z.boolean()), updatedAt: z.optional(timestamp),
});
const expenseSchema = z.object({
  id, ts: timestamp, type: z.literal('expense'), day: z.optional(id),
  amount: z.int().check(z.gte(0)), hundredths: z.optional(z.int().check(z.gte(1), z.lte(99))),
  currency, fx: rate, cat: z.enum(categories), method: z.enum(paymentNamesKeys()),
  note: z.optional(z.string().check(z.maxLength(500))), anchor: z.optional(id), budget: z.optional(id),
  payer: id, participants: z.array(id).check(z.minLength(1)), updatedAt: timestamp,
});
const settlementSchema = z.object({
  id, ts: timestamp, type: z.literal('settlement'), amount: z.int().check(z.positive()), currency: z.literal('CNY'), fx: z.literal(1),
  from: id, to: id,
});
const settingsSchema = z.object({
  split: z.boolean(), fx: z.record(z.string().check(z.regex(/^[A-Z]{3}_[A-Z]{3}$/)), rate),
  alwaysShow: z.optional(z.boolean()), updatedAt: z.optional(timestamp),
});
const ledgerSchema = z.object({
  schema: z.literal([1, 2]), trip: id, settings: settingsSchema, members: z.array(memberSchema),
  entries: z.array(z.discriminatedUnion('type', [expenseSchema, settlementSchema])),
  deleted: z.array(id), deletedMembers: z.optional(z.array(id)),
});

function paymentNamesKeys() {
  return Object.keys(paymentNames) as (keyof typeof paymentNames)[];
}

export type Member = z.infer<typeof memberSchema>;
export type Expense = z.infer<typeof expenseSchema>;
export type Settlement = z.infer<typeof settlementSchema>;
export type Ledger = z.infer<typeof ledgerSchema>;

export function emptyLedger(trip: Trip): Ledger {
  return {
    schema: 1, trip: trip.id, settings: { split: trip.ledger?.split ?? false, fx: {} },
    members: [{ id: me, name: '我', color: 'orange', me: true }], entries: [], deleted: [],
  };
}

export function parseLedger(value: unknown, trip: string): Ledger {
  const data = ledgerSchema.parse(value);
  if (data.trip !== trip) throw new Error('此备份属于其他旅行');
  for (const [records, label] of [[data.members, '成员'], [data.entries, '记录']] as const) {
    if (new Set(records.map(record => record.id)).size !== records.length) throw new Error(`备份中有重复的${label} ID`);
  }
  const owner = data.members.find(member => member.id === me);
  if (!owner?.me || owner.archived || data.members.some(member => member.id !== me && member.me)) {
    throw new Error('备份缺少有效的「我」成员');
  }
  for (const entry of data.entries) {
    if (entry.type === 'settlement') {
      if (entry.from === entry.to) throw new Error('转账双方需要是不同成员');
    } else {
      if (!entry.amount && !entry.hundredths) throw new Error('支出金额必须大于零');
      // Older clients must reject a fractional ledger instead of silently stripping hundredths.
      if (entry.hundredths) data.schema = 2;
      if (new Set(entry.participants).size !== entry.participants.length) throw new Error('参与人不可重复');
      if (entry.currency === 'CNY' && entry.fx !== 1) throw new Error('CNY 的汇率应为 1');
      expenseHome(entry);
    }
  }
  return data;
}

export function expenseHome(entry: Pick<Expense, 'amount' | 'hundredths' | 'currency' | 'fx'>) {
  return convertMinor(entry.amount, entry.currency, 'CNY', entry.fx, entry.hundredths);
}

export function referencedMembers(entries: Ledger['entries']) {
  return new Set(entries.flatMap(entry => entry.type === 'expense' ? [entry.payer, ...entry.participants] : [entry.from, entry.to]));
}

function latest<T>(a: T, b: T, stamp: (item: T) => string | undefined) {
  const time = (item: T) => Date.parse(stamp(item) ?? '') || 0;
  if (time(a) !== time(b)) return time(a) > time(b) ? a : b;
  return JSON.stringify(a) >= JSON.stringify(b) ? a : b;
}

function union<T extends { id: string }>(first: T[], second: T[], stamp: (item: T) => string | undefined) {
  const records = new Map(first.map(item => [item.id, item]));
  for (const item of second) {
    const previous = records.get(item.id);
    records.set(item.id, previous ? latest(previous, item, stamp) : item);
  }
  return [...records.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function mergeLedger(first: Ledger, second: Ledger): Ledger {
  if (first.trip !== second.trip) throw new Error('不能合并不同旅行的账本');
  const deleted = new Set([...first.deleted, ...second.deleted]);
  const entries = union(first.entries, second.entries, entry => entry.type === 'expense' ? entry.updatedAt : entry.ts)
    .filter(entry => !deleted.has(entry.id));
  const used = referencedMembers(entries);
  const deletedMembers = new Set([...first.deletedMembers ?? [], ...second.deletedMembers ?? []].filter(id => id !== me));
  const members = union(first.members, second.members, member => member.updatedAt)
    .flatMap(member => deletedMembers.has(member.id) ? used.has(member.id) ? [{ ...member, archived: true }] : [] : [member]);
  const known = new Set(members.map(member => member.id));
  if ([...used].some(id => !known.has(id))) throw new Error('备份中的记录引用了缺失的成员');
  const settings = !first.settings.updatedAt && !second.settings.updatedAt ? second.settings
    : latest(first.settings, second.settings, value => value.updatedAt);
  return { ...first, schema: second.schema === 2 ? 2 : first.schema, settings, members, entries,
    deleted: [...deleted].sort(), deletedMembers: [...deletedMembers].sort() };
}

export type Transfer = { from: string; to: string; amount: number };
export type Balance = { member: Member; paid: number; share: number; personal: number; balance: number };

export function balances(ledger: Ledger): Balance[] {
  const rows = new Map(ledger.members.map(member => [member.id, { member, paid: 0, share: 0, personal: 0, balance: 0 }]));
  const transfers: Settlement[] = [];
  for (const entry of ledger.entries) {
    if (entry.type === 'settlement') { transfers.push(entry); continue; }
    const total = expenseHome(entry);
    const payer = rows.get(entry.payer)!;
    payer.paid += total;
    if (entry.participants.length === 1 && entry.participants[0] === entry.payer) payer.personal += total;
    const share = Math.floor(total / entry.participants.length);
    for (const id of entry.participants) rows.get(id)!.share += share;
    payer.share += total % entry.participants.length;
  }
  for (const row of rows.values()) row.balance = row.paid - row.share;
  for (const { from, to, amount } of transfers) {
    rows.get(from)!.balance += amount;
    rows.get(to)!.balance -= amount;
  }
  if ([...rows.values()].some(row => ![row.paid, row.share, row.balance].every(Number.isSafeInteger))) {
    throw new Error('账本总额超过计算范围');
  }
  return [...rows.values()];
}

export function suggestTransfers(rows: Balance[], compareIds = (a: string, b: string) => a.localeCompare(b)): Transfer[] {
  const debtors = rows.filter(row => row.balance < 0).map(row => ({ id: row.member.id, remaining: -row.balance }));
  const creditors = rows.filter(row => row.balance > 0).map(row => ({ id: row.member.id, remaining: row.balance }));
  const largest = (a: { remaining: number; id: string }, b: typeof a) => b.remaining - a.remaining || compareIds(a.id, b.id);
  const transfers: Transfer[] = [];
  while (debtors.length && creditors.length) {
    const debtor = debtors.sort(largest)[0];
    const creditor = creditors.sort(largest)[0];
    const amount = Math.min(debtor.remaining, creditor.remaining);
    transfers.push({ from: debtor.id, to: creditor.id, amount });
    debtor.remaining -= amount;
    creditor.remaining -= amount;
    if (!debtor.remaining) debtors.shift();
    if (!creditor.remaining) creditors.shift();
  }
  return transfers;
}
