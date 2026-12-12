import { createStore, get, keys, set, update } from 'idb-keyval';
import { emptyInk, mergeInk, type BackupStamp } from '../ink/merge';
import type { InkBackup, InkSection } from '../ink/schema';

const database = createStore('trip-guide', 'ink');
const recoveryKey = 'trip-guide/ink-recovery-v1';
type Entry = {
  data: InkSection;
  loaded: boolean;
  loading?: Promise<void>;
  pending?: InkSection;
  inFlight?: InkSection;
  timer?: ReturnType<typeof setTimeout>;
  writing?: Promise<void>;
  failed: boolean;
};
type Listener = (data: InkSection, error: boolean) => void;

export class InkStore {
  private entries = new Map<string, Entry>();
  private baselines = new Map<string, InkSection>();
  private listeners = new Map<string, Set<Listener>>();
  private persistRequested = false;

  private entry(key: string) {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { data: emptyInk, loaded: false, failed: false };
      this.entries.set(key, entry);
    }
    return entry;
  }

  current(key: string) {
    const local = this.entry(key).data;
    const baseline = this.baselines.get(key);
    return baseline ? mergeInk(baseline, local) : local;
  }

  published(key: string): InkSection {
    const baseline = this.baselines.get(key);
    if (!baseline) return emptyInk;
    const publishedIds = new Set(baseline.strokes.map(stroke => stroke.id));
    const merged = this.current(key);
    return { strokes: merged.strokes.filter(stroke => publishedIds.has(stroke.id)), deleted: merged.deleted };
  }

  publish(backup: InkBackup) {
    for (const [section, data] of Object.entries(backup.sections)) {
      const key = inkKey(backup.trip, section);
      this.baselines.set(key, data);
      this.notify(key, this.entry(key));
    }
  }
  failed(key: string) { return this.entry(key).failed; }

  private notify(key: string, entry: Entry) {
    const listeners = this.listeners.get(key);
    if (!listeners?.size) return;
    const data = this.current(key);
    for (const listener of listeners) listener(data, entry.failed);
  }

  subscribe(key: string, listener: Listener) {
    const listeners = this.listeners.get(key) ?? new Set();
    this.listeners.set(key, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.listeners.delete(key);
    };
  }

  async load(key: string) {
    const entry = this.entry(key);
    if (entry.loaded) return;
    entry.loading ??= (async () => {
      try {
        const saved = await get<InkSection>(key, database);
        entry.data = mergeInk(saved ?? emptyInk, entry.data);
        entry.loaded = true;
      } catch {
        entry.failed = true;
      } finally {
        entry.loading = undefined;
        this.notify(key, entry);
      }
    })();
    await entry.loading;
  }

  edit(key: string, patch: InkSection) {
    if (!patch.strokes.length && !patch.deleted.length) return;
    const entry = this.entry(key);
    entry.data = mergeInk(entry.data, patch);
    entry.pending = mergeInk(entry.pending ?? emptyInk, patch);
    this.notify(key, entry);
    if (!this.persistRequested && patch.strokes.length) {
      this.persistRequested = true;
      void globalThis.navigator?.storage?.persist?.().catch(() => {});
    }
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => void this.flush(key), 500);
  }

  async flush(key: string): Promise<void> {
    const entry = this.entry(key);
    clearTimeout(entry.timer);
    if (entry.writing) {
      await entry.writing;
      if (!entry.failed && entry.pending) await this.flush(key);
      return;
    }
    if (!entry.pending) return;
    const patch = entry.pending;
    entry.pending = undefined;
    entry.inFlight = patch;
    entry.writing = (async () => {
      try {
        let merged = emptyInk;
        await update<InkSection>(key, current => {
          merged = mergeInk(current ?? emptyInk, patch);
          return merged;
        }, database);
        entry.data = mergeInk(merged, entry.pending ?? emptyInk);
        entry.loaded = true;
        entry.failed = false;
      } catch {
        entry.pending = mergeInk(patch, entry.pending ?? emptyInk);
        entry.failed = true;
      } finally {
        this.notify(key, entry);
      }
    })();
    try { await entry.writing; }
    finally {
      entry.inFlight = undefined;
      entry.writing = undefined;
    }
  }

  async flushAll() {
    await Promise.all([...this.entries.keys()].map(key => this.flush(key)));
    return ![...this.entries.values()].some(entry => entry.pending || entry.inFlight);
  }

  // IndexedDB completion is asynchronous. Only pending writes need a per-tab
  // checkpoint when the browser hides or unloads the page.
  checkpoint() {
    try {
      const journal = [...this.entries].flatMap(([key, entry]) => entry.pending || entry.inFlight
        ? [[key, mergeInk(entry.inFlight ?? emptyInk, entry.pending ?? emptyInk)] as const] : []);
      if (journal.length) sessionStorage.setItem(recoveryKey, JSON.stringify(journal));
      else sessionStorage.removeItem(recoveryKey);
    } catch { /* The pending IndexedDB flush can still succeed without a checkpoint. */ }
  }

  async recover() {
    try {
      const raw = sessionStorage.getItem(recoveryKey);
      if (!raw) return;
      const journal = JSON.parse(raw) as [string, InkSection][];
      for (const [key, patch] of journal) {
        const entry = this.entry(key);
        entry.data = mergeInk(entry.data, patch);
        entry.pending = mergeInk(entry.pending ?? emptyInk, patch);
        this.notify(key, entry);
      }
      await Promise.all(journal.map(([key]) => this.flush(key)));
      if (journal.every(([key]) => !this.failed(key)) && sessionStorage.getItem(recoveryKey) === raw) {
        sessionStorage.removeItem(recoveryKey);
      }
    } catch { /* A malformed checkpoint must not prevent loading saved notes. */ }
  }

  async trip(trip: string) {
    const prefix = `ink/${trip}/`;
    let diskKeys: string[] = [];
    let complete = true;
    try { diskKeys = (await keys(database)).filter((key): key is string => typeof key === 'string' && key.startsWith(prefix)); }
    catch { complete = false; }
    const all = [...new Set([...diskKeys, ...[...this.entries.keys()].filter(key => key.startsWith(prefix))])];
    await Promise.all(all.map(key => this.load(key)));
    return {
      sections: Object.fromEntries(all.map(key => [key.slice(prefix.length), this.current(key)])),
      localSections: Object.fromEntries(all.map(key => [key.slice(prefix.length), this.entry(key).data])),
      complete: complete && all.every(key => !this.failed(key)),
    };
  }

  async lastBackup(trip: string) {
    try { return await get<BackupStamp>('backup/' + trip, database) ?? {}; }
    catch { return {}; }
  }

  markBackup(trip: string, stamp: BackupStamp) {
    return set('backup/' + trip, stamp, database);
  }
}

export const inkStore = new InkStore();
export const inkKey = (trip: string, section: string) => `ink/${trip}/${section}`;
