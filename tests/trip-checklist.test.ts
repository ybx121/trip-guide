import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import aliases from '../content/jeju/checklist-aliases.json';
import { readRepository, sectionHtml } from '../src/content/repository';
import { tripSchema } from '../src/content/schema';
import { changeLocalTrip, readLocalTrip, readPending, saveChecklist } from '../src/store/local';
import { reduceBoard } from '../server/demo-checklist';
import { emptyBoard, lists, protocols, type Operation } from '../src/sync/demo';
import { acknowledge, edit } from '../src/sync/store';
import { enableTrip, tripReplica } from '../src/sync/trip-store';

const charger = 'prep-check-charger';
const adapter = 'prep-check-adapter';
const choice = (checked: boolean): Operation =>
  ({ id: crypto.randomUUID(), base: 0, action: 'edit', item: charger, checked });
const fixture = (id: string) => tripSchema.parse({ id, name: '合成旅行', locale: 'ko', currency: 'KRW' });

describe('现有清单的测试接入', () => {
  it('济州岛 23 个原事项均与映射和服务端范围一致，错选旅行、夹带账本或越界事项被拒绝', () => {
    const trip = readRepository(process.cwd()).trips.find(t => t.meta.id === 'jeju')!;
    const html = sectionHtml(trip.sections.find(s => s.meta.id === 'prep')!);
    const ids = [...html.matchAll(/data-check-id="([^"]+)"/g)].map(match => match[1]);
    expect(ids).toHaveLength(23);
    expect(ids.sort()).toEqual([...lists.jeju].sort());
    expect(Object.values(aliases).sort()).toEqual(ids);
    const request = { protocol: 1, trip: 'jeju', operation: choice(true) };
    expect(protocols.jeju.request.safeParse(request).success).toBe(true);
    expect(protocols.japan.request.safeParse(request).success).toBe(false);
    expect(protocols.jeju.request.safeParse({ ...request, ledger: {} }).success).toBe(false);
    expect(protocols.japan.request.safeParse({ ...request, trip: 'japan',
      operation: { ...request.operation, item: 'prep-check-toothbrush' } }).success).toBe(false);
    expect(protocols.japan.board.safeParse(emptyBoard('jeju')).success).toBe(false);
  });

  it('首次接入仅取明确状态，保留混合操作和本机资料，未确认的设备不能发送', async () => {
    const trip = fixture('jeju');
    const view = await changeLocalTrip(trip, 'edit', current => ({
      ...current, checklist: { [charger]: false, old: true },
      ledger: { ...current.ledger, settings: { ...current.ledger.settings, fx: { KRW_CNY: 0.005 } } },
      reviews: [{ kind: 'checklist', key: 'unknown', checked: true }],
    }));
    const log = await readPending('jeju');
    expect(log[0].changes.length).toBeGreaterThan(2);
    await expect(enableTrip('jeju', 'a', view.revision - 1)).rejects.toThrow();
    expect(await tripReplica('jeju', 'a')).toBeUndefined();
    await enableTrip('jeju', 'a', view.revision);
    const first = await tripReplica('jeju', 'a');
    expect(first?.queue).toMatchObject([{ item: charger, checked: false, base: 0 }]);
    await enableTrip('jeju', 'a', view.revision);
    expect(await tripReplica('jeju', 'a')).toEqual(first);
    expect(await tripReplica('jeju', 'b')).toBeUndefined();
    const sent = await tripReplica('jeju', 'a', s => { s.sending = s.queue.shift(); });
    const head = reduceBoard(emptyBoard('jeju'), choice(true)).board;
    const result = reduceBoard(head, sent!.sending!);
    expect(result.receipt?.outcome).toBe('conflict');
    await tripReplica('jeju', 'a', state => acknowledge(state, result));
    const resolved = await tripReplica('jeju', 'a', state => edit(state, charger, false, true, 2));
    expect(resolved!.queue).toMatchObject([{ action: 'resolve', checked: false, base: 2 }]);
    expect(await readPending('jeju')).toEqual(log);
    expect(await readLocalTrip(trip)).toMatchObject({ ledger: view.ledger, reviews: view.reviews, checklist: view.checklist });
  });

  it('应用重开收录旧版写入，回执前修改和原操作分开保留，恢复后不重复入队', async () => {
    const trip = fixture('japan');
    const view = await readLocalTrip(trip);
    await enableTrip('japan', 'device', view.revision);
    await saveChecklist(trip, adapter, true);
    const start = await tripReplica('japan', 'device', state => { state.sending = state.queue.shift(); });
    expect(start!.sending).toMatchObject({ item: adapter, checked: true });
    await saveChecklist(trip, adapter, false, true);
    const retry = await tripReplica('japan', 'device', () => {});
    expect(retry!.sending).toEqual(start!.sending);
    const result = reduceBoard(emptyBoard('japan'), retry!.sending!);
    await expect(tripReplica('japan', 'device', state => acknowledge(state, {
      ...result, board: emptyBoard('jeju'),
    }))).rejects.toThrow();
    const next = await tripReplica('japan', 'device', state => acknowledge(state, result));
    expect(next!.queue).toMatchObject([{ item: adapter, base: 1, checked: false }]);
    const final = await tripReplica('japan', 'device', state => {
      state.sending = state.queue.shift();
      acknowledge(state, reduceBoard(result.board, state.sending!));
    });
    expect(final!.board.version).toBe(2);
    expect((await tripReplica('japan', 'device', () => {}))!.queue).toEqual([]);
    expect((await readLocalTrip(trip)).checklist[adapter]).toBe(false);
  });
});
