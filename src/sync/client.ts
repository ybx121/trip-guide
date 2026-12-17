import { localIdentity, RequestError } from '../auth/client';
import { acknowledge, pendingCount, replica } from './store';

const syncEvents = new EventTarget();
let channel: BroadcastChannel | undefined;
function notify() { syncEvents.dispatchEvent(new Event('change')); }

export function onReplicaChange(listener: () => void, signal: AbortSignal) {
  if (!channel && typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel('demo-island/test/v1');
    channel.addEventListener('message', notify);
  }
  syncEvents.addEventListener('change', listener, { signal });
}

export function announce() {
  notify();
  channel?.postMessage('changed');
}

let retry: number | undefined;
let delay = 1000;
let running: Promise<void> | undefined;
let requested = false;
let readRequested = false;
export const activity = { busy: false, issue: '' };

async function reconcile(read: boolean) {
  const api = localIdentity()?.checklist;
  const device = await api?.current();
  if (!api || !device || !navigator.onLine) return;
  if (!read && !pendingCount(await replica(device))) return;
  await navigator.locks.request('demo-island/test/v1', async () => {
    activity.busy = true;
    activity.issue = '';
    notify();
    do {
      const state = await replica(device, draft => {
        if (!draft.sending && draft.queue.length) draft.sending = draft.queue.shift();
      });
      if (!state.sending && !read) break;
      const result = await api.exchange(device, state.sending);
      const saved = await replica(device, draft => acknowledge(draft, result));
      if (result.receipt?.outcome === 'stale') activity.issue = '其他设备已处理该冲突，已保留最新结果。';
      announce();
      read = false;
      if (!pendingCount(saved)) break;
    } while (navigator.onLine);
  });
}

export function sync(read = true): Promise<void> {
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
export function resumeChecklist() {
  const resume = () => { if (!document.hidden && navigator.onLine) void sync(false); };
  window.addEventListener('online', resume);
  window.addEventListener('pageshow', resume);
  document.addEventListener('visibilitychange', resume);
  resume();
}

// A streamed wakeup never carries data. Read once after each handshake and
// once per change. Keep the connection only while the test panel is visible.
export function subscribe(device: string, signal: AbortSignal, status: (live: boolean) => void) {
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
      const reader = await api.subscribe(device, active.signal);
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
