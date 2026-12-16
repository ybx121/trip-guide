import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { chromium, webkit, type Browser, type Page } from 'playwright';
import { build } from 'vite';
import { packCache, markerUrl } from '../src/offline/cache';
import { downloadHeader, legacyCore, sharedCache, type ResourceManifest } from '../src/offline/resources';

const root = resolve('dist');
const manifest: ResourceManifest = JSON.parse(await readFile(join(root, 'offline-resources.json'), 'utf8'));
const catalog = JSON.parse(await readFile(join(root, 'pdf-manifest.json'), 'utf8'));
const pdf = catalog.files.find((file: { trip: string; section: string }) => file.trip === 'jeju' && file.section === 'all');
assert(pdf, '先运行 npm run build 与 npm run pdf');
assert(manifest.resources.some(item => item.kind === 'pdf-program'));
assert(!manifest.resources.some(item => item.kind === 'core' && /\.(?:woff2|png)$/.test(item.path)));
const temp = await mkdtemp(join(tmpdir(), 'trip-guide-offline-test-'));
const nextRoot = join(temp, 'update');
const font = manifest.resources.find(item => item.path.startsWith('fonts/kai-bold.woff2?'))!;
const program = manifest.resources.find(item => item.kind === 'pdf-program' && item.path.includes('/create-'))!;
const types: Record<string, string> = {
  '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2',
  '.png': 'image/png', '.webp': 'image/webp', '.json': 'application/json', '.pdf': 'application/pdf',
  '.webmanifest': 'application/manifest+json',
};
type Rules = (path: string, manual: boolean, request: IncomingMessage, response: ServerResponse) => boolean;
let fault: Rules = () => false;
let deployment = root;
const downloads = new Map<string, number>();
const server = createServer((request, response) => {
  void (async () => {
    const url = new URL(request.url!, 'http://127.0.0.1');
    const path = decodeURIComponent(url.pathname.slice('/trip-guide/'.length)) || 'index.html';
    const manual = downloadHeader.toLowerCase() in request.headers;
    if (manual) downloads.set(path, (downloads.get(path) ?? 0) + 1);
    if (fault(path, manual, request, response)) return;
    if (!url.pathname.startsWith('/trip-guide/') || !/^[\w./-]+$/.test(path) || path.split('/').includes('..')) {
      response.writeHead(404).end();
      return;
    }
    const file = await readFile(join(deployment, path)).catch(() => readFile(join(root, path))).catch(() => undefined);
    if (!file) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': types[extname(path)], 'cache-control': 'no-store' }).end(file);
  })().catch(() => response.writeHead(500).end());
});
await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/trip-guide/`;
const pack = (page: Page, id = 'jeju') => page.locator('.offline-pack').filter({ has: page.locator(`#offline-pack-size-${id}`) });
const ready = (page: Page) => page.getByText('基础阅读已就绪', { exact: true }).waitFor();
const installed = (page: Page, id = 'jeju') => pack(page, id).getByText('✓ 已离线', { exact: true }).waitFor({ timeout: 45_000 });
const home = (page: Page) => page.goto(base, { waitUntil: 'domcontentloaded' });

async function checkExpenseKeypad(browser: Browser) {
  const page = await browser.newPage({ hasTouch: true, isMobile: true, viewport: { width: 820, height: 1180 } });
  page.setDefaultTimeout(10_000);
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
  const dialog = page.getByRole('dialog');
  const key = (name: string) => dialog.getByRole('button', { name, exact: true });
  const currency = dialog.getByRole('combobox', { name: '币种' });
  const amount = dialog.getByLabel('金额', { exact: true });
  for (const [trip, code] of [['jeju', 'KRW'], ['japan', 'JPY']]) {
    await page.goto(base + `#/${trip}/ledger?v=entries`);
    await page.getByRole('button', { name: /记一笔/ }).tap();
    assert.equal(await currency.inputValue(), code);
    assert.equal(await key('.').evaluate(node => getComputedStyle(node).touchAction), 'manipulation');
    const scale = await page.evaluate(() => visualViewport?.scale);
    const box = await key('1').boundingBox();
    assert(box);
    for (let i = 0; i < 3; i++) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    for (const name of ['000', '.', '.', '0', '5', '9']) await key(name).tap();
    assert.equal(await amount.textContent(), code + ' 111,000.05');
    assert(await key('000').isDisabled());
    assert.equal(await page.evaluate(() => visualViewport?.scale), scale);
    await currency.selectOption('CNY');
    assert(await key('000').isHidden());
    for (const name of ['.', '2']) await key(name).tap();
    assert.equal(await amount.textContent(), 'CNY 0.2');
    await currency.selectOption(code);
    assert.equal(await amount.textContent(), code + ' 111,000.05');
    await dialog.getByRole('textbox', { name: /折合 CNY/ }).fill('0.0052');
    await key('保存').tap();
    await dialog.waitFor({ state: 'hidden' });
    await page.reload();
    const row = page.locator('.ledger-entry');
    await row.getByText(/577\.20.*111,000\.05/).waitFor();
    await row.getByRole('button', { name: '编辑' }).tap();
    assert.equal(await amount.textContent(), code + ' 111,000.05');
    for (const name of ['退格', '9']) await key(name).tap();
    await key('保存').tap();
    await row.getByText(/111,000\.09/).waitFor();
  }
  await page.close();
  console.log(browser.browserType().name(), '金额键盘连续点按、币种切换、韩元和日元小数保存及编辑通过。');
}

try {
  await build({ logLevel: 'error', build: { outDir: nextRoot }, plugins: [{ name: 'isolated-offline-test-build', enforce: 'pre',
    transform(code, id) { if (id.endsWith('/src/main.ts')) return code + '\ndocument.documentElement.dataset.offlineTestBuild = "updated";\n'; },
  }] });
  const next: ResourceManifest = JSON.parse(await readFile(join(nextRoot, 'offline-resources.json'), 'utf8'));
  const updated = new URL(next.entry, base).href;
  for (const engine of [webkit, chromium]) {
    deployment = root;
    downloads.clear();
    const browser = await engine.launch();
    try {
      await checkExpenseKeypad(browser);
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await context.addInitScript(() => { Object.defineProperty(navigator, 'standalone', { value: true }); });
      const page = await context.newPage();
      page.setDefaultTimeout(15_000);
      if (engine === chromium) {
        let pending: ServerResponse | undefined;
        fault = (path, _manual, _request, response) => {
          if (path !== 'sw.js') return false;
          pending = response;
          return true;
        };
        await home(page);
        await page.getByText('正在注册离线服务', { exact: true }).waitFor();
        await page.getByRole('button', { name: '重试', exact: true }).waitFor({ timeout: 40_000 });
        await page.getByRole('button', { name: '查看详情', exact: true }).click();
        await page.getByText(/前台 3\d 秒/).waitFor();
        await page.getByRole('button', { name: '关闭', exact: true }).click();
        assert(pending);
        fault = () => false;
        pending.writeHead(200, { 'content-type': 'application/javascript', 'cache-control': 'no-store' }).end(await readFile(join(root, 'sw.js')));
        await ready(page);
        console.log('chromium 前台注册超时和迟到接管已恢复。');
      } else {
        // A stalled catalog refresh must not keep the old worker alive during an update.
        fault = (path, _manual, _request, _response) => path === 'fonts/kai-bold.woff2' || path === 'pdf-manifest.json';
        await home(page);
        await ready(page);
      }
      const card = pack(page);
      const image = await page.locator('.trip-card[data-trip=jeju] img').getAttribute('src');
      const badImage = new URL(image!, base).pathname.slice('/trip-guide/'.length);
      if (engine === webkit) {
        await card.getByRole('button', { name: '下载离线包' }).and(card.locator('button:enabled')).waitFor();
        assert.equal(await card.getByLabel('包含标准 PDF').isEnabled(), false);
        fault = (path, manual, _request, response) => {
          if (!manual) return false;
          if (path === badImage) { response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>'); return true; }
          if (path === 'fonts/kai-bold.woff2' && (downloads.get(path) ?? 0) <= 2) {
            response.writeHead(503, { 'retry-after': '0' }).end(); return true;
          }
          return false;
        };
        await card.getByRole('button', { name: '下载离线包' }).click();
        await card.getByText(/旅行图片 · 文件类型异常/).waitFor({ timeout: 35_000 });
        assert.equal(await card.getByText('✓ 已离线').count(), 0);
        assert.equal(downloads.get('fonts/kai-bold.woff2'), 3);
        assert.equal(downloads.get(badImage), 1);
        const before = [...downloads.values()].reduce((a, b) => a + b, 0);
        fault = () => false;
        await card.getByRole('button', { name: '重试缺失项' }).click();
        await installed(page);
        assert.equal([...downloads.values()].reduce((a, b) => a + b, 0) - before, 1);
        await page.reload({ waitUntil: 'domcontentloaded' });
      }
      await card.getByLabel('包含标准 PDF').check();
      await card.getByRole('button', { name: /下载离线包|重试缺失项/ }).click();
      await installed(page);
      await context.setOffline(true);
      await page.close();
      const offline = await context.newPage();
      offline.setDefaultTimeout(15_000);
      await home(offline);
      await ready(offline);
      await installed(offline);
      const range = await offline.evaluate(async url => {
        const response = await fetch(url, { headers: { Range: 'bytes=0-31' } });
        return { status: response.status, range: response.headers.get('content-range'), data: (await response.text()).slice(0, 5) };
      }, new URL(`pdf/jeju/all.pdf?v=${pdf.revision}`, base).href);
      assert.deepEqual(range, { status: 206, range: `bytes 0-31/${pdf.bytes}`, data: '%PDF-' });
      const listing = await offline.evaluate(async url => (await (await fetch(url)).json()).files.length,
        new URL('pdf-manifest.json', base).href);
      assert(listing >= 8);
      await offline.goto(base + '#/jeju/prep');
      const check = offline.locator('[data-check-id=prep-check-passport] input');
      await check.click();
      await offline.getByText('已保存到本机').waitFor();
      await offline.reload({ waitUntil: 'domcontentloaded' });
      await offline.waitForFunction(() => document.querySelector('[data-check-id=prep-check-passport] input:checked'));
      if (engine === webkit) {
        await offline.goto(base + '#/jeju/print?s=prep');
        await offline.locator('[data-print-ready]').waitFor({ state: 'attached' });
        await offline.getByRole('button', { name: '生成 PDF', exact: true }).click();
        const file = offline.getByRole('link', { name: '下载 PDF', exact: true });
        await file.waitFor({ timeout: 60_000 });
        const signature = await file.evaluate(async link => (await (await fetch((link as HTMLAnchorElement).href)).text()).slice(0, 5));
        assert.equal(signature, '%PDF-');
      }
      await context.setOffline(false);
      await home(offline);
      await ready(offline);
      await offline.evaluate(async ({ path, name }) => { await (await caches.open(name)).delete(path); },
        { path: new URL(program.path, base).href, name: sharedCache(base) });
      await offline.reload({ waitUntil: 'domcontentloaded' });
      await pack(offline).getByText(/需补充资源/).waitFor();
      if (engine === chromium) {
        await offline.evaluate(path => {
          const original = Cache.prototype.put;
          Cache.prototype.put = function (key, body) {
            if (key === path) return Promise.reject(new DOMException('合成缓存空间故障', 'QuotaExceededError'));
            return original.call(this, key, body);
          };
        }, new URL(program.path, base).href);
        await pack(offline).getByRole('button', { name: '重试缺失项' }).click();
        await pack(offline).getByText(/本机 PDF 程序 · 存储空间不足/).waitFor();
        await offline.reload({ waitUntil: 'domcontentloaded' });
      }
      await pack(offline).getByRole('button', { name: '重试缺失项' }).click();
      await installed(offline);
      if (engine === chromium) {
        await pack(offline, 'japan').getByRole('button', { name: '下载离线包' }).click();
        await installed(offline, 'japan');
        await pack(offline, 'japan').getByRole('button', { name: /移除/ }).click();
        await pack(offline, 'japan').getByRole('button', { name: '下载离线包' }).waitFor();
        await installed(offline);
      }
      console.log(engine.name(), '离线包和 PDF 已复核，开始中断升级检查。');
      const oldTab = await context.newPage();
      await home(oldTab);
      await ready(oldTab);
      await oldTab.evaluate(async ({ key, cache, font, legacy }) => {
        const saved = await caches.open(cache);
        const old = await (await saved.match(key))!.json();
        await saved.put(key, Response.json({ includePdfs: old.includePdfs, files: old.files }));
        const assets = await caches.open(legacy.shared);
        const original = await assets.match(font);
        if (!original) throw Error('字体缺失');
        await (await caches.open(legacy.core)).put(font.split('?')[0] + '?__WB_REVISION__=fixture', original);
        await assets.delete(font);
      }, { key: markerUrl(new URL(base)), cache: packCache(base, 'jeju'), font: new URL(font.path, base).href,
        legacy: { shared: sharedCache(base), core: legacyCore(base) } });
      await oldTab.goto(base + '#/jeju/ledger');
      await oldTab.getByRole('button', { name: /记一笔/ }).first().click();
      const draft = oldTab.getByRole('dialog').getByRole('textbox', { name: '备注' });
      await draft.fill('升级期间的未保存备注');
      await offline.bringToFront();
      deployment = nextRoot;
      let interrupted = false;
      fault = (path, _manual, _request, response) => {
        if (path !== next.entry) return false;
        interrupted = true;
        response.writeHead(503).end();
        return true;
      };
      // update() can resolve before the install starts. Wait for this worker to fail.
      await offline.evaluate(async () => {
        const registration = await navigator.serviceWorker.ready;
        registration.addEventListener('updatefound', () => {
          const candidate = registration.installing!;
          candidate.addEventListener('statechange', () => {
            if (candidate.state === 'redundant') document.documentElement.dataset.failedInstall = 'true';
          });
        }, { once: true });
        await registration.update();
      });
      await offline.waitForFunction(() => document.documentElement.dataset.failedInstall === 'true');
      assert(interrupted);
      assert.equal(await offline.locator('html').getAttribute('data-offline-test-build'), null);
      assert.equal(await draft.inputValue(), '升级期间的未保存备注');
      fault = () => false;
      await offline.evaluate(async () => { await (await navigator.serviceWorker.ready).update(); });
      await offline.waitForFunction(async () => (await navigator.serviceWorker.ready).waiting?.state === 'installed');
      await offline.getByRole('button', { name: '点击更新' }).click();
      await offline.waitForFunction(entry => document.querySelector<HTMLScriptElement>('script[type=module]')?.src === entry, updated);
      await ready(offline);
      const upgradedPack = pack(offline);
      const needsRepair = upgradedPack.getByRole('button', { name: '重试缺失项' }).and(upgradedPack.locator('button:enabled'));
      await upgradedPack.getByText('✓ 已离线', { exact: true }).or(needsRepair).waitFor();
      if (await needsRepair.isVisible()) await needsRepair.click();
      await installed(offline);
      assert.equal(await draft.inputValue(), '升级期间的未保存备注');
      await oldTab.close();
      await context.setOffline(true);
      await offline.reload({ waitUntil: 'domcontentloaded' });
      await ready(offline);
      await installed(offline);
      await context.setOffline(false);
      if (engine === chromium) {
        await offline.goto(base + '#/jeju/ledger?v=entries');
        await offline.getByRole('button', { name: /记一笔/ }).click();
        const entry = offline.getByRole('dialog');
        await entry.getByRole('combobox', { name: '币种' }).selectOption('CNY');
        for (const key of ['3', '.', '2', '1']) await entry.getByRole('button', { name: key, exact: true }).click();
        await entry.getByRole('textbox', { name: '备注' }).fill('跨来源合成消费');
        await entry.getByRole('button', { name: /保存/ }).click();
        await entry.waitFor({ state: 'hidden' });
        await offline.goto(base + '#/jeju?v=settings');
        await offline.getByText(/消费 1 笔.*清单明确状态 1 项/).waitFor();
        const exported = offline.waitForEvent('download');
        await offline.getByRole('button', { name: '全部备份' }).click();
        const filepath = await (await exported).path();
        assert(filepath);
        const imported = await context.newPage();
        const other = base.replace('127.0.0.1', 'localhost');
        await imported.goto(other + '#/jeju?v=settings');
        await imported.getByText(/消费 0 笔.*清单明确状态 0 项/).waitFor();
        await imported.locator('input[type=file]').setInputFiles(filepath);
        await imported.getByText(/账本记录新增 1 笔、移除 0 笔.*清单写入 1 项/).waitFor();
        await imported.getByRole('button', { name: '确认合并' }).click();
        await imported.getByText(/消费 1 笔.*清单明确状态 1 项/).waitFor();
        await imported.reload();
        await imported.locator('input[type=file]').setInputFiles(filepath);
        await imported.getByText(/账本记录新增 0 笔、移除 0 笔.*清单写入 0 项/).waitFor();
        console.log('chromium 合成资料跨来源首次导入和重复导入均通过。');
      }
      console.log(`${engine.name()} 离线首装、资源故障恢复、PDF 分段、缓存回收和断网本机写入通过。`);
    } finally { await browser.close(); }
  }
} finally {
  server.closeAllConnections();
  await new Promise<void>(done => server.close(() => done()));
  await rm(temp, { recursive: true, force: true });
}
