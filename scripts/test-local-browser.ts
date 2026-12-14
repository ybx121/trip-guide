import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { chromium, webkit } from 'playwright';
import { preview } from 'vite';
import { tripSchema } from '../src/content/schema';
import { emptyLedger, me } from '../src/ledger/model';

const trip = tripSchema.parse({ id: 'jeju', name: '浏览器合成数据', locale: 'ko', currency: 'KRW' });
const ledger = emptyLedger(trip);
const ts = '2026-12-14T09:00:00+08:00';
ledger.entries.push({ id: 'e_browser_fixture', type: 'expense', ts, updatedAt: ts, amount: 1200,
  currency: 'CNY', fx: 1, cat: 'food', method: 'cash', payer: me, participants: [me], note: '合成旧消费' });
const passportKey = 'prep/["prep-docs-list","护照原件，出发前确认有效期"]/0';
const chargerKey = 'prep/["prep-packing-list","充电器"]/0';
const server = await preview({
  build: { outDir: process.env.TRIP_GUIDE_TEST_DIST ?? 'dist' },
  preview: { host: '127.0.0.1', port: 0 },
});
const { port } = server.httpServer.address() as AddressInfo;
const site = `http://127.0.0.1:${port}${server.config.base}`;

try {
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch();
    try {
      const context = await browser.newContext();
      const page = await context.newPage();
      const errors: string[] = [];
      const inkRequests: string[] = [];
      context.on('weberror', error => errors.push(error.error().message));
      context.on('request', request => {
        if (/assets\/ink-|\/annotations\//.test(request.url())) inkRequests.push(request.url());
      });
      await context.addInitScript(() => {
        Object.defineProperty(navigator, 'standalone', { value: true });
        const open = IDBFactory.prototype.open;
        const ink = { opens: [] as string[] };
        Object.assign(window, { ink });
        IDBFactory.prototype.open = function (name, version) {
          if (name.includes('ink')) ink.opens.push(name);
          return open.call(this, name, version);
        };
      });
      await page.goto(site);
      await page.evaluate(async ({ ledger, passportKey }) => {
        localStorage.setItem('trip-guide/ink-enabled', '1');
        localStorage.setItem('trip-guide/pencil-always', '1');
        sessionStorage.setItem('trip-guide/ink-recovery-v1', 'SYNTHETIC_RECOVERY');
        localStorage.setItem('trip-guide/check/jeju/' + passportKey, '1');
        await new Promise<void>((resolve, reject) => {
          const request = indexedDB.open('trip-guide-ledger', 1);
          request.onupgradeneeded = () => request.result.createObjectStore('ledger');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const transaction = db.transaction('ledger', 'readwrite');
            transaction.objectStore('ledger').put(ledger, 'jeju');
            transaction.onabort = () => reject(transaction.error);
            transaction.oncomplete = () => { db.close(); resolve(); };
          };
        });
      }, { ledger, passportKey });
      await page.getByRole('button', { name: '设置' }).click();
      assert.equal(await page.getByText('Apple Pencil 手写').count(), 0);
      await page.keyboard.press('Escape');

      await page.goto(site + '#/jeju/prep');
      const passport = page.getByRole('checkbox', { name: '护照原件，出发前确认有效期' });
      await page.waitForFunction(() => document.querySelector<HTMLInputElement>(
        '[data-check-id=prep-check-passport] input')?.matches(':checked:enabled'));
      assert.equal(await page.getByRole('button', { name: '手写', exact: true }).count(), 0);
      const mirror = await context.newPage();
      await mirror.goto(site + '#/jeju/prep');
      await mirror.waitForFunction(() => document.querySelector<HTMLInputElement>(
        '[data-check-id=prep-check-passport] input')?.matches(':checked:enabled'));

      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.waitForFunction(() => !!navigator.serviceWorker.controller);
      await context.setOffline(true);
      await passport.click();
      await page.getByText('已保存到本机').waitFor();
      await mirror.waitForFunction(() => document.querySelector<HTMLInputElement>(
        '[data-check-id=prep-check-passport] input')?.matches(':not(:checked):enabled'));
      // Navigation and a full reload must work from the production service worker.
      await page.goto(site + '#/jeju/ledger?v=entries');
      await page.getByText('合成旧消费').waitFor();
      await page.getByRole('button', { name: /记一笔/ }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('combobox', { name: '币种' }).selectOption('CNY');
      await dialog.getByRole('button', { name: '2', exact: true }).click();
      await dialog.getByRole('button', { name: /保存/ }).click();
      await dialog.waitFor({ state: 'hidden' });
      await page.reload();
      await page.getByText('合成旧消费').waitFor();
      await page.goto(site + '#/jeju?v=settings');
      await page.getByText(/消费 2 笔.*待上传 3 条/).waitFor();
      await page.goto(site + '#/jeju/prep');
      await page.waitForFunction(() => document.querySelector<HTMLInputElement>(
        '[data-check-id=prep-check-passport] input')?.matches(':not(:checked):enabled'));
      await page.evaluate(() => {
        const add = IDBObjectStore.prototype.add;
        IDBObjectStore.prototype.add = function (...args) {
          if (this.name === 'pending') {
            IDBObjectStore.prototype.add = add;
            throw new DOMException('SYNTHETIC_QUOTA', 'QuotaExceededError');
          }
          return add.apply(this, args);
        };
      });
      await passport.click();
      await page.getByText(/本机保存失败/).waitFor();
      assert.equal(await passport.isChecked(), false);
      await page.getByRole('button', { name: '重试勾选' }).click();
      await page.getByText('已保存到本机').waitFor();
      assert.equal(await passport.isChecked(), true);
      await page.goto(site + '#/jeju?v=settings');

      await context.setOffline(false);
      await page.getByText(/消费 2 笔.*待上传 4 条/).waitFor();
      const historical = {
        schema: 1, type: 'trip-backup', trip: 'jeju', ledger,
        checklist: { [chargerKey]: '1' }, ink: { synthetic: 'SYNTHETIC_INK_DATA' },
      };
      await page.locator('input[type=file]').setInputFiles({
        name: 'historical.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(historical)),
      });
      await page.getByText('已跳过旧文件中的笔迹，请保留原备份。').waitFor();
      await page.getByRole('button', { name: '确认合并' }).click();
      await page.getByText(/消费 2 笔.*待上传 5 条/).waitFor();
      await page.goto(site + '#/jeju/print?s=prep&ink=1');
      await page.locator('[data-print-ready]').waitFor({ state: 'attached' });
      assert.equal(await page.locator('[data-check-id=prep-check-charger] .print-check').textContent(), '☑');
      assert.equal(await page.locator('svg.ink').count(), 0);
      await page.getByRole('button', { name: '生成 PDF', exact: true }).click();
      const download = page.getByRole('link', { name: '下载 PDF', exact: true });
      await download.waitFor();
      const pdfSignature = await download.evaluate(async link =>
        (await (await fetch((link as HTMLAnchorElement).href)).text()).slice(0, 5));
      assert.equal(pdfSignature, '%PDF-');
      await page.goto(site + '#/jeju/print?s=prep&ink=1&standard=1');
      await page.locator('[data-print-ready]').waitFor({ state: 'attached' });
      assert.equal(await page.locator('[data-check-id=prep-check-charger] .print-check').textContent(), '☐');
      assert.equal(await page.locator('svg.ink').count(), 0);
      assert.deepEqual(await page.evaluate(() => (window as Window & { ink?: { opens: string[] } }).ink?.opens), []);
      assert.equal(await page.evaluate(() => localStorage.getItem('trip-guide/ink-enabled')), '1');
      assert.equal(await page.evaluate(() => sessionStorage.getItem('trip-guide/ink-recovery-v1')), 'SYNTHETIC_RECOVERY');
      assert.deepEqual(inkRequests, []);
      assert.deepEqual(errors, []);
      console.log(`${engine.name()} 通过迁移、双标签、离线重载及写入、容量故障重试、历史备份和私人 PDF 生成`);
    } finally { await browser.close(); }
  }
} finally {
  await new Promise<void>((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
}
