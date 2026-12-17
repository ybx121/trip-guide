import { z } from 'zod';
import { testConfig } from '../auth/test-site';
import { localTransaction, requestValue } from '../store/local-db';
import { demoBoard, itemIds, op, type DemoResponse, type ItemId, type Operation } from './demo';

const cached = z.strictObject({
  board: demoBoard.optional(),
  sending: op.optional(),
  queue: z.array(op).max(itemIds.length),
});
export type Replica = z.infer<typeof cached>;

export function edit(state: Replica, item: ItemId, checked: boolean, resolve: boolean, expected: number) {
  const current = state.board?.items[item];
  if (!current || current.version !== expected || current.conflict !== resolve) {
    throw new Error('事项已更新，请核对后再试。');
  }
  // Compact only unsent edits. Even a return to the default is an explicit choice.
  const next: Operation = {
    id: crypto.randomUUID(), item, base: current.version, checked, action: resolve ? 'resolve' : 'edit',
  };
  state.queue = [...state.queue.filter(row => row.item !== item), next];
}

export function acknowledge(state: Replica, result: DemoResponse) {
  const { board, receipt } = result;
  const sent = state.sending;
  if ((state.board && state.board.trip !== board.trip) || board.version < (state.board?.version ?? 0) || (receipt?.id !== sent?.id) ||
      (receipt && receipt.version > board.items[sent!.item].version)) {
    throw new Error('清单回执或版本不匹配，保留本机操作。');
  }
  if (receipt && sent) {
    // Only advance the dependent edit to the actual revision confirmed for
    // this operation. The snapshot may include a later edit on another device.
    const dependent = state.queue.find(row => row.item === sent.item);
    if (dependent && (receipt.outcome === 'applied' || receipt.outcome === 'unchanged')) {
      dependent.base = receipt.version;
    }
    delete state.sending;
  }
  state.board = board;
}

export const pendingCount = (state: Replica) => state.queue.length + Number(!!state.sending);
export function desired(state: Replica, item: ItemId) {
  return state.queue.find(row => row.item === item) ?? (state.sending?.item === item ? state.sending : undefined);
}

// A separate, owner- and installation-scoped key in the existing business DB.
// No scanning or conversion of the unrelated pending, views or staging stores.
export function replica(device: string, change?: (state: Replica) => void) {
  const key = ['demo-island/v1', 'test', testConfig.owner, device];
  return localTransaction(['progress'], change ? 'readwrite' : 'readonly', async tx => {
    const store = tx.objectStore('progress');
    const raw = await requestValue(store.get(key));
    const state = cached.parse(raw === undefined ? { queue: [] } : raw);
    if (change) {
      change(state);
      store.put(state, key);
    }
    return state;
  });
}
