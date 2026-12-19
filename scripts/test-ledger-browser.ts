import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { chromium, webkit, type Page } from 'playwright';
import type { LedgerLab } from './support/ledger-lab';
import type * as Fixtures from './support/ledger-fixtures';
import type * as HistoryFixtures from '../src/sync/ledger/history-samples';
import type { historyTotals } from '../src/sync/ledger/historical';
import type { balances } from '../src/ledger/model';
import type { proposals } from '../src/sync/ledger/decisions';

declare const lab: LedgerLab;
declare const archive: LedgerLab;
declare const copies: typeof HistoryFixtures;
declare const totals: typeof historyTotals;
declare const data: typeof Fixtures;
declare const rows: typeof balances;
declare const suggestions: typeof proposals;

// Load the actual modules into an intercepted blank page. No app build or HTTP server.
const bundle = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    import { LedgerLab } from './scripts/support/ledger-lab';
    import * as data from './scripts/support/ledger-fixtures';
    import * as copies from './src/sync/ledger/history-samples';
    import { historyTotals } from './src/sync/ledger/historical';
    import { balances } from './src/ledger/model';
    import { proposals } from './src/sync/ledger/decisions';
    Object.assign(window, { lab: new LedgerLab('browser'), data, rows: balances, suggestions: proposals });
    Object.assign(window, { archive: new LedgerLab('historical'), copies, totals: historyTotals });
  ` },
  bundle: true, write: false, platform: 'browser', format: 'iife',
});

const origin = 'http://127.0.0.1/ledger-local-only';
for (const engine of [chromium, webkit]) {
  const profile = await mkdtemp(join(tmpdir(), 'trip-guide-ledger-'));
  const run = async <T>(work: (page: Page) => Promise<T>) => {
    const context = await engine.launchPersistentContext(profile, { headless: true, serviceWorkers: 'block' });
    try {
      await context.route('**/*', route => route.request().url() === origin
        ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>合成账本</title>' })
        : route.abort());
      const page = await context.newPage();
      await page.goto(origin);
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      return await work(page);
    } finally { await context.close(); }
  };
  try {
    const opId = await run(async page => {
      await page.evaluate(async () => {
        await archive.seed(copies.emptyHistory());
        const batch = copies.historicalCopy('pad');
        await archive.confirm(batch, await archive.preview(batch));
        await lab.seed(data.seed());
        await lab.join('pad');
        await lab.join('pc');
      });
      await page.context().setOffline(true);
      return page.evaluate(async () => {
        if (navigator.onLine) throw new Error('浏览器仍在线');
        await lab.edit('pad', { kind: 'create',
          expense: data.expense('a', { currency: 'KRW', amount: 11111, hundredths: 5, fx: .0052 }) });
        return (await lab.state('pad')).pending[0].opId;
      });
    });
    const approved = await run(async page => {
      await page.context().setOffline(true);
      const local = await page.evaluate(async () => {
        const state = await lab.state('pad');
        return [navigator.onLine, state.pending[0].opId, state.view.ledger.schema,
          rows(state.view.ledger).map(r => r.balance), state.confirmed.revision];
      });
      assert.deepEqual(local, [false, opId, 2, [5778, -2889, -2889], 0]);
      await page.context().setOffline(false);
      // Stop the browser after the shared store commits, before the sender acknowledges.
      assert.equal(await page.evaluate(async () => {
        const [op] = (await lab.state('pad')).pending;
        return (await lab.submit(op)).receipt.revision;
      }), 1);
      return page.evaluate(async () => {
        const batch = copies.mappedCopy();
        const preview = await archive.preview(batch);
        await archive.confirm(batch, preview); // Drop the response, keep only the original preview.
        return preview;
      });
    });
    await run(async page => {
      const restored = await page.evaluate(async preview => {
        const batch = copies.mappedCopy();
        const { book, receipt } = await archive.confirm(batch, preview);
        const other = { ...batch, source: 'new-installation' };
        const repeated = await archive.confirm(other, await archive.preview(other));
        return { revision: book.revision, original: receipt.revision, repeated: repeated.book.revision,
          receipts: (await archive.inspect()).receipts, totals: totals(repeated.book.ledger) };
      }, approved);
      assert.deepEqual(restored, {
        revision: 2, original: 2, repeated: 2, receipts: 3,
        totals: { expenses: 27, settlements: 1, fen: 89864,
          hundredths: { CNY: '3929', KRW: '5111105', JPY: '1211126' },
          net: { m_me: 84876, m_b: -40013, m_c: -44863 } },
      });
      const result = await page.evaluate(async () => {
        const [op] = (await lab.state('pad')).pending;
        const pad = await lab.sync('pad');
        const pc = await lab.sync('pc');
        const saved = await lab.inspect();
        await lab.edit('pad', { kind: 'edit', expense: data.expense('a', { amount: 303 }) });
        await lab.edit('pc', { kind: 'delete', id: 'a' });
        await lab.sync('pc');
        const after = await lab.sync('pad');
        return {
          id: op.opId, pending: pad.pending.length, receipts: saved.receipts, version: pc.confirmed.revision,
          balances: rows(pc.confirmed.ledger).map(r => r.balance),
          deleted: after.view.ledger.deleted, count: after.view.ledger.entries.length, reviews: after.reviews.length,
        };
      });
      assert.deepEqual(result, { id: opId, pending: 0, receipts: 1, version: 1,
        balances: [5778, -2889, -2889], deleted: ['a'], count: 0, reviews: 1 });
    });
    const paid = await run(async page => {
      const result = await page.evaluate(async () => {
        const saved = (await lab.sync('pc')).confirmed;
        const [conflictId] = saved.conflicts.keys();
        await lab.decide('pc', { kind: 'resolve', conflictId, basisRevision: saved.revision, pick: { newId: 'rechecked' } });
        const pad = await lab.sync('pad');
        const [proposal] = suggestions(pad.confirmed);
        const replies = await Promise.all(['pc', 'pad'].map(id => lab.decide(id, { kind: 'settle', proposal })));
        const { book } = await lab.inspect();
        return {
          proposal, reviews: pad.reviews.length, outcomes: replies.map(r => r.receipt.outcome).sort(),
          net: rows(book.ledger).map(row => row.balance), count: book.claims.size, deleted: book.ledger.deleted,
        };
      });
      assert.deepEqual(result.outcomes, ['applied', 'unchanged']);
      assert.deepEqual(result.net, [151, 0, -151]);
      assert.deepEqual(result.deleted, ['a']);
      assert.equal(result.reviews, 0);
      assert.equal(result.count, 1);
      return result.proposal;
    });
    await run(async page => {
      const result = await page.evaluate(async proposal => {
        const { book } = await lab.inspect();
        const entry = book.claims.get(proposal.suggestionId)!.entry;
        const replies = await Promise.all(['pc', 'pad'].map(id => lab.decide(id,
          { kind: 'undo', settlementId: entry.id, basisRevision: book.revision })));
        const replay = await lab.decide('pc', { kind: 'settle', proposal });
        const next = await lab.sync('pad');
        return {
          outcomes: replies.map(r => r.receipt.outcome).sort(), replay: replay.receipt.outcome,
          net: rows(next.confirmed.ledger).map(row => row.balance),
          active: next.confirmed.ledger.entries.map(item => item.id),
        };
      }, paid);
      assert.deepEqual(result, {
        outcomes: ['applied', 'unchanged'], replay: 'unchanged', net: [302, -151, -151], active: ['rechecked'],
      });
    });
    console.log(engine.name(), '通过四次重启、离线补传、删除冲突处理、并发结清与撤销、历史副本合并与重复导入');
  } finally { await rm(profile, { recursive: true, force: true }); }
}
