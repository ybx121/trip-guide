import 'fake-indexeddb/auto';
import { createStore, get, set } from 'idb-keyval';
import { expect, it, vi } from 'vitest';
import { tripSchema } from '../src/content/schema';
import { checklistPrefix } from '../src/content/checklist';
import { balances, emptyLedger, expenseHome, me, type Expense } from '../src/ledger/model';
import { importLedger, readLedger, removeEntry, saveExpense } from '../src/store/ledger';
import { makeTripBackup, previewTripFile } from '../src/store/ledger-backup';
import { localTransaction } from '../src/store/local-db';
import { readLocalTrip, readPending, registerChecklistAliases, resolveChecklistReview, saveChecklist } from '../src/store/local';

const legacy = createStore('trip-guide-ledger', 'ledger');
const fixture = (id: string) => tripSchema.parse({ id, name: '本地迁移测试', locale: 'ko', currency: 'KRW', ledger: { split: true } });
const oldKey = 'prep/["prep-list","雨伞"]/0';
const unknownKey = 'prep/["prep-list","重名物品"]/1';
const secondKey = 'prep/["prep-list","充电器"]/0';
const time = '2026-12-12T09:00:00+08:00';
const expense = (id: string, fields?: Partial<Expense>): Expense => ({
  id, ts: time, updatedAt: time, type: 'expense', amount: 48000, currency: 'KRW', fx: .0052,
  cat: 'food', method: 'cash', payer: me, participants: [me], ...fields,
});
const storage = new Map<string, string>();
vi.stubGlobal('localStorage', {
  get length() { return storage.size; },
  key: (index: number) => [...storage.keys()][index] ?? null,
  getItem: (key: string) => storage.get(key) ?? null,
});
const legacyCheck = (trip: string, key: string, value: string) => storage.set(checklistPrefix(trip) + key, value);
const file = (data: unknown) => new File([JSON.stringify(data)], 'synthetic.json');

it('原样迁移账本 ID、删除记录、汇率与 AA 合计，明确取消和无法定位的旧键均可恢复', async () => {
  const trip = fixture('migration');
  const ledger = emptyLedger(trip);
  ledger.members.push({ id: 'm_friend', color: 'blue', name: '朋友' });
  ledger.settings.fx.KRW_CNY = .0052;
  ledger.entries.push(expense('e_a', { participants: [me, 'm_friend'] }));
  ledger.deleted = ['e_deleted'];
  ledger.deletedMembers = ['m_deleted'];
  await set(trip.id, ledger, legacy);
  legacyCheck(trip.id, oldKey, '0');
  legacyCheck(trip.id, secondKey, '1');
  legacyCheck(trip.id, unknownKey, '1');
  registerChecklistAliases(trip.id, { [oldKey]: 'umbrella', [secondKey]: 'charger' });

  const migrated = await readLocalTrip(trip);
  expect(migrated.ledger).toEqual(ledger);
  expect(migrated.ledger.entries.map(entry => expenseHome(entry))).toEqual([24960]);
  expect(balances(migrated.ledger)).toEqual(balances(ledger));
  expect(migrated.checklist).toEqual({ umbrella: false, charger: true });
  expect(migrated.reviews).toEqual([{ kind: 'checklist', key: unknownKey, id: undefined, checked: true, current: undefined }]);
  expect(migrated.pendingCount).toBe(1);
  expect(await readLocalTrip(trip)).toEqual(migrated);
  expect(await get(trip.id, legacy)).toEqual(ledger);
  expect(storage.get(checklistPrefix(trip.id) + oldKey)).toBe('0');

  const [review] = migrated.reviews;
  if (review.kind !== 'checklist') throw new Error('fixture');
  await resolveChecklistReview(trip, review, { id: 'umbrella', original: false });
  expect(await readLocalTrip(trip)).toMatchObject({ checklist: { umbrella: true, charger: true }, reviews: [], pendingCount: 2 });
});

it('迁移中断整笔回滚，保留旧数据并可重复执行', async () => {
  const trip = fixture('migration-retry');
  const ledger = { ...emptyLedger(trip), entries: [expense('e_a')] };
  await set(trip.id, ledger, legacy);
  const original = IDBObjectStore.prototype.put;
  const writes = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
    if (this.name === 'views') {
      this.transaction.abort();
      throw new DOMException('模拟容量不足', 'QuotaExceededError');
    }
    return original.apply(this, args);
  });
  try {
    await expect(readLedger(trip)).rejects.toThrow();
    expect(await readPending(trip.id)).toEqual([]);
    for (const store of ['views', 'staging', 'progress'] as const) {
      const count = await localTransaction([store], 'readonly', transaction => {
        const request = transaction.objectStore(store).count(
          store === 'views' ? trip.id : IDBKeyRange.bound([trip.id], [trip.id, []]),
        );
        return new Promise<number>(resolve => { request.onsuccess = () => resolve(request.result); });
      });
      expect(count).toBe(0);
    }
    expect(await get(trip.id, legacy)).toEqual(ledger);
  } finally { writes.mockRestore(); }
  expect((await readLocalTrip(trip)).ledger).toEqual(ledger);
  expect(await readLocalTrip(trip)).toMatchObject({ pendingCount: 1 });
});

it('旧标签追加数据可以收录，同一记录的分歧与删除后的旧修改进入待核对', async () => {
  const trip = fixture('legacy-tab');
  const old = expense('e_old');
  const ledger = { ...emptyLedger(trip), entries: [old, expense('e_removed')] };
  registerChecklistAliases(trip.id, { [oldKey]: 'umbrella' });
  await set(trip.id, ledger, legacy);
  legacyCheck(trip.id, oldKey, '1');
  await readLedger(trip);
  await saveExpense(trip, { ...old, amount: 50 }, old);
  await removeEntry(trip, ledger.entries[1]);

  const late = { ...ledger, entries: [{ ...old, amount: 100 }, expense('e_added'), expense('e_removed', { amount: 7 })] };
  await set(trip.id, late, legacy);
  legacyCheck(trip.id, oldKey, '0');
  const read = await readLocalTrip(trip);
  expect(read.ledger.entries.map(entry => [entry.id, entry.amount])).toEqual([['e_old', 50], ['e_added', 48000]]);
  expect(read.checklist).toEqual({ umbrella: false });
  expect(read.reviews).toEqual([{ kind: 'ledger', reason: '已删除记录 e_removed、记录 e_old', ledger: late }]);
  expect(await readLocalTrip(trip)).toEqual(read);
});

it('旧库读取失败时保留原数据，明确报错并允许重试', async () => {
  const trip = fixture('legacy-read-error');
  await set(trip.id, { damaged: true }, legacy);
  await expect(readLocalTrip(trip)).rejects.toThrow('无法读取原有本机资料');
  expect(await readPending(trip.id)).toEqual([]);
  await set(trip.id, emptyLedger(trip), legacy);
  expect((await readLocalTrip(trip)).ledger).toEqual(emptyLedger(trip));
  await saveExpense(trip, expense('e_kept'));
  await set(trip.id, { damaged: true }, legacy);
  expect(await readLocalTrip(trip)).toMatchObject({ ledger: { entries: [{ id: 'e_kept' }] }, pendingCount: 1,
    migrationError: expect.objectContaining({ message: '无法读取原有本机资料，请重试' }) });
  await expect(saveChecklist(trip, 'umbrella', true)).rejects.toThrow('无法读取原有本机资料');
});

it('100 笔离线写入保留独立操作，原始记录版本与后续编辑对应', async () => {
  const trip = fixture('offline-hundred');
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
  try {
    await Promise.all(Array.from({ length: 100 }, (_, i) => saveExpense(trip, expense('e_' + i))));
    const view = await readLocalTrip(trip);
    expect(view.ledger.entries).toHaveLength(100);
    expect(view.ledger.entries.reduce((sum, entry) => sum + expenseHome(entry), 0)).toBe(2496000);
    const original = view.ledger.entries[0] as Expense;
    await saveExpense(trip, { ...original, amount: 2 }, original);
    const pending = await readPending(trip.id);
    expect(pending).toHaveLength(101);
    expect(new Set(pending.map(operation => operation.opId)).size).toBe(101);
    expect(new Set(pending.map(operation => operation.deviceId)).size).toBe(1);
    expect(pending[100].changes[0]).toMatchObject({ baseVersion: pending[0].sequence, before: { value: original } });
    expect(fetch).not.toHaveBeenCalled();
  } finally { fetch.mockRestore(); }
});

it('跨页重复勾选不增加待上传条目，过时的反向修改保留最新状态', async () => {
  const trip = fixture('check-concurrent');
  await saveChecklist(trip, 'umbrella', false);
  await expect(saveChecklist(trip, 'umbrella', true)).rejects.toThrow('另一页面');
  await saveChecklist(trip, 'umbrella', true, false);
  await saveChecklist(trip, 'umbrella', true, false);
  const [first, second] = await readPending(trip.id);
  expect(await readPending(trip.id)).toHaveLength(2);
  expect(first.changes).toEqual([{ record: 'checklist/umbrella', baseVersion: 0, before: null, after: false }]);
  expect(second.changes).toEqual([{ record: 'checklist/umbrella', baseVersion: first.sequence, before: false, after: true }]);
});

it('预览历史备份时跳过笔迹，合并账本和清单可重试且只排队一次', async () => {
  const trip = fixture('old-backup');
  registerChecklistAliases(trip.id, { [oldKey]: 'umbrella' });
  const input = file({ schema: 1, type: 'trip-backup', trip: trip.id,
    ledger: { ...emptyLedger(trip), entries: [expense('e_imported')] },
    checklist: { [oldKey]: '0', [unknownKey]: '1' }, ink: { corrupt: 'SYNTHETIC_INK' },
  });
  const preview = await previewTripFile(trip, input);
  expect(preview).toMatchObject({ skippedInk: true, added: 1, checks: 1, reviews: 1 });
  expect((await readLocalTrip(trip)).checklist).toEqual({});
  expect(await readPending(trip.id)).toEqual([]);
  const imported = await preview.commit();
  const again = await previewTripFile(trip, input);
  expect(again).toMatchObject({ added: 0, checks: 0, reviews: 0 });
  await again.commit();
  expect(await readPending(trip.id)).toMatchObject([{ source: 'import', changes: [
    { record: 'ledger/entry/e_imported' }, { record: 'checklist/umbrella', after: false },
  ] }]);
  const backup = makeTripBackup(imported);
  expect(backup).toMatchObject({ schema: 2, checklist: { umbrella: false } });
  expect(JSON.stringify(backup)).not.toContain('SYNTHETIC_INK');
  expect((await previewTripFile(trip, file(backup))).reviews).toBe(0);
});

it('旧整数账本加入小数后，待上传记录、备份、合并与编辑均保留原币金额', async () => {
  const trip = fixture('fractional-expenses');
  const old = expense('e_old');
  await importLedger(trip, { ...emptyLedger(trip), entries: [old] });
  expect((await readLedger(trip)).schema).toBe(1);
  const next = expense('e_new', { amount: 0, hundredths: 5, currency: 'JPY', fx: .05 });
  await saveExpense(trip, next);
  const view = await readLocalTrip(trip);
  expect(view.ledger).toMatchObject({ schema: 2, entries: [old, { amount: 0, hundredths: 5 }] });
  expect((await readPending(trip.id)).at(-1)?.changes).toMatchObject([
    { record: 'ledger/entry/e_new', after: { deleted: false, value: { amount: 0, hundredths: 5 } } },
  ]);
  const backup = makeTripBackup(view);
  const other = fixture('fractional-restored');
  await saveExpense(other, expense('e_local'));
  const restore = file({ ...backup, trip: other.id, ledger: { ...backup.ledger, trip: other.id } });
  const imported = await (await previewTripFile(other, restore)).commit();
  expect(imported.ledger).toMatchObject({ schema: 2, entries: [{ id: 'e_local' }, ...view.ledger.entries] });
  expect(await previewTripFile(other, restore)).toMatchObject({ added: 0, reviews: 0 });
  const original = imported.ledger.entries[2];
  if (original.type !== 'expense') throw new Error('fixture');
  await saveExpense(other, { ...original, amount: 12, hundredths: 34 }, original);
  expect((await readLedger(other)).entries[2]).toMatchObject({ amount: 12, hundredths: 34 });
});

it('合并 20 笔和 10 笔账本（3 笔重叠），同 ID 分歧不改金额，旧文件不能复活删除项', async () => {
  const trip = fixture('merge-twenty-seven');
  const first = { ...emptyLedger(trip), entries: Array.from({ length: 20 }, (_, i) => expense('e_' + i)) };
  const second = { ...emptyLedger(trip), entries: Array.from({ length: 10 }, (_, i) => expense('e_' + (i + 17))) };
  await importLedger(trip, first);
  await importLedger(trip, second);
  await importLedger(trip, second);
  const data = await readLocalTrip(trip);
  expect(data.ledger.entries).toHaveLength(27);
  expect(data.ledger.entries.reduce((sum, entry) => sum + expenseHome(entry), 0)).toBe(673920);
  expect(data.pendingCount).toBe(2);
  await importLedger(trip, { ...second, entries: [expense('e_18', { amount: 10 })] });
  expect(await readLocalTrip(trip)).toMatchObject({ reviews: [{ kind: 'ledger', reason: '记录 e_18' }] });
  await removeEntry(trip, first.entries[19]);
  await importLedger(trip, second);
  expect((await readLedger(trip)).entries.some(entry => entry.id === 'e_19')).toBe(false);
});

it('新备份预览过期或队列写入失败时，清单和账本均不生效', async () => {
  const trip = fixture('backup-atomic');
  const backup = file({ schema: 2, type: 'trip-backup', trip: trip.id,
    checklist: { charger: true }, ledger: { ...emptyLedger(trip), entries: [expense('e_a')] },
  });
  const stale = await previewTripFile(trip, backup);
  await saveChecklist(trip, 'umbrella', true);
  await expect(stale.commit()).rejects.toThrow('重新预览');

  const preview = await previewTripFile(trip, backup);
  const original = IDBObjectStore.prototype.add;
  const writes = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, ...args) {
    if (this.name === 'pending') throw new DOMException('模拟容量不足', 'QuotaExceededError');
    return original.apply(this, args);
  });
  try { await expect(preview.commit()).rejects.toThrow('模拟容量不足'); }
  finally { writes.mockRestore(); }
  expect(await readLocalTrip(trip)).toMatchObject({ ledger: { entries: [] }, checklist: { umbrella: true }, pendingCount: 1 });
  await preview.commit();
  expect(await readLocalTrip(trip)).toMatchObject({
    ledger: { entries: [expense('e_a')] }, checklist: { umbrella: true, charger: true }, pendingCount: 2,
  });
});

it('继续读取 v0.5.0 的旅行视图、迁移进度和队列，后续操作沿用原设备与记录版本', async () => {
  const trip = fixture('v050-installation');
  const ledger = { ...emptyLedger(trip), entries: [expense('e_v050')], deleted: ['e_old'] };
  const saved = { ledger, checklist: { umbrella: false }, reviews: [], revision: 9 };
  const queued = {
    schemaVersion: 1, tripId: trip.id, opId: 'v050-original-operation', deviceId: 'v050-device', sequence: 9,
    createdAt: time, source: 'edit', changes: [{ record: 'checklist/umbrella', baseVersion: 0, before: null, after: false }],
  };
  // The v0.5.0 canonical hash for an installation with no v0.4.x data.
  const { createHash } = await import('node:crypto');
  const legacyDigest = createHash('sha256').update('{"checklist":{}}').digest('hex');
  const original = indexedDB;
  vi.stubGlobal('indexedDB', new (indexedDB.constructor as typeof IDBFactory)());
  try {
    await localTransaction(['views', 'progress', 'staging', 'pending'], 'readwrite', async tx => {
      tx.objectStore('views').add(saved, trip.id);
      tx.objectStore('progress').put({ legacyDigest, versions: { 'checklist/umbrella': 9 } }, [trip.id]);
      tx.objectStore('progress').put(queued.deviceId, 'device');
      tx.objectStore('staging').add({ checklist: {} }, [trip.id, legacyDigest]);
      tx.objectStore('pending').add(queued, [trip.id, 9]);
    });

    expect(await readLocalTrip(trip)).toMatchObject({ ...saved, pendingCount: 1 });
    expect(await readPending(trip.id)).toEqual([queued]);
    await saveChecklist(trip, 'umbrella', true, false);
    const [fromV050, afterUpgrade] = await readPending(trip.id);
    expect(fromV050).toEqual(queued);
    expect(afterUpgrade).toMatchObject({ deviceId: queued.deviceId, sequence: 10,
      changes: [{ record: 'checklist/umbrella', baseVersion: 9, before: false, after: true }] });
  } finally { vi.stubGlobal('indexedDB', original); }
});
