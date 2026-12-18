import { localIdentity, RequestError } from '../auth/client';
import { acknowledge, pendingCount, replica, type Replica } from './store';
import { localEvents } from '../store/local';
import { type Scope, type TestTrip, testTrips } from './demo';
import { tripReplica } from './trip-store';

type Storage = (device: string, change?: (draft: Replica) => void) => Promise<Replica | undefined>;

function createSync(trip: Scope, storage: Storage) {
  const syncEvents = new EventTarget();
  let channel: BroadcastChannel | undefined;
  function notify() { syncEvents.dispatchEvent(new Event('change')); }

  function onReplicaChange(listener: () => void, signal: AbortSignal) {
    if (!channel && typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(trip + '/test/v1');
      channel.addEventListener('message', notify);
    }
    syncEvents.addEventListener('change', listener, { signal });
  }

  function announce() {
    notify();
    channel?.postMessage('changed');
  }

  let retry: number | undefined;
  let delay = 1000;
  let running: Promise<void> | undefined;
  let requested = false;
  let readRequested = false;
  const activity = { busy: false, issue: '' };

  async function reconcile(read: boolean) {
    const api = localIdentity()?.checklist;
    const device = await api?.current();
    if (!api || !device) return;
    const existing = await storage(device, trip === 'demo-island' ? undefined : () => {});
    if (!existing || !navigator.onLine || (!read && !pendingCount(existing))) return;
    await navigator.locks.request(trip + '/test/v1', async () => {
      activity.busy = true;
      activity.issue = '';
      notify();
      do {
        const state = await storage(device, draft => {
          if (!draft.sending && draft.queue.length) draft.sending = draft.queue.shift();
        });
        if (!state || (!state.sending && !read)) break;
        const result = await api.exchange(trip, device, state.sending);
        const saved = await storage(device, draft => acknowledge(draft, result));
        if (result.receipt?.outcome === 'stale') activity.issue = '其他设备已处理该冲突，已保留最新结果。';
        announce();
        read = false;
        if (!saved || !pendingCount(saved)) break;
      } while (navigator.onLine);
    });
  }

  function sync(read = true): Promise<void> {
    requested = true;
    readRequested ||= read;
    if (running) return running;
    clearTimeout(retry);
    running = (async () => {
      while (requested) {
        requested = false;
        const pull = readRequested;
        readRequested = false;
        try {
          await reconcile(pull);
          delay = 1000;
        } catch (error) {
          if (error instanceof RequestError && error.code === 'session_inactive') {
            activity.issue = error.message;
            localIdentity()?.events.dispatchEvent(new Event('change'));
          } else {
            activity.issue = '同步未完成，本机操作已保留。';
            if (navigator.onLine) {
              retry = window.setTimeout(() => void sync(pull), delay + Math.random() * 400);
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

  // Resume only an existing outbox on startup, not arbitrary trip content.
  function resumeChecklist() {
    if (trip !== 'demo-island') {
      localEvents.addEventListener('change', e => {
        if ((e as CustomEvent).detail === trip) void sync(false);
      });
      localIdentity()?.events.addEventListener('change', () => void sync(false));
    }
    const resume = () => { if (!document.hidden) void sync(false); };
    window.addEventListener('online', resume);
    window.addEventListener('pageshow', resume);
    document.addEventListener('visibilitychange', resume);
    resume();
  }

  const subscribe = (device: string, signal: AbortSignal, status: (live: boolean) => void) =>
    listenForChanges(trip, device, signal, status, sync);
  return { onReplicaChange, announce, activity, sync, subscribe, resumeChecklist };
}

const demo = createSync('demo-island', replica);
export const { onReplicaChange, announce, activity, sync, subscribe } = demo;
const forTrip = (trip: TestTrip) => createSync(trip, (device, change) => tripReplica(trip, device, change));
export const tripSync = { jeju: forTrip('jeju'), japan: forTrip('japan') };
export function resumeChecklist() {
  demo.resumeChecklist();
  for (const trip of testTrips) tripSync[trip].resumeChecklist();
}

// A streamed wakeup never carries data. Read once after each handshake and
// once per change. Keep the connection only while the test panel is visible.
export function listenForChanges(trip: Scope, device: string, signal: AbortSignal,
  status: (live: boolean) => void, sync: () => void, ledger = false) {
  let controller: AbortController | undefined;
  let reconnect: number | undefined;
  let backoff = 1000;
  const stop = () => {
    clearTimeout(reconnect);
    controller?.abort();
    controller = undefined;
    status(false);
  };
  const start = async () => {
    const api = localIdentity()?.checklist;
    if (signal.aborted || !api || !navigator.onLine || document.hidden || controller) return;
    const active = controller = new AbortController();
    const timeout = setTimeout(() => active.abort(), 10_000);
    try {
      const reader = await api.subscribe(trip, device, active.signal, ledger);
      clearTimeout(timeout);
      try {
        while (!active.signal.aborted) {
          const chunk = await reader.read();
          if (chunk.done || active.signal.aborted) break;
          backoff = 1000;
          status(true);
          void sync();
        }
      } finally { await reader.cancel().catch(() => {}); }
    } catch (error) {
      if (error instanceof RequestError && error.code === 'session_inactive') {
        localIdentity()?.events.dispatchEvent(new Event('change'));
        return;
      }
    } finally {
      clearTimeout(timeout);
      if (controller === active) {
        stop();
        if (!signal.aborted && navigator.onLine && !document.hidden) {
          reconnect = window.setTimeout(start, backoff + Math.random() * 400);
          backoff = Math.min(60_000, backoff * 2);
        }
      }
    }
  };
  signal.addEventListener('abort', stop, { once: true });
  window.addEventListener('offline', stop, { signal });
  window.addEventListener('online', start, { signal });
  document.addEventListener('visibilitychange', () => document.hidden ? stop() : void start(), { signal });
  void start();
}
