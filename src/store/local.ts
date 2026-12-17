import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { ulid } from 'ulid';
import { authSandbox, testLogin } from '../auth/runtime';
import { checklistPrefix } from '../content/checklist';
import type { Trip } from '../content/schema';
import { emptyLedger, type Ledger } from '../ledger/model';
import { localDatabaseName, localStores, localTransaction, readOldLedger, requestValue } from './local-db';
import { canonical, ledgerRecords, mergeLocalLedger, sameValue, validateLedger } from './local-ledger';

export type Checklist = Record<string, boolean>;
export type Review =
  | { kind: 'checklist'; key: string; id?: string; checked: boolean; current?: boolean }
  | { kind: 'ledger'; reason: string; ledger: Ledger };
export type LocalView = { ledger: Ledger; checklist: Checklist; reviews: Review[]; revision: number };
type LegacySnapshot = { ledger?: Ledger; checklist: Checklist };
type Progress = { legacyDigest: string; versions: Record<string, number> };
type Change = { record: string; baseVersion: number; before: unknown; after: unknown };
export type PendingOperation = {
  schemaVersion: 1; opId: string; deviceId: string; tripId: string; sequence: number;
  source: 'edit' | 'legacy' | 'import'; createdAt: string; changes: Change[];
};

const aliases = new Map<string, Record<string, string>>();
const migrations = new Map<string, Promise<void>>();
const activeWrites = new Set<Promise<unknown>>();
let persistenceRequested = false;
export const localEvents = new EventTarget();
const channel = typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined'
  ? new BroadcastChannel(localDatabaseName) : undefined;
channel?.addEventListener('message', event => {
  if (typeof event.data === 'string') localEvents.dispatchEvent(new CustomEvent('change', { detail: event.data }));
});
export function registerChecklistAliases(trip: string, mapping: Record<string, string> = {}) {
  aliases.set(trip, mapping);
}
export function notify(trip: string) {
  localEvents.dispatchEvent(new CustomEvent('change', { detail: trip }));
  try { channel?.postMessage(trip); } catch { /* Focus refresh still reads the committed view. */ }
}

function requestPersistence() {
  if (persistenceRequested || typeof navigator === 'undefined') return;
  persistenceRequested = true;
  void navigator.storage?.persist?.().catch(() => {});
}

const blankView = (trip: Trip): LocalView => ({ ledger: emptyLedger(trip), checklist: {}, reviews: [], revision: 0 });
const keyRange = (trip: string) => IDBKeyRange.bound([trip, 0], [trip, Number.MAX_SAFE_INTEGER]);
const snapshotDigest = (snapshot: LegacySnapshot) => bytesToHex(sha256(new TextEncoder().encode(canonical(snapshot))));

function remember<T>(promise: Promise<T>) {
  activeWrites.add(promise);
  return promise.finally(() => activeWrites.delete(promise));
}
export async function flushLocalWrites() {
  while (activeWrites.size) {
    if (!(await Promise.allSettled(activeWrites)).every(result => result.status === 'fulfilled')) return false;
  }
  return true;
}

async function legacySnapshot(trip: Trip): Promise<LegacySnapshot> {
  if (authSandbox && (!testLogin || trip.id !== 'jeju')) return { checklist: {} };
  const [raw, checklist] = await Promise.all([testLogin ? undefined : readOldLedger(trip.id), Promise.resolve().then(() => {
    const values: Checklist = {};
    if (typeof window !== 'undefined' || typeof localStorage !== 'undefined') {
      const storage = localStorage;
      // Test fixtures have their own namespace, even on the test origin.
      const prefix = (testLogin ? 'auth-test/' : '') + checklistPrefix(trip.id);
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index);
        if (!key?.startsWith(prefix)) continue;
        const value = storage.getItem(key);
        if (value === null) continue;
        if (value !== '0' && value !== '1') throw new Error('旧清单含无效状态，请保留原有网站数据');
        values[key.slice(prefix.length)] = value === '1';
      }
    }
    return values;
  })]);
  return { ledger: raw === undefined ? undefined : validateLedger(raw, trip.id), checklist };
}

function uniqueReviews(reviews: Review[]) {
  return [...new Map(reviews.map(review => [canonical(review), review])).values()];
}

export function mergeLocalInput(view: LocalView, defaults: Ledger, input: {
  ledger?: Ledger; checklist?: Checklist; legacyChecklist?: Checklist; reviews?: Review[];
}, previous?: LegacySnapshot): LocalView {
  const checklist = { ...view.checklist };
  const reviews = [...view.reviews, ...input.reviews ?? []];
  const applyCheck = (key: string, id: string | undefined, checked: boolean, base?: boolean) => {
    const current = id && Object.hasOwn(checklist, id) ? checklist[id] : undefined;
    if (!id || (current !== undefined && current !== checked && current !== base)) {
      reviews.push({ kind: 'checklist', key, id, checked, current });
    } else checklist[id] = checked;
  };
  const mapping = aliases.get(defaults.trip);
  for (const [key, checked] of Object.entries(input.legacyChecklist ?? {})) {
    if (previous?.checklist[key] === checked && Object.hasOwn(previous.checklist, key)) continue;
    applyCheck(key, mapping && Object.hasOwn(mapping, key) ? mapping[key] : undefined, checked, previous?.checklist[key]);
  }
  for (const [id, checked] of Object.entries(input.checklist ?? {})) applyCheck(id, id, checked);

  let ledger = view.ledger;
  if (input.ledger && !sameValue(input.ledger, previous?.ledger)) {
    if (sameValue(ledger, defaults) && !previous?.ledger) {
      ledger = input.ledger;
    } else {
      const merged = mergeLocalLedger(ledger, input.ledger, defaults, previous?.ledger);
      try {
        ledger = validateLedger(merged.ledger, defaults.trip);
        if (merged.conflicts.length) reviews.push({ kind: 'ledger', reason: merged.conflicts.join('、'), ledger: input.ledger });
      } catch (error) {
        if (!previous) throw error;
        reviews.push({ kind: 'ledger', reason: error instanceof Error ? error.message : '账本需要核对', ledger: input.ledger });
      }
    }
  }
  return { ...view, ledger, checklist, reviews: uniqueReviews(reviews) };
}

async function commit(
  transaction: IDBTransaction, trip: string, current: LocalView, next: LocalView, progress: Progress,
  source: PendingOperation['source'], force = false,
) {
  const before = ledgerRecords(current.ledger), after = ledgerRecords(next.ledger);
  for (const [id, checked] of Object.entries(current.checklist)) before.set('checklist/' + id, checked);
  for (const [id, checked] of Object.entries(next.checklist)) after.set('checklist/' + id, checked);
  const changes: Change[] = [];
  for (const record of new Set([...before.keys(), ...after.keys()])) {
    if (!sameValue(before.get(record), after.get(record))) changes.push({
      record, before: before.get(record) ?? null, after: after.get(record) ?? null,
      baseVersion: progress.versions[record] ?? 0,
    });
  }
  if (!force && !changes.length && sameValue(current.reviews, next.reviews)) return false;
  next.revision = current.revision + 1;
  if (changes.length) {
    const store = transaction.objectStore('progress');
    const stored: string | undefined = await requestValue(store.get('device'));
    const deviceId = stored ?? ulid();
    if (!stored) store.add(deviceId, 'device');
    const operation: PendingOperation = {
      schemaVersion: 1, opId: ulid(), deviceId, tripId: trip, sequence: next.revision,
      source, createdAt: new Date().toISOString(), changes,
    };
    transaction.objectStore('pending').add(operation, [trip, operation.sequence]);
    for (const { record } of changes) progress.versions[record] = operation.sequence;
  }
  transaction.objectStore('views').put(next, trip);
  transaction.objectStore('progress').put(progress, [trip]);
  return !!changes.length || !sameValue(current.reviews, next.reviews);
}

const readProgress = (trip: string) => localTransaction(['progress'], 'readonly', async transaction =>
  await requestValue(transaction.objectStore('progress').get([trip])) as Progress | undefined);

async function migrate(trip: Trip) {
  const defaults = emptyLedger(trip);
  for (;;) {
    const observed = await readProgress(trip.id);
    const snapshot = await legacySnapshot(trip).catch(error => {
      throw new Error('无法读取原有本机资料，请重试', { cause: error });
    });
    const digest = snapshotDigest(snapshot);
    if (observed?.legacyDigest === digest) return;
    const result = await localTransaction(localStores, 'readwrite', async transaction => {
      const progressStore = transaction.objectStore('progress');
      const staging = transaction.objectStore('staging');
      const [current, progress] = await Promise.all([
        requestValue(transaction.objectStore('views').get(trip.id)) as Promise<LocalView | undefined>,
        requestValue(progressStore.get([trip.id])) as Promise<Progress | undefined>,
      ]);
      if (progress?.legacyDigest === digest) return { changed: false };
      // Resample if another tab reconciled the old source after our read began.
      if (progress?.legacyDigest !== observed?.legacyDigest) return undefined;
      const previous: LegacySnapshot | undefined = progress && await requestValue(staging.get([trip.id, progress.legacyDigest]));
      if (progress && (!previous || snapshotDigest(previous) !== progress.legacyDigest)) {
        throw new Error('本机迁移快照无法校验，请保留原有资料');
      }
      const base = current ?? blankView(trip);
      const next = mergeLocalInput(base, defaults, { ledger: snapshot.ledger, legacyChecklist: snapshot.checklist }, previous);
      staging.put(snapshot, [trip.id, digest]);
      const changed = await commit(transaction, trip.id, base, next, { legacyDigest: digest, versions: progress?.versions ?? {} }, 'legacy', true);
      return { changed };
    });
    if (result) {
      if (result.changed) { notify(trip.id); requestPersistence(); }
      return;
    }
  }
}

function prepare(trip: Trip) {
  const running = migrations.get(trip.id);
  if (running) return running;
  const task = remember(migrate(trip).finally(() => migrations.delete(trip.id)));
  migrations.set(trip.id, task);
  return task;
}

export async function readLocalTrip(trip: Trip) {
  let migrationError: Error | undefined;
  try { await prepare(trip); }
  catch (error) { migrationError = error instanceof Error ? error : new Error('无法复查原有本机资料，请重试'); }
  return localTransaction(['views', 'pending'], 'readonly', async transaction => {
    const [view, pendingCount] = await Promise.all([
      requestValue(transaction.objectStore('views').get(trip.id)) as Promise<LocalView | undefined>,
      requestValue(transaction.objectStore('pending').count(keyRange(trip.id))),
    ]);
    if (!view) throw migrationError ?? new Error('本机资料未完成初始化，请重试');
    return { ...view, pendingCount, migrationError };
  });
}

export function readPending(trip: string) {
  return localTransaction(['pending'], 'readonly', async transaction =>
    await requestValue(transaction.objectStore('pending').getAll(keyRange(trip))) as PendingOperation[]);
}

export function changeLocalTrip(trip: Trip, source: 'edit' | 'import', mutate: (current: LocalView) => LocalView) {
  return remember((async () => {
    await prepare(trip);
    const { next, changed } = await localTransaction(['views', 'pending', 'progress'], 'readwrite', async transaction => {
      const [current, progress] = await Promise.all([
        requestValue(transaction.objectStore('views').get(trip.id)) as Promise<LocalView>,
        requestValue(transaction.objectStore('progress').get([trip.id])) as Promise<Progress>,
      ]);
      if (!current || !progress) throw new Error('本机资料未完成初始化，请重试');
      const next = mutate(current);
      const changed = await commit(transaction, trip.id, current, next, progress, source);
      return { next, changed };
    });
    if (changed) { notify(trip.id); requestPersistence(); }
    return next;
  })());
}

export function saveChecklist(trip: Trip, id: string, checked: boolean, original?: boolean) {
  return changeLocalTrip(trip, 'edit', view => {
    const current = Object.hasOwn(view.checklist, id) ? view.checklist[id] : undefined;
    if (current !== original && current !== checked) throw new Error('清单已在另一页面修改，请核对后重试');
    return { ...view, checklist: { ...view.checklist, [id]: checked } };
  });
}

export function resolveChecklistReview(trip: Trip, review: Extract<Review, { kind: 'checklist' }>, match?: {
  id: string; original?: boolean;
}) {
  return changeLocalTrip(trip, 'edit', view => {
    const index = view.reviews.findIndex(candidate => sameValue(candidate, review));
    if (index < 0) throw new Error('待核对项目已变动，请重新读取');
    if (match && (Object.hasOwn(view.checklist, match.id) ? view.checklist[match.id] : undefined) !== match.original) {
      throw new Error('清单状态已变动，请重新核对');
    }
    return {
      ...view,
      checklist: match ? { ...view.checklist, [match.id]: review.checked } : view.checklist,
      reviews: view.reviews.filter((_, i) => i !== index),
    };
  });
}
