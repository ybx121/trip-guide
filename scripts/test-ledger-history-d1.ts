// Test-only D1 round trip in the disposable Miniflare directory. No live
// migration or new command in the Pages / Worker protocol.
import assert from 'node:assert/strict';
import { localWorker } from './support/local-worker';
import { emptyHistory, historicalCopy, mappedCopy } from '../src/sync/ledger/history-samples';
import { canonical } from '../src/store/local-ledger';
import { checkedBaseline } from '../src/sync/ledger/amount';
import { commitHistory, historyTotals, previewHistory, type HistoryBatch, type HistoryPreview, type HistoryReceipt } from '../src/sync/ledger/historical';

const api = await localWorker();
try {
  await api.migrate();
  const db = await api.database();
  await db.batch([
    db.prepare(`CREATE TABLE rehearsal_snapshot (
      scope TEXT, revision INTEGER, ledger TEXT NOT NULL, PRIMARY KEY(scope, revision))`),
    db.prepare(`CREATE TABLE rehearsal_receipt (
      scope TEXT, source TEXT, through INTEGER, digest TEXT NOT NULL CHECK(length(digest)=64),
      revision INTEGER NOT NULL, PRIMARY KEY(scope, source, through))`),
  ]);

  const start = emptyHistory();
  const scope = canonical(start.scope);
  const pad = historicalCopy('pad'), pc = mappedCopy();
  // The DB exercise covers just these two frozen synthetic inputs. Keep the
  // full in-memory Book for replay metadata, and verify the stored ledger independently.
  let head = start;
  async function save(batch: HistoryBatch, preview: HistoryPreview, interrupt = false) {
    const { book, receipt } = commitHistory(head, batch, preview);
    await db.batch([
      ...(book === head ? [] : [db.prepare('INSERT INTO rehearsal_snapshot VALUES (?,?,?)')
        .bind(scope, book.revision, canonical(book.ledger))]),
      db.prepare('INSERT INTO rehearsal_receipt VALUES (?,?,?,?,?)')
        .bind(scope, receipt.source, receipt.through, interrupt ? '' : receipt.digest, receipt.revision),
    ]);
    head = book;
  }
  await save(pad, previewHistory(head, pad));
  const approved = previewHistory(head, pc);
  await assert.rejects(save(pc, approved, true), /CHECK constraint/);
  assert.equal(await db.prepare('SELECT MAX(revision) AS n FROM rehearsal_snapshot').first('n'), 1);
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM rehearsal_receipt').first('n'), 1);
  await save(pc, approved);
  const again = { ...pc, source: 'other-installation' };
  await save(again, previewHistory(head, again));
  await api.restart();

  const reopened = await api.database();
  const saved = await reopened.prepare('SELECT revision,ledger FROM rehearsal_snapshot WHERE scope=? ORDER BY revision DESC LIMIT 1')
    .bind(scope).first<{ revision: number; ledger: string }>();
  assert.equal(saved?.revision, 2);
  const restored = checkedBaseline(JSON.parse(saved.ledger), start.scope.trip);
  assert.equal(canonical(restored), canonical(head.ledger));
  assert.deepEqual(historyTotals(restored), approved.totals);
  assert.equal(approved.totals.fen, 89864);
  const receipts = await reopened.prepare('SELECT source,through,digest,revision FROM rehearsal_receipt WHERE scope=?')
    .bind(scope).all<HistoryReceipt>();
  assert.equal(receipts.results.length, 3);
  const prior = receipts.results.find(row => row.source === pc.source);
  assert.ok(prior);
  const replay = commitHistory(head, pc, approved, prior);
  assert.equal(replay.book, head);
  assert.equal(replay.receipt.revision, 2);
  for (const table of ['test_ledger_events', 'test_ledger_receipts']) {
    assert.equal(await reopened.prepare('SELECT COUNT(*) AS n FROM ' + table).first('n'), 0);
  }
  console.log('本地 D1 通过回滚、重复导入与重启复查，27 笔消费、1 笔结清、2 个版本、3 份回执，原合成账本表为空');
} finally {
  await api.dispose();
}
