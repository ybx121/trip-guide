// Local test transport only. No account, app database, HTTP or Worker dependency.
import {
  commitOperation, digest, enqueue, receive, type Action, type Book, type Operation, type Receipt, type Replica,
} from '../../src/sync/ledger/replay';
import { commitDecision, decisionRequest, type Choice, type Decision } from '../../src/sync/ledger/decisions';
import { sameValue } from '../../src/store/local-ledger';
import { commitHistory, previewHistory, type HistoryBatch, type HistoryPreview, type HistoryReceipt } from '../../src/sync/ledger/historical';

function request<T>(input: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    input.onsuccess = () => resolve(input.result);
    input.onerror = () => reject(input.error);
  });
}

// Close on each transaction so that a later run cannot rely on in-memory state.
async function run<T>(name: string, mode: IDBTransactionMode, work: (s: IDBObjectStore) => Promise<T>) {
  const input = indexedDB.open('synthetic-ledger-lab-' + name, 1);
  input.onupgradeneeded = () => input.result.createObjectStore('data');
  const db = await request(input);
  try {
    const tx = db.transaction('data', mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error('合成账本事务中断'));
    });
    const result = work(tx.objectStore('data')).catch(error => {
      try { tx.abort(); } catch { /* already aborted */ }
      throw error;
    });
    return (await Promise.all([result, done]))[0];
  } finally { db.close(); }
}

async function read<T>(store: IDBObjectStore, key: string): Promise<T> {
  const value = await request(store.get(key));
  if (value === undefined) throw new Error('未初始化的合成账本');
  return value;
}

export class LedgerLab {
  constructor(readonly name: string) {}
  private offline = new Set<string>();

  setOnline(id: string, online: boolean) {
    if (online) this.offline.delete(id);
    else this.offline.add(id);
  }

  private online(id: string) {
    return !this.offline.has(id) && globalThis.navigator?.onLine !== false;
  }

  private device(id: string) { return this.name + '-device-' + id; }

  async seed(book: Book) {
    await run(this.name, 'readwrite', store => request(store.add(book, 'head')));
  }

  async inspect() {
    return run(this.name, 'readonly', async store => ({
      book: await read<Book>(store, 'head'), receipts: await request(store.count()) - 1,
    }));
  }

  async preview(batch: HistoryBatch) {
    return previewHistory((await this.inspect()).book, batch);
  }

  confirm(batch: HistoryBatch, preview: HistoryPreview) {
    return run(this.name, 'readwrite', async store => {
      const book = await read<Book>(store, 'head');
      const key = ['history', batch.source, batch.through];
      const prior: HistoryReceipt | undefined = await request(store.get(key));
      const reply = commitHistory(book, batch, preview, prior);
      if (reply.book !== book) await request(store.put(reply.book, 'head'));
      if (!prior) await request(store.add(reply.receipt, key));
      return reply;
    });
  }

  async join(id: string) {
    const { book } = await this.inspect();
    const device: Replica = { confirmed: book, view: book, pending: [], reviews: [] };
    receive(device, book);
    await run(this.device(id), 'readwrite', store => request(store.add(device, 'replica')));
  }

  state(id: string) {
    return run(this.device(id), 'readonly', store => read<Replica>(store, 'replica'));
  }

  private update(id: string, change: (r: Replica) => void) {
    return run(this.device(id), 'readwrite', async store => {
      const device = await read<Replica>(store, 'replica');
      change(device);
      await request(store.put(device, 'replica'));
    });
  }

  edit(id: string, action: Action) {
    return this.update(id, device => enqueue(device, action));
  }

  // Receipt and head are separate keys in one real IndexedDB transaction.
  // A lost response is simulated by closing the caller before acknowledge().
  submit(op: Operation | Decision) {
    return run(this.name, 'readwrite', async store => {
      const book = await read<Book>(store, 'head');
      if (!sameValue(book.scope, op.scope)) throw new Error('合成账本范围不符');
      const key = ['receipt', op.opId];
      const hash = digest(op);
      const old: Receipt | undefined = await request(store.get(key));
      if (old) {
        if (old.digest !== hash) throw new Error('同一操作 ID 的请求内容不同');
        return { book, receipt: old };
      }
      const next = 'decision' in op ? commitDecision(book, op) : commitOperation(book, op);
      const receipt: Receipt = { opId: op.opId, digest: hash, outcome: next.outcome, revision: next.book.revision };
      if (next.book !== book) await request(store.put(next.book, 'head'));
      await request(store.add(receipt, key));
      return { book: next.book, receipt };
    });
  }

  acknowledge(id: string, reply: { book: Book; receipt: Receipt }) {
    return this.update(id, device => receive(device, reply.book, reply.receipt));
  }

  async decide(id: string, choice: Choice) {
    const request = decisionRequest(await this.state(id), choice, this.online(id));
    const reply = await this.submit(request);
    await this.update(id, device => receive(device, reply.book));
    return reply;
  }

  async sync(id: string) {
    if (!this.online(id)) throw new Error('设备离线');
    for (;;) {
      const [first] = (await this.state(id)).pending;
      if (!first) break;
      await this.acknowledge(id, await this.submit(first));
    }
    const { book } = await this.inspect();
    await this.update(id, device => receive(device, book));
    return this.state(id);
  }
}
