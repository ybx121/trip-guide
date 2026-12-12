import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { newStrokeId, type Stroke } from '../src/ink/schema';
import { InkStore, inkKey } from '../src/store/ink';

function point(): Stroke {
  return { id: newStrokeId(), anchor: '__top', tool: 'pen', color: 'blue', size: 2, font: 'sans', pts: [20, 220, 70], t: Date.now() };
}

it('分章节写入并从新会话加载，同旅行备份包含原有章节', async () => {
  const session = new InkStore();
  const first = inkKey('stored-trip', 'day-1');
  const second = inkKey('stored-trip', 'day-2');
  const a = point();
  const b = point();
  session.edit(first, { strokes: [a], deleted: [] });
  session.edit(second, { strokes: [b], deleted: [] });
  await session.flushAll();
  const reload = new InkStore();
  await reload.load(first);
  expect(reload.current(first).strokes).toEqual([a]);
  const snapshot = await reload.trip('stored-trip');
  expect(snapshot.complete).toBe(true);
  expect(snapshot.sections['day-1'].strokes).toEqual([a]);
  expect(snapshot.sections['day-2'].strokes).toEqual([b]);
});

it('写入期间的新笔迹以及不同会话写入的笔迹都会保留，旧会话无法覆盖墓碑', async () => {
  const key = inkKey('concurrent-trip', 'day-1');
  const left = new InkStore();
  const right = new InkStore();
  await Promise.all([left.load(key), right.load(key)]);
  const a = point(), b = point(), c = point();
  left.edit(key, { strokes: [a], deleted: [] });
  const saving = left.flush(key);
  left.edit(key, { strokes: [b], deleted: [] });
  right.edit(key, { strokes: [c], deleted: [] });
  await Promise.all([saving, left.flush(key), right.flush(key)]);
  const after = new InkStore();
  await after.load(key);
  expect(new Set(after.current(key).strokes.map(stroke => stroke.id))).toEqual(new Set([a.id, b.id, c.id]));
  right.edit(key, { strokes: [], deleted: [a.id] });
  await right.flush(key);
  left.edit(key, { strokes: [a], deleted: [] });
  await left.flush(key);
  const reload = new InkStore();
  await reload.load(key);
  expect(reload.current(key).deleted).toEqual([a.id]);
  expect(reload.current(key).strokes.map(stroke => stroke.id)).not.toContain(a.id);
});

it('标签页重载时恢复尚未写进 IndexedDB 的笔迹', async () => {
  const area = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    setItem: (key: string, value: string) => area.set(key, value),
    getItem: (key: string) => area.get(key) ?? null,
    removeItem: (key: string) => area.delete(key),
  });
  const first = new InkStore();
  const key = inkKey('reloaded-trip', 'day-1');
  const a = point();
  try {
    first.edit(key, { strokes: [a], deleted: [] });
    first.checkpoint();
    expect(area.size).toBe(1);
    const reloaded = new InkStore();
    await reloaded.recover();
    expect(reloaded.current(key).strokes).toEqual([a]);
    expect(area.size).toBe(0);
    const fromDisk = new InkStore();
    await fromDisk.load(key);
    expect(fromDisk.current(key).strokes).toEqual([a]);
  } finally {
    await first.flushAll();
    vi.unstubAllGlobals();
  }
});

it('公开笔迹与本机笔迹合并，公开数据不写入本机且本机删除记录有效', async () => {
  const key = inkKey('public-trip', 'day-1');
  const store = new InkStore();
  const published = point(), local = point();
  store.publish({
    schema: 1, trip: 'public-trip', paperWidth: 800, exportedAt: '2026-12-12T00:00:00Z',
    sections: { 'day-1': { strokes: [published], deleted: [] } },
  });
  await store.load(key);
  expect(store.published(key).strokes).toEqual([published]);
  store.edit(key, { strokes: [local], deleted: [] });
  expect(await store.flushAll()).toBe(true);
  const snapshot = await store.trip('public-trip');
  expect(snapshot.sections['day-1'].strokes).toHaveLength(2);
  expect(snapshot.localSections['day-1'].strokes).toEqual([local]);
  const reader = new InkStore();
  await reader.load(key);
  expect(reader.current(key).strokes).toEqual([local]);
  store.edit(key, { strokes: [], deleted: [published.id] });
  expect(await store.flushAll()).toBe(true);
  const reloaded = new InkStore();
  await reloaded.load(key);
  reloaded.publish({
    schema: 1, trip: 'public-trip', paperWidth: 800, exportedAt: '2026-12-12T00:00:00Z',
    sections: { 'day-1': { strokes: [published], deleted: [] } },
  });
  expect(reloaded.current(key).strokes).toEqual([local]);
  expect(reloaded.published(key).strokes).toEqual([]);
});
