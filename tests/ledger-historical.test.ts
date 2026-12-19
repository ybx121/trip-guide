import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { expense, scope } from '../scripts/support/ledger-fixtures';
import { emptyHistory, historicalCopy, mappedCopy } from '../scripts/support/historical-copies';
import { LedgerLab } from '../scripts/support/ledger-lab';
import { balances, expenseHome, me, type Expense } from '../src/ledger/model';
import { commitHistory, historyTotals, previewHistory, type HistoryBatch } from '../src/sync/ledger/historical';
import { commitOperation, prepare, type Book } from '../src/sync/ledger/replay';

const apply = (book: Book, batch: HistoryBatch) => commitHistory(book, batch, previewHistory(book, batch)).book;
const first = () => apply(emptyHistory(), historicalCopy('pad'));
const combined = () => apply(first(), mappedCopy());
const totals = {
  expenses: 27, settlements: 1, fen: 89864,
  hundredths: { CNY: '3929', KRW: '5111105', JPY: '1211126' },
  net: { m_me: 84876, m_b: -40013, m_c: -44863 },
};

it('20 笔与 10 笔重合 3 笔，预览不写入，消费与转账分别去重，删除标记取并集', () => {
  const pad = historicalCopy('pad'), pc = mappedCopy();
  const before = structuredClone([pad, pc]);
  expect([pad, pc].map(copy => historyTotals(copy.ledger).expenses)).toEqual([20, 10]);
  const head = apply(emptyHistory(), pad);
  const snapshot = structuredClone(head);
  const preview = previewHistory(head, pc);
  expect(head).toEqual(snapshot);
  expect(preview).toMatchObject({ basis: 1, skipped: ['meal', 'hotel', 'rail', 'paid'],
    possibleDuplicates: [['half-a', 'half-b']], keptDefaults: true, totals });
  expect(preview.added).toHaveLength(7);
  const { book } = commitHistory(head, pc, preview);
  expect([pad, pc]).toEqual(before);
  expect(head).toEqual(snapshot);
  expect(book.revision).toBe(2);
  expect(book.ledger.schema).toBe(2);
  expect(book.ledger.deleted).toEqual(['removed', 'removed-pad', 'removed-pc']);
  expect(book.ledger.deletedMembers).toEqual(['m_removed']);
  expect(book.versions.size).toBe(31);
  expect(book.prepaid.get('hotel')).toBe(1);
  expect(book.claims.size).toBe(0);
  expect(new Set(book.ledger.entries.map(e => e.id))).toEqual(new Set([...pad.ledger.entries, ...pc.ledger.entries].map(e => e.id)));
  expect(historyTotals(book.ledger)).toEqual(totals);
});

it('逐笔保留旧汇率，半分各自进位、折零不丢原币，新的默认汇率和界面偏好不改旧账', () => {
  const head = emptyHistory();
  head.ledger.settings.alwaysShow = false;
  const book = apply(apply(head, historicalCopy('pad')), mappedCopy());
  expect(book.ledger.settings).toEqual({ split: true, fx: { KRW_CNY: .006, JPY_CNY: .049 }, alwaysShow: false });
  const foreign = book.ledger.entries.filter(e => e.type === 'expense' && e.currency !== 'CNY') as Expense[];
  expect(foreign.map(e => [e.id, e.fx, expenseHome(e)])).toEqual([
    ['hotel', .005, 20000], ['rail', .046, 4600], ['won', .0052, 5778], ['yen', .05, 55555],
    ['half-a', .05, 1], ['half-b', .05, 1], ['tiny', .05, 0],
  ]);
  book.ledger.settings.fx = { KRW_CNY: .009, JPY_CNY: .1 };
  expect(historyTotals(book.ledger)).toEqual(totals);
});

it('反向合并保留先建立的成员 ID 和设置，付款人、参与人、归档成员及历史转账方向逐人一致', () => {
  const head = apply(emptyHistory(), historicalCopy('pc'));
  const back = apply(head, mappedCopy('pad'));
  expect(back.ledger.settings.split).toBe(false);
  expect(back.ledger.settings.fx).toEqual({ KRW_CNY: .007, JPY_CNY: .051 });
  expect(back.ledger.settings.alwaysShow).toBeUndefined();
  expect(back.ledger.schema).toBe(2);
  expect(back.ledger.entries.find(e => e.id === 'paid')).toMatchObject({ from: 'm_alt_b', to: me, amount: 100 });
  for (const book of [combined(), back]) {
    expect(book.ledger.members[2].archived).toBe(true);
    expect(balances(book.ledger).map(r => [r.member.name, r.paid, r.share, r.personal, r.balance])).toEqual([
      ['我', 84989, 13, 0, 84876], ['乙', 4875, 44988, 200, -40013], ['丙', 0, 44863, 0, -44863],
    ]);
  }
});

it('同名不猜人。显式保留新人时不串账，映射转账的收款人，归档与改名需要确认', () => {
  const head = first();
  const pc = historicalCopy('pc');
  expect(() => previewHistory(head, pc)).toThrow(/确认成员映射 m_alt_b/);
  pc.ledger.entries = [{ type: 'settlement', id: 'other', from: me, to: 'm_alt_b', ts: '2026-12-19T00:00:00Z',
    amount: 55, currency: 'CNY', fx: 1 }];
  pc.mapping = { m_alt_b: 'm_alt_b' };
  const separate = apply(head, pc);
  expect(separate.ledger.members.filter(m => m.name === '乙')).toHaveLength(2);
  expect(historyTotals(separate.ledger).net.m_alt_b).toBe(-55);
  pc.mapping = { m_alt_b: 'm_b' };
  pc.ledger.members[2].archived = false;
  expect(() => apply(head, pc)).toThrow(/确认成员映射 m_c/);
  pc.mapping.m_c = 'm_c';
  pc.ledger.members[0].name = '旧称';
  expect(() => apply(head, pc)).toThrow(/确认成员映射 m_me/);
  pc.mapping.m_me = me;
  const merged = apply(head, pc);
  expect(merged.ledger.members[0].name).toBe('我');
  expect(merged.ledger.entries.at(-1)).toMatchObject({ from: me, to: 'm_b' });
  expect(merged.ledger.members[2].archived).toBe(true);
});

it('已删除但仍被旧消费引用的归档成员随首份基线保留，重复导入不激活，后续关联需核对', () => {
  const pad = historicalCopy('pad');
  pad.ledger.deletedMembers!.push('m_c');
  const saved = apply(emptyHistory(), pad);
  expect(saved.ledger.deletedMembers).toContain('m_c');
  expect(saved.ledger.members[2].archived).toBe(true);
  expect(historyTotals(saved.ledger)).toEqual(historyTotals(first().ledger));
  expect(apply(saved, pad)).toBe(saved);
  pad.ledger.entries.push(expense('late'));
  expect(() => apply(saved, pad)).toThrow(/引用已删除成员/);
  pad.ledger.members[2].archived = false;
  expect(() => apply(emptyHistory(), pad)).toThrow(/成员删除/);
});

it('拒绝替换本人、挤占另一人、指向未知成员、覆盖稳定 ID 以及引用已删除成员', () => {
  const head = first();
  for (const mapping of [{ m_me: 'm_b' }, { m_alt_b: me }, { m_alt_b: 'm_c' },
    { m_alt_b: 'm_missing' }, { m_c: 'm_b' }, { m_missing: 'm_b' }]) {
    const pc = mappedCopy();
    Object.assign(pc.mapping, mapping);
    expect(() => apply(head, pc)).toThrow(/映射/);
  }
  const pc = mappedCopy();
  pc.ledger.members.push({ id: 'm_removed', name: '丁', color: 'red' });
  expect(() => apply(head, pc)).toThrow(/删除/);
});

it('参与人排序和更新时间不影响去重，同 ID 的金额、汇率、分摊、转账变更均整批待核对', () => {
  const head = first();
  const pc = mappedCopy();
  const rail = pc.ledger.entries[2] as Expense;
  rail.participants.reverse();
  rail.updatedAt = '2026-12-20T12:00:00Z';
  expect(historyTotals(apply(head, pc).ledger)).toEqual(totals);
  for (const change of [{ amount: 1001 }, { fx: .0460001 }, { participants: [me] }, { payer: me }]) {
    const changed = structuredClone(pc);
    Object.assign(changed.ledger.entries[2], change);
    expect(() => apply(head, changed)).toThrow(/核对 rail/);
  }
  pc.ledger.entries[3].amount++;
  expect(() => apply(head, pc)).toThrow(/核对 paid/);
  expect(head).toEqual(first());
});

it('存在删除、预付冲突、未知币种、金额越界或孤立引用时不留下前面已校验的明细', () => {
  const head = first();
  for (const entry of [expense('removed-pad'), expense('other', { budget: 'hotel' }),
    expense('unknown', { currency: 'USD' }), expense('invalid', { hundredths: 2 }),
    expense('overflow', { amount: Number.MAX_SAFE_INTEGER - 70000 }), expense('dangling', { payer: 'nobody' })]) {
    const copy = mappedCopy();
    copy.ledger.entries.push({ ...entry, participants: [me] });
    expect(() => apply(head, copy)).toThrow();
  }
  const copy = mappedCopy();
  copy.ledger.deleted.push('pad-3');
  expect(() => apply(head, copy)).toThrow(/删除与现有记录/);
  expect(head).toEqual(first());
});

it('来源、所有者、旅行、代次和实际账本必须对应，不允许跨区重用预览', () => {
  const book = emptyHistory(), batch = historicalCopy('pad');
  const preview = previewHistory(book, batch);
  for (const field of ['owner', 'trip', 'epoch']) {
    const other = { ...batch, scope: { ...scope, [field]: 'other' } };
    expect(() => commitHistory(book, other, preview)).toThrow(/范围/);
  }
  expect(() => previewHistory(book, { ...batch, through: -1 })).toThrow(/序号/);
  expect(() => commitHistory(book, { ...batch, source: 'another' }, preview)).toThrow(/重新核对/);
  batch.ledger.trip = 'other';
  expect(() => previewHistory(book, batch)).toThrow(/旅行/);
});

it('确认时重新校验冻结副本、预览金额和基准版本，不能提交过期预览', () => {
  const head = first(), pc = mappedCopy();
  const preview = previewHistory(head, pc);
  const typed = structuredClone(preview);
  typed.totals.fen++;
  typed.settings.fx.KRW_CNY = .2;
  expect(() => commitHistory(head, pc, typed)).toThrow(/重新核对/);
  const changed = structuredClone(pc);
  changed.ledger.entries.at(-1)!.amount++;
  expect(() => commitHistory(head, changed, preview)).toThrow(/重新核对/);
  const action = prepare(head, { kind: 'create', expense: expense('later') });
  const newer = commitOperation(head, action).book;
  expect(() => commitHistory(newer, pc, preview)).toThrow(/重新预览/);
  const final = apply(newer, pc);
  expect(final.ledger.entries.some(e => e.id === 'later')).toBe(true);
  expect(final.revision).toBe(3);
});

it('提交中断时账本和回执一起回滚，并发重试与重开后重发十次只生效一次', async () => {
  const lab = new LedgerLab(crypto.randomUUID()), batch = mappedCopy();
  await lab.seed(first());
  const preview = await lab.preview(batch);
  const fail = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementationOnce(() => { throw new Error('模拟回执失败'); });
  try { await expect(lab.confirm(batch, preview)).rejects.toThrow(/回执失败/); }
  finally { fail.mockRestore(); }
  expect(await lab.inspect()).toEqual({ book: first(), receipts: 0 });
  const [one, two] = await Promise.all([lab.confirm(batch, preview), lab.confirm(batch, preview)]);
  expect(two).toEqual(one);
  const reopened = new LedgerLab(lab.name);
  for (let i = 0; i < 10; i++) expect(await reopened.confirm(batch, preview)).toEqual(one);
  expect(await lab.inspect()).toEqual({ book: combined(), receipts: 1 });
  const changed = structuredClone(batch);
  changed.ledger.entries.at(-1)!.amount++;
  for (const altered of [changed, { ...batch, mapping: {} }]) {
    await expect(lab.confirm(altered, preview)).rejects.toThrow(/同一批次/);
  }
  const again = { ...batch, source: 'other-installation' };
  const duplicate = await reopened.preview(again);
  expect(duplicate.added).toEqual([]);
  expect((await reopened.confirm(again, duplicate)).book).toEqual(one.book);
  expect(await lab.inspect()).toEqual({ book: combined(), receipts: 2 });
});

it('旧回执不回退后续删除，换批次也不能恢复被删消费或重新占用已释放的预付项目', async () => {
  const lab = new LedgerLab(crypto.randomUUID()), batch = historicalCopy('pad');
  await lab.seed(emptyHistory());
  const preview = await lab.preview(batch);
  const original = await lab.confirm(batch, preview);
  const { book } = await lab.submit(prepare(original.book, { kind: 'delete', id: 'hotel' }));
  expect(await lab.confirm(batch, preview)).toEqual({ book, receipt: original.receipt });
  const stale = { ...batch, source: 'other-installation' };
  await expect(lab.preview(stale)).rejects.toThrow(/已删除 hotel/);
  stale.ledger.entries[1].id = 'another-hotel';
  await expect(lab.preview(stale)).rejects.toThrow(/预付项目/);
  expect(book.prepaid.get('hotel')).toBe(2);
  expect(await lab.inspect()).toEqual({ book, receipts: 2 });
});

it('首次合并不覆盖后续在途操作。原序号 42 的回执重发不能清掉下一笔或再次入账', async () => {
  const lab = new LedgerLab(crypto.randomUUID()), pad = historicalCopy('pad');
  await lab.seed(emptyHistory());
  const preview = await lab.preview(pad);
  const saved = await lab.confirm(pad, preview);
  expect(saved.receipt.through).toBe(42);
  await lab.join('pad');
  await lab.edit('pad', { kind: 'create', expense: expense('after-42', { amount: 500 }) });
  const pending = (await lab.state('pad')).pending;
  const pc = mappedCopy();
  await lab.confirm(pc, await lab.preview(pc));
  const replay = await lab.confirm(pad, preview);
  expect(replay.receipt).toEqual(saved.receipt);
  expect(replay.book.revision).toBe(2);
  expect((await lab.state('pad')).pending).toEqual(pending);
  const final = await lab.sync('pad');
  expect(final.pending).toHaveLength(0);
  expect(historyTotals(final.confirmed.ledger)).toMatchObject({ expenses: 28, fen: 90364 });
  expect((await lab.sync('pad')).confirmed.revision).toBe(3);
  expect(() => commitHistory(replay.book, pad, preview, { ...saved.receipt, revision: 100 })).toThrow(/回执不匹配/);
});
