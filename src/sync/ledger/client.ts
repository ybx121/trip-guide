import { z } from 'zod';
import { localIdentity, RequestError } from '../../auth/client';
import { testConfig } from '../../auth/test-site';
import { localTransaction, requestValue } from '../../store/local-db';
import { testTrips, type TestTrip } from '../demo';
import { commandSchema, ledgerBook, type Command, type Snapshot } from './protocol';

type State = { book?: Snapshot; queue: Command[] };
export function ledgerState(trip: TestTrip, device: string, change?: (state: State) => void) {
  const key = ['test-ledger/v1', 'test', testConfig.owner, device, trip];
  const schema = z.strictObject({ book: ledgerBook(trip).optional(), queue: z.array(commandSchema).max(3) });
  return localTransaction(['progress'], change ? 'readwrite' : 'readonly', async tx => {
    const store = tx.objectStore('progress');
    const raw = await requestValue(store.get(key));
    const state = schema.parse(raw === undefined ? { queue: [] } : raw);
    if (change) {
      change(state);
      store.put(schema.parse(state), key);
    }
    return state;
  });
}

// Never overwrite an unacknowledged command. A timeout can mean that D1
// committed the operation and only the response was lost.
export function enqueue(state: State, command: Command, online: boolean) {
  const { book, queue } = state;
  if (!book) throw new Error('请先联网获取合成账本。');
  if ('slot' in command) {
    const entry = book.entries.find(e => e.slot === command.slot);
    if (book.deleted.includes(command.slot) || (entry?.version ?? 0) !== command.base ||
        book.conflicts.some(c => c.slot === command.slot) ||
        queue.some(c => !('slot' in c) || c.slot === command.slot)) {
      throw new Error('这笔账已更新，请核对后再操作。');
    }
  } else {
    // Only a live confirmation can initiate a decision. Persist its exact
    // request until acknowledged. Never rebase onto a new suggestion.
    if (!online || queue.length || command.basis !== book.revision ||
        (command.kind !== 'resolve' && book.conflicts.length)) {
      throw new Error('请联网同步后重新确认。');
    }
  }
  queue.push(command);
}

function createLedgerSync(trip: TestTrip) {
  const name = 'test-ledger/v1/' + trip;
  const activity = { busy: false, issue: '' };
  const events = new EventTarget();
  const notify = () => events.dispatchEvent(new Event('change'));
  const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(name);
  channel?.addEventListener('message', notify);
  const announce = () => { notify(); channel?.postMessage('changed'); };
  let running: Promise<void> | undefined;
  let requested = false;
  let read = false;
  let retry: number | undefined;
  let delay = 1000;

  async function reconcile(pull: boolean) {
    const api = localIdentity();
    const device = await api?.checklist?.current();
    const exchange = api?.exchangeLedger;
    if (!device || !exchange || !navigator.onLine) return;
    if (!pull && !(await ledgerState(trip, device)).queue.length) return;
    await navigator.locks.request(name, async () => {
      activity.busy = true;
      activity.issue = '';
      notify();
      while (navigator.onLine) {
        const command = (await ledgerState(trip, device)).queue[0];
        if (!command && !pull) return;
        try {
          const { book, receipt } = await exchange(trip, device, command);
          await ledgerState(trip, device, state => {
            if (book.revision < (state.book?.revision ?? 0) || receipt?.id !== command?.id ||
                (command && state.queue[0]?.id !== command.id)) throw new Error('回执或版本不一致');
            if (command) state.queue.shift();
            state.book = book;
          });
          pull = false;
        } catch (error) {
          if (!command || !(error instanceof RequestError) || error.code !== 'stale_ledger') throw error;
          // The server definitively rejected this basis. Refresh before
          // removing it, so the stale choice never becomes actionable again.
          const { book, receipt } = await exchange(trip, device);
          await ledgerState(trip, device, state => {
            if (receipt || book.revision < (state.book?.revision ?? 0) || state.queue[0]?.id !== command.id) {
              throw new Error('无法核对最新版本');
            }
            state.queue.shift();
            state.book = book;
          });
          activity.issue = '版本已变化，上次操作未生效，请重新核对。';
          pull = false;
        }
        announce();
      }
    });
  }

  function sync(pull = true): Promise<void> {
    requested = true;
    read ||= pull;
    if (running) return running;
    clearTimeout(retry);
    running = (async () => {
      while (requested) {
        requested = false;
        const refresh = read;
        read = false;
        try {
          await reconcile(refresh);
          delay = 1000;
        } catch (error) {
          const code = error instanceof RequestError ? error.code : '';
          if (code === 'session_inactive') {
            activity.issue = '会话失效，请重新登录。';
            localIdentity()?.events.dispatchEvent(new Event('change'));
          } else if (code === 'operation_mismatch' || code === 'synthetic_limit' || code === 'wrong_environment') {
            activity.issue = code === 'synthetic_limit' ? '已达到这次合成测试的操作上限。' : '无法核对操作或环境，已暂停补传。';
          } else {
            activity.issue = '未能确认同步，本机操作已保留。';
            if (navigator.onLine) {
              retry = window.setTimeout(() => void sync(refresh || read), delay + Math.random() * 400);
              delay = Math.min(60_000, delay * 2);
            }
          }
          break;
        }
      }
    })().finally(() => {
      running = undefined;
      activity.busy = false;
      notify();
    });
    return running;
  }

  async function submit(device: string, command: Command) {
    await ledgerState(trip, device, state => enqueue(state, command, navigator.onLine));
    announce();
    if (navigator.onLine) void sync(false);
  }
  return { activity, events, sync, submit };
}

export const ledgerSync = { jeju: createLedgerSync('jeju'), japan: createLedgerSync('japan') };

export function resumeLedgers() {
  const resume = () => {
    if (navigator.onLine && !document.hidden) for (const trip of testTrips) void ledgerSync[trip].sync(false);
  };
  localIdentity()?.events.addEventListener('change', resume);
  window.addEventListener('online', resume);
  window.addEventListener('pageshow', resume);
  document.addEventListener('visibilitychange', resume);
  resume();
}
