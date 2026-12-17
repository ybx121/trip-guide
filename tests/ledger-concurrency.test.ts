import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { expense, ledger, scope, seed, trip } from '../scripts/support/ledger-fixtures';
import { LedgerLab } from '../scripts/support/ledger-lab';
import { balances, me, type Expense } from '../src/ledger/model';
import { costTotal, summarize } from '../src/ledger/summary';
import { decisionRequest, proposals, type Choice, type Proposal, type Resolution } from '../src/sync/ledger/decisions';
import { startBook, type Book } from '../src/sync/ledger/replay';

const original = expense('meal');
const edit = (fields: Partial<Expense>) => ({ kind: 'edit' as const, expense: { ...original, ...fields } });
const remove = { kind: 'delete' as const, id: original.id };
const net = (book: Book) => balances(book.ledger).map(row => row.balance);
const spending = (book: Book) => costTotal(summarize(trip, undefined, book.ledger).actual);
const settle = (proposal: Proposal) => ({ kind: 'settle' as const, proposal });
const choose = (book: Book, pick: Resolution): Choice => ({
  kind: 'resolve', conflictId: [...book.conflicts.keys()][0], basisRevision: book.revision, pick,
});
const undo = (book: Book): Choice => ({
  kind: 'undo', settlementId: book.ledger.entries.find(e => e.type === 'settlement')!.id, basisRevision: book.revision,
});

async function pair(book = seed([original])) {
  const lab = new LedgerLab(crypto.randomUUID());
  await lab.seed(book);
  await Promise.all([lab.join('pc'), lab.join('pad')]);
  return lab;
}

async function both(lab: LedgerLab, first = 'pc') {
  const second = first === 'pc' ? 'pad' : 'pc';
  await lab.sync(first);
  const b = await lab.sync(second);
  const a = await lab.sync(first);
  expect(a.confirmed).toEqual(b.confirmed);
  expect(a.pending).toEqual([]);
  expect(b.pending).toEqual([]);
  return a.confirmed;
}

for (const first of ['pc', 'pad']) {
  it(first + ' 先提交，独立修改合并，清空备注不被旧值恢复，设备时钟不裁决', async () => {
    const meal = { ...original, note: '旧备注' };
    const lab = await pair(seed([meal]));
    await lab.edit('pc', edit({ updatedAt: '2025-01-01T00:00:00Z' }));
    await lab.edit('pad', edit({ amount: 305, note: meal.note, updatedAt: '2027-01-01T00:00:00Z' }));
    const book = await both(lab, first);
    expect(book.conflicts.size).toBe(0);
    expect(book.ledger.entries).toHaveLength(1);
    expect(book.ledger.entries[0]).not.toHaveProperty('note');
    expect(book.versions.get('meal')).toBe(3);
    expect(spending(book)).toBe(305);
    expect(net(book)).toEqual([304, -152, -152]);
  });

  it(first + ' 先提交，同一金额目标只确认一次，参与人顺序和时间不产生冲突', async () => {
    const lab = await pair();
    await lab.edit('pc', edit({ amount: 303 }));
    await lab.edit('pad', edit({ amount: 303, participants: ['m_c', 'm_b'], updatedAt: '2027-01-01T00:00:00Z' }));
    const book = await both(lab, first);
    expect(book.revision).toBe(1);
    expect(book.conflicts.size).toBe(0);
    expect(spending(book)).toBe(303);
  });

  it(first + ' 先提交，同笔金额冲突只计已确认值，另一端选择候选后过期决定失效', async () => {
    const lab = await pair();
    await lab.edit('pc', edit({ amount: 3200 }));
    await lab.edit('pad', edit({ amount: 3500 }));
    const book = await both(lab, first);
    const [confirmed, candidate] = first === 'pc' ? [3200, 3500] : [3500, 3200];
    expect([...book.conflicts.values()]).toMatchObject([{
      base: { amount: 101 }, confirmed: { amount: confirmed }, candidate: { amount: candidate },
    }]);
    expect(spending(book)).toBe(confirmed);
    expect(net(book)).toEqual([confirmed, -confirmed / 2, -confirmed / 2]);
    expect(() => proposals(book)).toThrow(/冲突/);
    const old = choose(book, 'current');
    await lab.decide(first, choose(book, 'candidate'));
    expect((await lab.decide(first === 'pc' ? 'pad' : 'pc', old)).receipt.outcome).toBe('unchanged');
    const final = await both(lab);
    expect(final.revision).toBe(book.revision + 1);
    expect(spending(final)).toBe(candidate);
    expect(final.ledger.entries).toHaveLength(1);
    expect((await lab.state('pc')).reviews).toEqual([]);
    expect((await lab.state('pad')).reviews).toEqual([]);
  });

  it(first + ' 先提交，金额与分摊交叉修改保留候选，重新编辑后逐人一致', async () => {
    const lab = await pair();
    await lab.edit('pc', edit({ amount: 500 }));
    await lab.edit('pad', edit({ participants: [me, 'm_c'] }));
    const book = await both(lab, first);
    expect(book.conflicts.size).toBe(1);
    expect(net(book)).toEqual(first === 'pc' ? [500, -250, -250] : [50, 0, -50]);
    await lab.decide('pc', choose(book, { edited: { ...original, amount: 550, participants: [me, 'm_c'] } }));
    expect(net(await both(lab))).toEqual([275, 0, -275]);
  });

  it(first + ' 先提交，删除和编辑均需再次确认，原 ID 不复活', async () => {
    const lab = await pair();
    await lab.edit('pc', remove);
    await lab.edit('pad', edit({ amount: 303 }));
    const book = await both(lab, first);
    expect(book.conflicts.size).toBe(1);
    if (first === 'pc') {
      expect(spending(book)).toBe(0);
      await expect(lab.decide('pc', choose(book, 'candidate'))).rejects.toThrow(/新 ID/);
      await lab.decide('pad', choose(book, { newId: 'new-meal' }));
    } else {
      expect(spending(book)).toBe(303);
      await lab.decide('pc', choose(book, 'candidate'));
    }
    const final = await both(lab);
    expect(final.ledger.deleted).toEqual(['meal']);
    expect(final.ledger.entries.map(e => e.id)).toEqual(first === 'pc' ? ['new-meal'] : []);
    expect(spending(final)).toBe(first === 'pc' ? 303 : 0);
    expect((await lab.state('pad')).reviews).toEqual([]);
  });
}

it('连续离线编辑的第二步按本机实际看到的原值合并，不回退对端已确认金额', async () => {
  const lab = await pair();
  await lab.edit('pad', edit({ note: '晚餐' }));
  await lab.edit('pad', edit({ note: '晚餐', method: 'mobile' }));
  await lab.edit('pc', edit({ amount: 500 }));
  const book = await both(lab);
  expect(book.conflicts.size).toBe(0);
  expect(book.ledger.entries).toEqual([{ ...original, amount: 500, note: '晚餐', method: 'mobile' }]);
});

it('依赖冲突的后续修改也可由另一台设备核对，清空后能再次结清', async () => {
  const lab = await pair();
  await lab.edit('pad', edit({ amount: 202 }));
  await lab.edit('pad', edit({ amount: 303 }));
  await lab.edit('pc', edit({ amount: 404 }));
  const book = await both(lab);
  expect(spending(book)).toBe(404);
  const [one, two] = [...book.conflicts.keys()];
  expect(book.conflicts.size).toBe(2);
  const result = await lab.decide('pc', { kind: 'resolve', conflictId: one, basisRevision: book.revision, pick: 'current' });
  expect(() => proposals(result.book)).toThrow(/冲突/);
  await lab.decide('pc', { kind: 'resolve', conflictId: two, basisRevision: result.book.revision, pick: 'candidate' });
  const final = await both(lab);
  expect(spending(final)).toBe(303);
  expect((await lab.state('pad')).reviews).toEqual([]);
  expect((await lab.decide('pad', settle(proposals(final)[0]))).receipt.outcome).toBe('applied');
});

it('后续编辑令旧冲突选择失效，重新核对可保留当前值', async () => {
  const lab = await pair();
  await lab.edit('pc', edit({ amount: 230 }));
  await lab.edit('pad', edit({ amount: 240 }));
  const before = await both(lab);
  await lab.edit('pc', edit({ amount: 250 }));
  await lab.sync('pc');
  await expect(lab.decide('pad', choose(before, 'candidate'))).rejects.toThrow(/版本/);
  const saved = await both(lab);
  await lab.decide('pad', choose(saved, 'current'));
  const latest = await both(lab);
  expect(spending(latest)).toBe(250);
  expect(proposals(latest)).toHaveLength(2);
});

it('确认候选金额时保留另一台设备独立修改的备注', async () => {
  const lab = await pair();
  await lab.edit('pc', edit({ amount: 3200, note: '含服务费' }));
  await lab.edit('pad', edit({ amount: 3500, method: 'cash' }));
  const before = await both(lab);
  await lab.decide('pad', choose(before, 'candidate'));
  const final = await both(lab);
  expect(final.ledger.entries).toEqual([{ ...original, amount: 3500, note: '含服务费', method: 'cash' }]);
});

it('两端同时确认同一结清和撤销，回执丢失、撤销后重放都不重复执行', async () => {
  const lab = await pair();
  const book = (await lab.inspect()).book;
  const [proposal] = proposals(book);
  expect(proposal).toMatchObject({ from: 'm_b', to: me, amount: 50 });
  const cmd = settle(proposal);
  const requests = await Promise.all(['pc', 'pad'].map(async id => decisionRequest(await lab.state(id), cmd, true)));
  const replies = await Promise.all(requests.map(request => lab.submit(request)));
  expect(replies.map(reply => reply.receipt.outcome).sort()).toEqual(['applied', 'unchanged']);
  const paid = await both(lab);
  expect(paid.revision).toBe(1);
  expect(paid.claims.size).toBe(1);
  expect(paid.ledger.entries).toHaveLength(2);
  expect(net(paid)).toEqual([50, 0, -50]);
  expect(spending(paid)).toBe(101);
  const reversed = await Promise.all(['pad', 'pc'].map(id => lab.decide(id, undo(paid))));
  expect(reversed.map(reply => reply.receipt.outcome).sort()).toEqual(['applied', 'unchanged']);
  const after = await both(lab);
  expect(after.revision).toBe(2);
  expect(net(after)).toEqual([100, -50, -50]);
  expect(after.ledger.deleted).toHaveLength(1);
  expect(after.ledger.entries).toEqual([original]);
  expect(after.claims.get(proposal.suggestionId)?.revokedAt).toBe(2);
  const retry = await new LedgerLab(lab.name).submit(requests[0]);
  expect(retry.receipt).toEqual(replies[0].receipt);
  expect(retry.book).toEqual(after);
  expect((await lab.decide('pad', cmd)).receipt.outcome).toBe('unchanged');
  const [again] = proposals(after);
  expect(again.suggestionId).not.toBe(proposal.suggestionId);
  const reissued = (await lab.decide('pc', settle(again))).book;
  expect(net(reissued)).toEqual([50, 0, -50]);
  expect((await lab.decide('pc', undo(paid))).book).toEqual(reissued);
});

it('旧建议即使金额相同也不能执行，篡改金额、方向或建议 ID 也无法入账', async () => {
  const lab = await pair();
  const [old] = proposals((await lab.inspect()).book);
  await lab.edit('pc', edit({ note: '只改备注' }));
  const { confirmed } = await lab.sync('pc');
  await expect(lab.decide('pad', settle(old))).rejects.toThrow(/版本/);
  const [current] = proposals(confirmed);
  expect(current.amount).toBe(old.amount);
  for (const change of [{ amount: 51 }, { to: 'm_b', from: me }, { suggestionId: old.suggestionId }]) {
    await expect(lab.decide('pc', settle({ ...current, ...change }))).rejects.toThrow(/不匹配/);
  }
  expect((await lab.inspect()).book).toEqual(confirmed);
});

it('待上传、离线、AA 关闭、另一设备刚产生的冲突都禁止结清', async () => {
  const lab = await pair();
  const cmd = settle(proposals((await lab.inspect()).book)[0]);
  lab.setOnline('pc', false);
  await expect(lab.decide('pc', cmd)).rejects.toThrow(/联网/);
  await lab.edit('pc', edit({ amount: 120 }));
  lab.setOnline('pc', true);
  await expect(lab.decide('pc', cmd)).rejects.toThrow(/待上传/);
  await lab.edit('pad', edit({ amount: 130 }));
  const confirmed = (await lab.sync('pc')).confirmed;
  await lab.sync('pad');
  await expect(lab.decide('pc', settle(proposals(confirmed)[0]))).rejects.toThrow(/冲突/);
  const off = ledger([original]);
  off.settings.split = false;
  const disabled = await pair(startBook(scope, off));
  await expect(disabled.decide('pc', cmd)).rejects.toThrow(/未开启/);
});

it('结清后补传离线消费只重算差额，不能用旧版本直接撤销', async () => {
  const lab = await pair();
  lab.setOnline('pad', false);
  await lab.edit('pad', { kind: 'create', expense: expense('late', { amount: 60, participants: ['m_b'] }) });
  await expect(lab.sync('pad')).rejects.toThrow(/离线/);
  const [first] = proposals((await lab.inspect()).book);
  const paid = (await lab.decide('pc', settle(first))).book;
  expect(net(paid)).toEqual([50, 0, -50]);
  const previous = undo(paid);
  const historical = paid.ledger.entries.find(entry => entry.type === 'settlement');
  lab.setOnline('pad', true);
  const updated = (await lab.sync('pad')).confirmed;
  expect(updated.ledger.entries.find(entry => entry.type === 'settlement')).toEqual(historical);
  expect(net(updated)).toEqual([110, -60, -50]);
  expect(spending(updated)).toBe(161);
  expect(proposals(updated).map(p => [p.from, p.to, p.amount])).toEqual([['m_b', me, 60], ['m_c', me, 50]]);
  await expect(lab.decide('pc', previous)).rejects.toThrow(/版本/);
  await both(lab);
  lab.setOnline('pad', false);
  await expect(lab.decide('pad', undo(updated))).rejects.toThrow(/联网/);
  lab.setOnline('pad', true);
  await lab.decide('pc', undo(updated));
  const after = await both(lab);
  expect(net(after)).toEqual([160, -110, -50]);
  expect(spending(after)).toBe(161);
});

it('整趟已平账后离线新增另一对成员的消费，只产生实际新增的应付差额', async () => {
  const lab = await pair(seed([expense('initial', { amount: 200, participants: ['m_b'] })]));
  lab.setOnline('pad', false);
  await lab.edit('pad', { kind: 'create', expense: expense('bus', { amount: 75, payer: 'm_b', participants: ['m_c'] }) });
  const [first] = proposals((await lab.inspect()).book);
  const paid = (await lab.decide('pc', settle(first))).book;
  expect(net(paid)).toEqual([0, 0, 0]);
  expect(proposals(paid)).toEqual([]);
  lab.setOnline('pad', true);
  const after = await both(lab, 'pad');
  expect(after.claims).toEqual(paid.claims);
  expect(after.ledger.entries.filter(e => e.type === 'settlement')).toEqual([paid.claims.get(first.suggestionId)!.entry]);
  expect(net(after)).toEqual([0, 75, -75]);
  expect(spending(after)).toBe(275);
  expect(proposals(after)).toMatchObject([{ from: 'm_c', to: 'm_b', amount: 75 }]);
});

it('写回执失败时结清、撤销和建议占用随事务回滚', async () => {
  const lab = await pair();
  const initial = (await lab.inspect()).book;
  const cmd = settle(proposals(initial)[0]);
  for (const step of ['settle', 'undo']) {
    const before = await lab.inspect();
    const choice = step === 'settle' ? cmd : undo(before.book);
    const fail = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementationOnce(() => { throw new Error('回执失败'); });
    try { await expect(lab.decide('pc', choice)).rejects.toThrow(/回执失败/); }
    finally { fail.mockRestore(); }
    expect(await lab.inspect()).toEqual(before);
    await lab.decide('pc', choice);
  }
  expect(net((await lab.inspect()).book)).toEqual(net(initial));
});
