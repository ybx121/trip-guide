import { z } from 'zod';
import { localIdentity, RequestError } from '../../auth/client';
import { testConfig } from '../../auth/test-site';
import { localTransaction, requestValue } from '../../store/local-db';
import { sameValue } from '../../store/local-ledger';
import { approved, snapshot } from './history-plan';
import { historyCommand, historyReceipt, historyView, type HistoryCommand } from './history-protocol';

const name = 'test-history/v1';
const schema = z.strictObject({
  view: historyView.optional(), pending: historyCommand.optional(), receipt: historyReceipt.optional(), stale: z.boolean(),
});
type State = z.infer<typeof schema>;
export function historyState(device: string, change?: (state: State) => void) {
  const key = [name, 'test', testConfig.owner, device];
  return localTransaction(['progress'], change ? 'readwrite' : 'readonly', async tx => {
    const store = tx.objectStore('progress');
    const raw = await requestValue(store.get(key));
    const state = schema.parse(raw === undefined ? { stale: false } : raw);
    if (change) {
      change(state);
      store.put(schema.parse(state), key);
    }
    return state;
  });
}

export const historyEvents = new EventTarget();
const notify = () => historyEvents.dispatchEvent(new Event('change'));
const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(name);
channel?.addEventListener('message', notify);
function announce() { notify(); channel?.postMessage('changed'); }

export async function queueHistory(device: string, command: HistoryCommand) {
  if (await localIdentity()?.checklist?.current() !== device) throw new Error('请重新登录。');
  await historyState(device, state => {
    if (!state.view || state.pending || !approved(state.view, command)) throw new Error('请重新核对历史副本。');
    state.pending = command;
    state.stale = false;
  });
  announce();
  void syncHistory(false);
}

let retry: number | undefined;
let delay = 1000;
export const activity = { busy: false, issue: '' };
async function exchange(device: string, pull: boolean) {
  const send = localIdentity()?.exchangeHistory;
  if (!send || !navigator.onLine) return;
  const { pending } = await historyState(device);
  if (!pull && !pending) return;
  activity.busy = true;
  activity.issue = '';
  notify();
  let stale = false;
  const { view, receipt } = await send(device, pending).catch(error => {
    if (!pending || !(error instanceof RequestError) || error.code !== 'stale_history') throw error;
    stale = true;
    return send(device);
  });
  if (!sameValue(view, snapshot(view.revision, view.role)) ||
      (pending && !stale ? !receipt || receipt.id !== pending.id || receipt.source !== pending.source ||
        receipt.revision !== Math.min(pending.basis + 1, 2) ||
        receipt.outcome !== (pending.basis === 2 ? 'unchanged' : 'applied') : receipt !== null)) {
    throw new RequestError('wrong_environment');
  }
  await historyState(device, state => {
    if (view.revision < (state.view?.revision ?? 0)) throw new RequestError('wrong_environment');
    if (pending) {
      if (!sameValue(state.pending, pending)) throw new RequestError('operation_mismatch');
      delete state.pending;
      state.stale = stale;
      state.receipt = receipt ?? undefined;
    }
    state.view = view;
  });
  announce();
}

// Serialise across tabs. Only an explicit confirmation creates a pending request.
// Do not refresh the basis, pick another member or replace its ID on retry.
export async function syncHistory(pull = true) {
  if (!navigator.onLine) return;
  try {
    await navigator.locks.request(name, async () => {
      const device = await localIdentity()?.checklist?.current();
      if (!device) return;
      await exchange(device, pull);
      delay = 1000;
    });
  } catch (error) {
    const code = error instanceof RequestError ? error.code : '';
    if (code === 'session_inactive') {
      activity.issue = '会话失效，请重新登录。';
      localIdentity()?.events.dispatchEvent(new Event('change'));
    } else if (code === 'synthetic_limit') activity.issue = '本次历史副本测试已达上限。';
    else if (code === 'auth_unavailable' || code === 'busy') {
      activity.issue = '暂未收到确认，请稍后重试。';
      clearTimeout(retry);
      retry = window.setTimeout(() => void syncHistory(false), delay);
      delay = Math.min(60_000, 2 * delay);
    } else activity.issue = '无法核对历史副本，已暂停本次操作。';
  } finally {
    activity.busy = false;
    notify();
  }
}

export function resumeHistory() {
  const resume = () => { if (!document.hidden) void syncHistory(false); };
  localIdentity()?.events.addEventListener('change', resume);
  window.addEventListener('online', resume);
  window.addEventListener('pageshow', resume);
  document.addEventListener('visibilitychange', resume);
  resume();
}
