import assert from 'node:assert/strict';
import { chromium, webkit, type Page } from 'playwright';
import { createServer } from 'vite';
import { mockMode, mockOrigin } from '../src/auth/config';

const server = await createServer({ mode: mockMode, logLevel: 'error' });
const website = mockOrigin + '/';
async function settings(page: Page) {
  await page.getByRole('button', { name: '设置', exact: true }).click();
  return page.getByRole('dialog');
}

try {
  await server.listen();
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch();
    try {
      const a = await browser.newContext();
      const b = await browser.newContext();
      const errors: string[] = [];
      for (const context of [a, b]) context.on('weberror', event => errors.push(event.error().message));
      const primary = await a.newPage();
      await primary.goto(website);
      await primary.evaluate(async () => {
        // A v0.5 database at this origin models using the same port before it was assigned to the simulator.
        await Promise.all([
          { name: 'trip-guide-local', entries: { views: { marker: 'V050_VIEW' }, pending: { opId: 'V050_OPERATION' } } },
          { name: 'trip-guide-ledger', entries: { ledger: { marker: 'OLD_LEDGER' } } },
        ].map(({ name, entries }) => new Promise<void>((resolve, reject) => {
          const request = indexedDB.open(name, 1);
          request.onupgradeneeded = () => {
            for (const [storeName, value] of Object.entries(entries)) {
              request.result.createObjectStore(storeName).add(value, storeName === 'pending' ? ['jeju', 3] : 'jeju');
            }
          };
          request.onerror = () => reject(request.error);
          request.onsuccess = () => { request.result.close(); resolve(); };
        })));
        localStorage.setItem('trip-guide/check/jeju/prep/["prep-docs-list","护照原件，出发前确认有效期"]/0', '1');
      });

      let first = await settings(primary);
      await first.getByRole('textbox', { name: '设备名称' }).fill('本机合成设备');
      await first.getByRole('button', { name: '使用 GitHub 登录（模拟）', exact: true }).click();
      await primary.getByRole('button', { name: '授权本人账号' }).click();
      first = primary.getByRole('dialog');
      await first.getByText('此设备已授权').waitFor();
      assert.equal(new URL(primary.url()).hash, '#/');
      assert.equal(new URL(primary.url()).search, '');
      assert.equal(await primary.evaluate(() => sessionStorage.getItem('trip-guide-auth-mock/attempt')), null);
      const persistedFields = await primary.evaluate(async () => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open('trip-guide-auth-mock');
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        try {
          return await new Promise<string[]>((resolve, reject) => {
            const request = db.transaction('auth').objectStore('auth').get('installation');
            request.onsuccess = () => resolve(Object.keys(request.result.credential));
            request.onerror = () => reject(request.error);
          });
        } finally { db.close(); }
      });
      assert(persistedFields.includes('refresh'));
      assert(!persistedFields.includes('access'));

      const tabs = await Promise.all([a.newPage(), a.newPage()]);
      await Promise.all(tabs.map(page => page.goto(website)));
      const parallel = await Promise.all(tabs.map(settings));
      await Promise.all(parallel.map(dialog => dialog.getByText('此设备已授权').waitFor()));
      await Promise.all(tabs.map(page => page.close()));

      const secondPage = await b.newPage();
      await secondPage.goto(website);
      const second = await settings(secondPage);
      await second.getByRole('textbox', { name: '设备名称' }).fill('配对合成设备');
      await second.getByRole('button', { name: '使用配对码登录（模拟）' }).click();
      const [provider] = await Promise.all([
        b.waitForEvent('page'), second.getByRole('link', { name: '打开模拟授权页' }).click(),
      ]);
      await provider.getByRole('button', { name: '授权本人账号' }).click();
      const code = await provider.locator('strong').textContent();
      assert.match(code ?? '', /^\d{8}$/);
      await provider.close();
      await second.getByRole('textbox', { name: '配对码' }).fill(code!);
      await second.getByRole('button', { name: '完成授权' }).click();
      await second.getByText('此设备已授权').waitFor();

      await first.getByRole('button', { name: '刷新设备' }).click();
      const target = first.getByRole('listitem').filter({ hasText: '配对合成设备' });
      await target.getByRole('button', { name: '撤销授权', exact: true }).click();
      await target.getByRole('button', { name: '确认撤销' }).click();
      await target.getByText(/已撤销/).waitFor();
      await second.getByRole('button', { name: '刷新设备' }).click();
      await second.getByText('当前设备会话已失效，请重新登录。').waitFor();

      await primary.goto(website + '#/jeju/prep');
      const passport = primary.getByRole('checkbox', { name: /护照原件/ });
      await primary.waitForFunction(() =>
        document.querySelector<HTMLInputElement>('[data-check-id=prep-check-passport] input:enabled'));
      assert.equal(await passport.isChecked(), false);
      await passport.click();
      await primary.getByText('已保存到本机').waitFor();
      await primary.goto(website + '#/jeju?v=settings');
      await primary.getByText(/消费 0 笔.*待上传 1 条/).waitFor();
      assert.equal(await primary.getByRole('button', { name: '导入并合并' }).count(), 0);
      assert.equal(await primary.getByRole('button', { name: '全部备份' }).count(), 0);

      await primary.goto(website + '#/');
      first = await settings(primary);
      await first.getByText('此设备已授权').waitFor();
      await a.setOffline(true);
      await first.getByRole('button', { name: '刷新设备' }).click();
      await first.getByText('当前会话待核验').waitFor();
      await first.getByRole('button', { name: '退出登录', exact: true }).click();
      await first.getByText(/本机有 1 条待上传操作/).waitFor();
      await first.getByRole('button', { name: '确认退出' }).click();
      await first.getByText(/本机已退出/).waitFor();
      await a.setOffline(false);
      await primary.goto(website + '#/jeju?v=settings');
      await primary.getByText(/消费 0 笔.*待上传 1 条/).waitFor();

      const old = await primary.evaluate(async () => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open('trip-guide-local');
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        try {
          const tx = db.transaction(['views', 'pending']);
          return await Promise.all([
            { store: 'views', key: 'jeju' }, { store: 'pending', key: ['jeju', 3] },
          ].map(({ store, key }) => new Promise((resolve, reject) => {
            const request = tx.objectStore(store).get(key);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          })));
        } finally { db.close(); }
      });
      assert.deepEqual(old, [{ marker: 'V050_VIEW' }, { opId: 'V050_OPERATION' }]);
      assert.deepEqual(errors, []);
      await a.close();
      await b.close();
      console.log(`${engine.name()} 通过同窗授权、配对、跨标签续期、设备撤销、离线退出和 v0.5.0 数据隔离。`);
    } finally { await browser.close(); }
  }
} finally { await server.close(); }
