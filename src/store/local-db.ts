import { testSite } from '../auth/runtime';

const mode = testSite ? 'test' : import.meta.env.MODE;
export const localDatabaseName = mode === 'production' ? 'trip-guide-local' : `trip-guide-local-${mode}`;
export const localStores = ['views', 'pending', 'progress', 'staging'] as const;

const open = (name: string, legacy: boolean) => new Promise<IDBDatabase | undefined>((resolve, reject) => {
  const request = legacy ? indexedDB.open(name) : indexedDB.open(name, 1);
  let absent = false;
  let blocked = false;
  request.onupgradeneeded = () => {
    if (legacy) {
      absent = true;
      request.transaction!.abort();
    } else {
      for (const store of localStores) request.result.createObjectStore(store);
    }
  };
  request.onerror = () => absent ? resolve(undefined) : reject(request.error);
  request.onblocked = () => {
    blocked = true;
    reject(new Error('本机数据库正在被旧页面占用，请关闭其他旅行指南页面后重试'));
  };
  request.onsuccess = () => {
    const database = request.result;
    if (blocked) { database.close(); return; }
    database.onversionchange = () => database.close();
    resolve(database);
  };
});

export const requestValue = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

function completion(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('本机保存中断，可重试'));
  });
}

export async function readOldLedger(trip: string): Promise<unknown> {
  const database = await open('trip-guide-ledger', true);
  if (!database) return undefined;
  try {
    return await requestValue(database.transaction('ledger').objectStore('ledger').get(trip));
  } finally { database.close(); }
}

export async function localTransaction<T>(
  stores: readonly (typeof localStores)[number][],
  mode: IDBTransactionMode,
  work: (transaction: IDBTransaction) => Promise<T>,
) {
  const database = (await open(localDatabaseName, false))!;
  let transaction: IDBTransaction | undefined;
  try {
    transaction = database.transaction([...stores], mode, mode === 'readwrite' ? { durability: 'strict' } : undefined);
    const done = completion(transaction);
    // Attach both rejection handlers before requests can fail and abort the transaction.
    const [result] = await Promise.all([work(transaction).catch(error => {
      try { transaction!.abort(); } catch { /* The browser may already have aborted it. */ }
      throw error;
    }), done]);
    return result;
  } finally { database.close(); }
}
