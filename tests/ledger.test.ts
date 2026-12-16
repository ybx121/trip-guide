import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { budgetSchema, tripSchema } from '../src/content/schema';
import { balances, emptyLedger, expenseHome, me, mergeLedger, parseLedger, suggestTransfers, type Expense } from '../src/ledger/model';
import { convertMinor, expenseAmount, expenseDigits, majorAmount, minorMoney, toMinor } from '../src/ledger/money';
import { costTotal, summarize } from '../src/ledger/summary';
import { parseRoute, printRoute, tripSettingsRoute } from '../src/router';
import { importLedger, readLedger, recordSettlement, removeEntry, removeMember, saveExpense, saveMember, saveSettings } from '../src/store/ledger';
import { ledgerCsv } from '../src/store/ledger-backup';

const trip = tripSchema.parse({
  id: 'ledger-tests', name: '测试旅行', locale: 'ko', currency: 'KRW', fx: { KRW_CNY: 0.0052 }, ledger: { split: true },
});
const first = 'm_first';
const second = 'm_second';
const localLedger = () => {
  const ledger = emptyLedger(trip);
  ledger.members.push({ id: first, name: '小王', color: 'teal' }, { id: second, name: '小李', color: 'blue' });
  return ledger;
};
const expense = (fields: Partial<Expense> = {}): Expense => ({
  id: 'e_first', ts: '2026-12-12T09:00:00+08:00', type: 'expense', amount: 101, currency: 'CNY', fx: 1,
  payer: me, participants: [me, first, second], cat: 'food', method: 'card', updatedAt: '2026-12-12T01:00:00Z',
  ...fields,
});

it('用整数分和当时的汇率换算，按币种精度四舍五入', () => {
  expect(toMinor('48000', 'KRW')).toBe(48000);
  expect(toMinor('12.005', 'CNY')).toBe(1201);
  expect(convertMinor(48000, 'KRW', 'CNY', .0052)).toBe(24960);
  expect(convertMinor(5, 'KRW', 'CNY', .005)).toBe(3);
  expect(convertMinor(750, 'CNY', 'CNY', 1)).toBe(750);
  expect(expenseHome(expense({ amount: 48000, currency: 'KRW', fx: .0052 }))).toBe(24960);
  expect(() => convertMinor(100, 'KRW', 'CNY', 0)).toThrow();
});

it.each(['KRW', 'JPY'])('%s 保留两位小数，按原金额和汇率一次舍入到分', currency => {
  expect(expenseDigits(currency)).toBe(2);
  expect(expenseAmount('48000.00', currency)).toEqual({ amount: 48000 });
  expect(expenseAmount('0.05', currency)).toEqual({ amount: 0, hundredths: 5 });
  expect(expenseAmount('1.1', currency)).toEqual({ amount: 1, hundredths: 10 });
  const value = expenseAmount('10000.99', currency);
  expect(value).toEqual({ amount: 10000, hundredths: 99 });
  expect(majorAmount(value.amount, currency, value.hundredths)).toBe('10000.99');
  expect(minorMoney(value.amount, currency, value.hundredths)).toContain('10,000.99');
  const data = localLedger();
  data.entries.push(expense({ ...value, currency, fx: .0052 }));
  expect(expenseHome(data.entries[0])).toBe(5201);
  expect(expenseHome(expense({ ...expenseAmount('0.50', currency), currency, fx: .01 }))).toBe(1);
  expect(costTotal(summarize(trip, undefined, data).actual)).toBe(5201);
  expect(balances(data).map(row => row.share)).toEqual([1735, 1733, 1733]);
  expect(ledgerCsv(data)).toContain(`"10000.99","${currency}","0.0052","52.01"`);
});

it('人民币仍按分存储，拒绝零金额、非法小数和非韩元日元的附加小数', () => {
  expect(expenseAmount('12.05', 'CNY')).toEqual({ amount: 1205 });
  const data = localLedger();
  for (const fields of [{ amount: 0 }, { hundredths: 1 }, { currency: 'KRW', hundredths: 100 },
    { currency: 'JPY', hundredths: -1 }, { currency: 'JPY', hundredths: 1.5 }, { currency: 'KRW', amount: 2.1 }]) {
    expect(() => parseLedger({ ...data, entries: [expense(fields)] }, trip.id)).toThrow();
  }
});

it('付款人承担尾差，排除个人净余额，建议转账在结清后归零', () => {
  const data = localLedger();
  data.entries.push(expense({ participants: [first, second] }), expense({ id: 'e_personal', amount: 200, participants: [me] }));
  const rows = balances(data);
  expect(rows.map(row => [row.member.id, row.paid, row.share, row.balance])).toEqual([
    [me, 301, 201, 100], [first, 0, 50, -50], [second, 0, 50, -50],
  ]);
  expect(rows[0].personal).toBe(200);
  expect(rows.reduce((sum, row) => sum + row.balance, 0)).toBe(0);
  const transfers = suggestTransfers(rows);
  expect(transfers).toHaveLength(data.members.length - 1);
  for (const [index, transfer] of transfers.entries()) {
    data.entries.push({ ...transfer, id: 't_' + index, type: 'settlement', currency: 'CNY', fx: 1, ts: expense().ts });
  }
  expect(balances(data).every(row => row.balance === 0)).toBe(true);
  expect(costTotal(summarize(trip, undefined, data).actual)).toBe(301);
});

it('预付计入实际支出，转换后由同一预算 ID 的实际记录替代', () => {
  const budget = budgetSchema.parse({ currency: 'KRW', items: [
    { id: 'hotel', cat: 'lodging', label: '住宿', amount: 40000, prepaid: true, day: 'day-1' },
    { id: 'bus', cat: 'transport', label: '公交', amount: 5000, day: 'day-1' },
  ] });
  const data = localLedger();
  const before = summarize(trip, budget, data);
  expect(costTotal(before.planned)).toBe(23400);
  expect(costTotal(before.actual)).toBe(20800);
  data.entries.push(expense({ amount: 20100, budget: 'hotel', cat: 'lodging', day: 'day-1' }));
  const after = summarize(trip, budget, data);
  expect(costTotal(after.actual)).toBe(20100);
  expect(after.prepaid).toEqual([]);
});

it('按修改时间合并记账和成员，保留删除标记，拒绝跨旅行或无效数据', () => {
  const a = localLedger(), b = localLedger();
  a.entries = [expense(), expense({ id: 'old' })];
  b.entries = [expense({ amount: 105, updatedAt: '2026-12-12T10:00:00+08:00' })];
  b.deleted = ['old'];
  b.members[1] = { ...b.members[1], name: '更新名字', updatedAt: '2026-12-12T08:00:00Z' };
  const merged = mergeLedger(a, parseLedger(b, trip.id));
  expect(merged.entries).toHaveLength(1);
  expect(merged.entries[0].amount).toBe(105);
  expect(merged.members.find(member => member.id === first)?.name).toBe('更新名字');
  expect(mergeLedger(merged, a).entries).toEqual(merged.entries);
  expect(() => parseLedger(b, 'other')).toThrow('其他旅行');
  expect(() => parseLedger({ ...b, entries: [expense({ participants: [me, me] })] }, trip.id)).toThrow('参与人');
});

it('事务保留并发支出，软删阻止旧记录恢复，重复结清只保留第一笔', async () => {
  await saveMember(trip, { id: first, color: 'teal', name: '小王' });
  await Promise.all([saveExpense(trip, expense({ participants: [me, first] })),
    saveExpense(trip, expense({ id: 'e_extra', participants: [me] }))]);
  const ledger = await readLedger(trip);
  expect(ledger.entries).toHaveLength(2);
  await expect(removeMember(trip, ledger.members.find(member => member.id === first)!)).rejects.toThrow('归档');
  await saveSettings(trip, settings => ({ ...settings, split: false, fx: { KRW_CNY: .004 } }));
  const paused = await readLedger(trip);
  expect(paused.settings.split).toBe(false);
  expect(paused.entries).toEqual(ledger.entries);
  await saveSettings(trip, settings => ({ ...settings, split: true }));
  const transfer = suggestTransfers(balances(ledger))[0];
  const writes = await Promise.allSettled([recordSettlement(trip, transfer), recordSettlement(trip, transfer)]);
  expect(writes.map(result => result.status)).toEqual(['fulfilled', 'rejected']);
  expect(suggestTransfers(balances(await readLedger(trip)))).toEqual([]);
  await removeEntry(trip, ledger.entries[1]);
  expect((await importLedger(trip, ledger)).entries.some(entry => entry.id === ledger.entries[1].id)).toBe(false);
});

it('CSV 包含人民币列，AA 关闭时隐藏成员列，并转义备注公式', () => {
  const data = localLedger();
  data.entries = [expense({ note: '=1+1' })];
  const csv = ledgerCsv(data);
  expect(csv).toContain('"CNY"');
  expect(csv).toContain('"1.01"');
  expect(csv).toContain('"付款人／转出"');
  expect(csv).toContain('"\'=1+1"');
  data.settings.split = false;
  expect(ledgerCsv(data)).not.toContain('付款人／转出');
});

it('解析账本和打印范围，标准版屏蔽私人附录，章节锚点保持可用', () => {
  expect(parseRoute('#/jeju/ledger?v=split')).toEqual({ trip: 'jeju', ledger: 'split' });
  const hash = printRoute('jeju', { sections: ['day-3', 'day-1'], cover: false, budget: true, split: true, standard: true });
  expect(parseRoute(hash).print).toEqual({ sections: ['day-3', 'day-1'], cover: false, budget: false, split: false, standard: true });
  expect(parseRoute('#/jeju/day-1#d1-morning')).toEqual({ trip: 'jeju', section: 'day-1', anchor: 'd1-morning' });
  expect(parseRoute('#/jeju/print?s=').invalid).toBe(true);
});

it('旅行设置具有独立路由，保留账本设置和同名章节的路由', () => {
  expect(parseRoute(tripSettingsRoute('jeju'))).toEqual({ trip: 'jeju', settings: true });
  expect(parseRoute('#/jeju/ledger?v=settings')).toEqual({ trip: 'jeju', ledger: 'settings' });
  expect(parseRoute('#/jeju/settings')).toMatchObject({ trip: 'jeju', section: 'settings' });
});
