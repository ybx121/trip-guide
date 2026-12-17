import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { budget, expense, ledger, scope, seed, trip } from '../scripts/support/ledger-fixtures';
import { LedgerLab } from '../scripts/support/ledger-lab';
import { balances, type Expense } from '../src/ledger/model';
import { costTotal, summarize } from '../src/ledger/summary';
import { startBook, type Book } from '../src/sync/ledger/replay';

async function setup(initial = seed()) {
  const lab = new LedgerLab(crypto.randomUUID());
  await lab.seed(initial);
  await Promise.all([lab.join('pad'), lab.join('pc')]);
  return lab;
}
const create = (value: Expense) => ({ kind: 'create' as const, expense: value });
const edit = (value: Expense) => ({ kind: 'edit' as const, expense: value });
const remove = (id: string) => ({ kind: 'delete' as const, id });
const actual = (book: Book) => costTotal(summarize(trip, budget, book.ledger).actual);

it('两台设备各自离线操作，重开后按原基准补传并保留对端的独立修改', async () => {
  const lab = await setup();
  const first = expense('dinner', { currency: 'KRW', amount: 11111, hundredths: 5, fx: .0052 });
  await lab.edit('pad', create(first));
  await lab.edit('pad', edit({ ...first, note: '合成晚餐' }));
  await lab.edit('pc', create(expense('breakfast')));
  const before = await lab.state('pad');
  expect(before.pending.map(op => op.baseVersion)).toEqual([0, 1]);
  expect(before.confirmed.ledger.entries).toEqual([]);
  expect(before.view.ledger.schema).toBe(2);
  expect((await lab.inspect()).receipts).toBe(0);
  const reopened = new LedgerLab(lab.name);
  expect(await reopened.state('pad')).toEqual(before);
  await reopened.sync('pc');
  const pad = await reopened.sync('pad');
  const pc = await reopened.sync('pc');
  expect(pad).toEqual(pc);
  expect(pad.confirmed).toEqual(pad.view);
  expect(pad.pending).toHaveLength(0);
  expect(pad.view.ledger.entries).toEqual([expense('breakfast'), { ...first, note: '合成晚餐' }]);
  expect(pad.confirmed.revision).toBe(3);
  expect(balances(pc.view.ledger).map(r => r.balance)).toEqual([5878, -2939, -2939]);
  expect((await reopened.inspect()).receipts).toBe(3);
});

it('回执丢失重发十次仍只写一次，同 ID 不同内容拒绝，发送期间的新修改不丢失', async () => {
  const lab = await setup();
  await lab.edit('pad', create(expense('a')));
  const [op] = (await lab.state('pad')).pending;
  const lost = await lab.submit(op);
  await lab.edit('pad', edit(expense('a', { amount: 202 })));
  const restarted = new LedgerLab(lab.name);
  expect((await restarted.state('pad')).pending[0]).toEqual(op);
  for (let i = 0; i < 10; i++) expect(await restarted.submit(op)).toEqual(lost);
  await expect(restarted.submit({ ...op, baseVersion: 9 })).rejects.toThrow(/同一操作/);
  if (op.change.kind !== 'create') throw new Error('缺少待上传的新增消费');
  await expect(restarted.submit({ ...op, change: { ...op.change,
    expense: { ...op.change.expense, units: '999' } } })).rejects.toThrow(/同一操作/);
  expect(await lab.inspect()).toEqual({ book: lost.book, receipts: 1 });
  expect(lost.book.revision).toBe(1);
  const final = await restarted.sync('pad');
  await restarted.sync('pad');
  expect(final.view.ledger.entries).toEqual([expense('a', { amount: 202 })]);
  expect(await lab.inspect()).toEqual({ book: final.view, receipts: 2 });
  expect(final.view.revision).toBe(2);
});

it('同一操作并发抵达，独立操作同时提交，回执与明细始终一致', async () => {
  const lab = await setup();
  await Promise.all([lab.edit('pad', create(expense('a'))), lab.edit('pc', create(expense('b')))]);
  const [a] = (await lab.state('pad')).pending, [b] = (await lab.state('pc')).pending;
  const replies = await Promise.all([a, b, a, b].map(op => lab.submit(op)));
  expect(replies[0].receipt).toEqual(replies[2].receipt);
  expect(replies[1].receipt).toEqual(replies[3].receipt);
  const { book, receipts } = await lab.inspect();
  expect(receipts).toBe(2);
  expect(book.revision).toBe(2);
  expect(book.ledger.entries.map(e => e.id).sort()).toEqual(['a', 'b']);
});

it('离线新增、编辑、删除逐次补传，重放最早的回执不会复活旧记录', async () => {
  const lab = await setup();
  await lab.edit('pad', create(expense('a')));
  await lab.edit('pad', edit(expense('a', { amount: 303 })));
  await lab.edit('pad', remove('a'));
  const { pending, view } = await lab.state('pad');
  expect(pending.map(op => op.baseVersion)).toEqual([0, 1, 2]);
  expect(view.ledger.entries).toEqual([]);
  const { confirmed } = await lab.sync('pad');
  expect(confirmed.versions.get('a')).toBe(3);
  expect(confirmed.ledger.deleted).toEqual(['a']);
  for (const op of pending) expect((await lab.submit(op)).book).toEqual(confirmed);
  expect((await lab.inspect()).receipts).toBe(3);
  expect((await lab.submit({ ...pending[0], opId: 'other' })).receipt.outcome).toBe('review');
  expect((await lab.submit({ ...pending[2], opId: 'other-delete' })).receipt.outcome).toBe('unchanged');
  const reviewed = await lab.sync('pc');
  expect(reviewed.view.ledger).toEqual(confirmed.ledger);
  expect(reviewed.reviews).toHaveLength(1);
  await expect(lab.edit('pc', create(expense('a')))).rejects.toThrow();
});

it('删除已确认后另一端的旧编辑留待核对，相关操作暂停，独立消费继续上传', async () => {
  const lab = await setup(seed([expense('a')]));
  await lab.edit('pad', edit(expense('a', { amount: 303 })));
  await lab.edit('pad', edit(expense('a', { amount: 404 })));
  await lab.edit('pad', create(expense('b')));
  await lab.edit('pc', remove('a'));
  await lab.sync('pc');
  const pad = await lab.sync('pad');
  expect(pad.reviews).toHaveLength(2);
  expect(pad.pending).toEqual([]);
  expect(pad.confirmed.ledger.deleted).toEqual(['a']);
  expect(pad.view.ledger.entries).toEqual([expense('b')]);
  expect((await lab.sync('pc')).view).toEqual(pad.view);
  expect((await new LedgerLab(lab.name).state('pad')).reviews).toEqual(pad.reviews);
});

it('回执丢失期间对端更新，后续修改不能借重试取得新基准覆盖对方', async () => {
  const lab = await setup();
  await lab.edit('pad', create(expense('a')));
  const [first] = (await lab.state('pad')).pending;
  await lab.submit(first);
  await lab.edit('pad', edit(expense('a', { amount: 202 })));
  await lab.sync('pc');
  await lab.edit('pc', edit(expense('a', { amount: 303 })));
  const pc = await lab.sync('pc');
  const pad = await lab.sync('pad');
  expect(pad.reviews.map(op => op.baseVersion)).toEqual([1]);
  expect(pad.view.ledger).toEqual(pc.confirmed.ledger);
  expect((await lab.sync('pc')).confirmed).toEqual(pad.confirmed);
  expect(pad.view.ledger.entries).toEqual([expense('a', { amount: 303 })]);
});

it('刷新独立操作回执时，冲突记录的后续修改不能临时计入预计余额', async () => {
  const lab = await setup();
  await lab.edit('pad', create(expense('independent')));
  await lab.edit('pad', create(expense('same-id', { amount: 202 })));
  await lab.edit('pad', edit(expense('same-id', { amount: 303 })));
  await lab.edit('pc', create(expense('same-id', { amount: 404 })));
  await lab.sync('pc');
  const [first] = (await lab.state('pad')).pending;
  await lab.acknowledge('pad', await lab.submit(first));
  const intermediate = await lab.state('pad');
  expect(intermediate.pending).toHaveLength(2);
  expect(intermediate.view).toEqual(intermediate.confirmed);
  const final = await lab.sync('pad');
  expect(final.reviews).toHaveLength(2);
  expect(final.view.ledger.entries.map(e => e.amount)).toEqual([404, 101]);
});

it('两端转记同一预付，删除后旧设备的另一 ID 不能重新占用，新版本可再次转记', async () => {
  const hotel = (id: string) => expense(id, { budget: 'hotel', cat: 'lodging', amount: 20100 });
  const lab = await setup();
  await lab.join('old');
  expect(actual((await lab.inspect()).book)).toBe(20800);
  await lab.edit('pc', create(hotel('a')));
  await lab.edit('pad', create(hotel('b')));
  await lab.edit('old', create(hotel('c')));
  const pc = await lab.sync('pc');
  expect(actual(pc.view)).toBe(20100);
  const pad = await lab.sync('pad');
  expect(pad.reviews).toHaveLength(1);
  expect(pad.view.ledger.entries).toEqual([hotel('a')]);
  expect(actual(pad.view)).toBe(20100);
  await lab.edit('pc', remove('a'));
  await lab.sync('pc');
  const old = await lab.sync('old');
  // Both rejected transfers are now visible to every device.
  expect(old.reviews).toHaveLength(2);
  expect(old.confirmed.conflicts.size).toBe(2);
  expect(old.view.prepaid.get('hotel')).toBe(2);
  expect(actual(old.view)).toBe(20800);
  expect(balances(old.view.ledger).map(r => r.balance)).toEqual([0, 0, 0]);
  await lab.edit('pc', create(hotel('new')));
  expect(actual((await lab.sync('pc')).view)).toBe(20100);
  expect(() => seed([hotel('x'), hotel('y')])).toThrow(/预付/);
});

it('同一记录不同操作 ID 不重复新增，相似但不同 ID 的消费保留两笔', async () => {
  const lab = await setup();
  await lab.edit('pad', create(expense('breakfast')));
  const [op] = (await lab.state('pad')).pending;
  await lab.sync('pad');
  const duplicate = await lab.submit({ ...op, opId: 'retry' });
  expect(duplicate.receipt.outcome).toBe('unchanged');
  expect(duplicate.book.revision).toBe(1);
  await lab.edit('pc', create(expense('another')));
  expect((await lab.sync('pc')).view.ledger.entries).toHaveLength(2);
});

it('删除与旧编辑冲突时，旧设备排队的删除和重新转记不能绕过待核对状态', async () => {
  const hotel = expense('hotel-a', { budget: 'hotel', amount: 20100 });
  const lab = await setup(seed([hotel]));
  await lab.edit('pad', edit({ ...hotel, amount: 21100 }));
  await lab.edit('pad', remove(hotel.id));
  await lab.edit('pad', create({ ...hotel, id: 'hotel-b' }));
  await lab.edit('pc', remove(hotel.id));
  await lab.sync('pc');
  const pad = await lab.sync('pad');
  expect(pad.reviews).toHaveLength(3);
  expect(pad.confirmed.ledger.entries).toEqual([]);
  expect(actual(pad.view)).toBe(20800);
});

it('模拟写完账目后回执写入失败，账目、预付关联、版本与回执一起回滚', async () => {
  const initial = seed();
  const lab = await setup(initial);
  await lab.edit('pc', create(expense('a', { budget: 'hotel' })));
  const [op] = (await lab.state('pc')).pending;
  const fail = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementationOnce(() => {
    throw new Error('模拟回执失败');
  });
  try { await expect(lab.submit(op)).rejects.toThrow(/回执失败/); }
  finally { fail.mockRestore(); }
  expect(await lab.inspect()).toEqual({ book: initial, receipts: 0 });
  expect((await lab.state('pc')).pending).toEqual([op]);
  expect((await lab.sync('pc')).confirmed.revision).toBe(1);
});

it('本机写入失败或整趟总额溢出，均不保留半次修改', async () => {
  const lab = await setup(seed([expense('limit', { amount: Number.MAX_SAFE_INTEGER })]));
  const before = await lab.state('pc');
  await expect(lab.edit('pc', create(expense('extra')))).rejects.toThrow(/范围/);
  const fail = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
    throw new Error('模拟本机容量不足');
  });
  try { await expect(lab.edit('pc', remove('limit'))).rejects.toThrow(/容量/); }
  finally { fail.mockRestore(); }
  expect(await lab.state('pc')).toEqual(before);
  expect((await lab.inspect()).receipts).toBe(0);
});

it('损坏的回执和越界请求不清队列，历史删除标记跨设备保留', async () => {
  const original = ledger();
  original.deleted = ['gone'];
  const lab = await setup(startBook(scope, original));
  await expect(lab.edit('pad', create(expense('gone')))).rejects.toThrow();
  await lab.edit('pad', create(expense('a')));
  const [op] = (await lab.state('pad')).pending;
  for (const field of ['owner', 'trip', 'epoch']) {
    await expect(lab.submit({ ...op, scope: { ...scope, [field]: 'other' } })).rejects.toThrow(/范围/);
  }
  expect((await lab.inspect()).receipts).toBe(0);
  const reply = await lab.submit(op);
  for (const change of [{ digest: 'wrong' }, { opId: 'wrong' }, { revision: 10 }, { revision: 0 }]) {
    await expect(lab.acknowledge('pad', { ...reply, receipt: { ...reply.receipt, ...change } })).rejects.toThrow();
    expect((await lab.state('pad')).pending).toEqual([op]);
  }
  expect((await lab.sync('pad')).pending).toEqual([]);
});
