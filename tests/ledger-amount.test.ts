import { expect, it } from 'vitest';
import { balances, expenseHome, me, suggestTransfers } from '../src/ledger/model';
import { costTotal, summarize } from '../src/ledger/summary';
import { checkedBaseline, packExpense, unpackExpense } from '../src/sync/ledger/amount';
import { expense, ledger, trip } from '../scripts/support/ledger-fixtures';

it.each([
  ['CNY', 1205, undefined, 1, '1205', 1205],
  ['KRW', 48000, undefined, .0052, '4800000', 24960],
  ['KRW', 11111, 5, .0052, '1111105', 5778],
  ['JPY', 0, 50, .01, '50', 1],
  ['JPY', 0, 5, .0052, '5', 0],
  ['JPY', 5, undefined, .005, '500', 3],
  ['KRW', Number.MAX_SAFE_INTEGER, 99, 1e-7, '900719925474099199', 90071992547],
  ['CNY', Number.MAX_SAFE_INTEGER, undefined, 1, '9007199254740991', Number.MAX_SAFE_INTEGER],
] as const)('按原币保留 %s 的 %i 和小数部分 %s', (currency, amount, hundredths, fx, units, fen) => {
  const input = expense('one', { currency, amount, ...(hundredths ? { hundredths } : {}), fx });
  const packed = packExpense(input);
  expect(packed).toMatchObject({ units, scale: 2, fxToCny: fx === 1e-7 ? '0.0000001' : String(fx) });
  expect(packed).not.toHaveProperty('amount');
  expect(packed).not.toHaveProperty('fx');
  const restored = unpackExpense(JSON.parse(JSON.stringify(packed)));
  expect(restored).toEqual(input);
  expect(expenseHome(restored)).toBe(fen);
});

it('用独立整数算式覆盖所有百分位，先逐笔舍入再合计', () => {
  for (const currency of ['KRW', 'JPY']) {
    for (const rate of [1, 50, 52, 500, 9999]) {
      for (let fraction = 0; fraction < 100; fraction++) {
        const input = expense('matrix', { amount: 123, currency, fx: rate / 10000,
          ...(fraction ? { hundredths: fraction } : {}) });
        const restored = unpackExpense(packExpense(input));
        expect(expenseHome(restored)).toBe(Math.floor(((12300 + fraction) * rate + 5000) / 10000));
      }
    }
  }
  const half = { currency: 'JPY', amount: 0, hundredths: 50, fx: .01 };
  const data = checkedBaseline(ledger([expense('a', half), expense('b', half)]), trip.id);
  expect(costTotal(summarize(trip, undefined, data).actual)).toBe(2);
});

it('非法金额、超出范围和不能无损读取的十进制汇率不得截断', () => {
  const packed = packExpense(expense('x', { currency: 'KRW', amount: 1, fx: .0052 }));
  for (const change of [{ scale: 0 }, { units: 1 }, { units: '0' }, { units: '01' }, { units: '1.2' },
    { units: '-3' }, { units: '1'.repeat(19) }, { fxToCny: '1.00000000000000001' },
    { fxToCny: '1e-2' }, { fxToCny: '0' }, { fxToCny: '-1' }, { fxToCny: '9'.repeat(351) },
    { currency: 'CNY' }, { currency: 'USD' }, { amount: 3 }, { hundredths: 1 }]) {
    expect(() => unpackExpense({ ...packed, ...change } as typeof packed)).toThrow();
  }
  for (const change of [{ amount: 0 }, { amount: -1 }, { amount: .1 }, { amount: 2 ** 53 },
    { hundredths: 1 }, { currency: 'JPY', hundredths: 100 }, { currency: 'JPY', fx: Infinity },
    { currency: 'KRW', amount: Number.MAX_SAFE_INTEGER, fx: 2 }]) {
    expect(() => packExpense(expense('bad', change))).toThrow();
  }
  expect(() => checkedBaseline(ledger([expense('a', { amount: Number.MAX_SAFE_INTEGER }),
    expense('b', { amount: 1 })]), trip.id)).toThrow(/范围/);
});

it('格式 1、2 的历史资料保留原额、删除标记、成员和结清记录，默认汇率变化不重算旧账', () => {
  const old = ledger([expense('old', { amount: 48000, currency: 'KRW', fx: .0052 })]);
  old.deleted = ['gone'];
  old.deletedMembers = ['m_old'];
  old.members[1].archived = true;
  old.settings.fx = { KRW_CNY: .007 };
  old.entries.push({ type: 'settlement', id: 'paid', ts: old.entries[0].ts,
    from: 'm_b', to: me, amount: 100, currency: 'CNY', fx: 1 });
  const before = structuredClone(old);
  const restored = checkedBaseline(old, trip.id);
  expect(restored).toEqual(before);
  expect(old).toEqual(before);
  expect(balances(restored).map(r => r.balance)).toEqual([24860, -12380, -12480]);
  const next = expense('new', { amount: 11111, hundredths: 5, currency: 'KRW', fx: .0052 });
  restored.entries.push(next);
  const upgraded = checkedBaseline(restored, trip.id);
  expect(upgraded).toEqual({ ...before, schema: 2, entries: [...before.entries, next] });
  expect(costTotal(summarize(trip, undefined, upgraded).actual)).toBe(30738);
  expect(checkedBaseline(upgraded, trip.id)).toEqual(upgraded);
  expect(() => checkedBaseline(upgraded, 'other-trip')).toThrow();
});

it('逐人核对代垫尾差、个人支出、转账方向、建议与关闭 AA 后的历史记录', () => {
  const input = ledger([expense('shared'), expense('own', { amount: 200, participants: [me] })]);
  const rows = balances(checkedBaseline(input, trip.id));
  expect(rows.map(r => [r.paid, r.share, r.personal, r.balance])).toEqual([
    [301, 201, 200, 100], [0, 50, 0, -50], [0, 50, 0, -50],
  ]);
  const transfers = suggestTransfers(rows);
  expect(transfers).toEqual([{ from: 'm_b', to: me, amount: 50 }, { from: 'm_c', to: me, amount: 50 }]);
  for (const [index, transfer] of transfers.entries()) {
    input.entries.push({ type: 'settlement', id: 'paid' + index, ts: input.entries[0].ts,
      currency: 'CNY', fx: 1, ...transfer });
    const data = checkedBaseline(input, trip.id);
    expect(balances(data).map(r => r.balance)).toEqual(index ? [0, 0, 0] : [50, 0, -50]);
    expect(costTotal(summarize(trip, undefined, data).actual)).toBe(301);
  }
  input.settings.split = false;
  expect(checkedBaseline(input, trip.id)).toEqual(input);
});

it('三人均摊时由付款人承担两分尾差，参与人去重与引用完整性必须通过校验', () => {
  const value = expense('dinner', { amount: 10000, hundredths: 99, currency: 'KRW', fx: .0052,
    participants: [me, 'm_b', 'm_c'] });
  const data = checkedBaseline(ledger([value]), trip.id);
  expect(balances(data).map(r => r.share)).toEqual([1735, 1733, 1733]);
  for (const participants of [[], [me, me], ['missing']]) {
    expect(() => checkedBaseline(ledger([{ ...value, participants }]), trip.id)).toThrow();
  }
});

it('历史结清的中间余额溢出时，即使后面反向转账抵消也不允许静默丢分', () => {
  const history = ledger();
  for (const [i, amount] of [Number.MAX_SAFE_INTEGER, 2, -Number.MAX_SAFE_INTEGER].entries()) {
    history.entries.push({ type: 'settlement', id: 'transfer' + i, ts: '2026-12-18T00:00:00Z',
      from: amount > 0 ? me : 'm_b', to: amount > 0 ? 'm_b' : me, amount: Math.abs(amount), currency: 'CNY', fx: 1 });
  }
  expect(() => checkedBaseline(history, trip.id)).toThrow(/范围/);
});
