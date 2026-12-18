import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, resolve } from 'node:path';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { chromium, webkit, type Page } from 'playwright';
import { build } from 'vite';
import settings from '../cloudflare/pages-test/wrangler.json';
import { githubAuthorizeUrl } from '../src/auth/config';
import { testConfig as cfg } from '../src/auth/test-site';
import { onRequest } from '../server/pages-test';
import { localWorker } from './support/local-worker';

const website = cfg.appReturnUrl;
const site = (login: boolean) => {
  const directory = login ? resolve('cloudflare/pages-test', settings.pages_build_output_dir) : resolve('.local-build/pages-test');
  const html_handling = 'auto-trailing-slash', not_found_handling = 'none';
  return new Miniflare({ ...convertV4MiniflareOptions({
    name: settings.name, compatibilityDate: settings.compatibility_date, host: '127.0.0.1', https: true, cf: false,
    modules: true, script: 'export default {fetch(){return new Response(null,{status:404})}}',
    assets: { directory, routerConfig: { has_user_worker: false }, assetConfig: { html_handling, not_found_handling } },
  }), logRequests: false });
};

async function checkStatic(assets: Miniflare) {
  const request = (path: string) => assets.dispatchFetch(cfg.appOrigin + path, { redirect: 'manual' });
  for (const path of ['/', '/v1/devices', '/trip-guide/absent.webp', '/trip-guide/assets/absent.js', '/_headers']) {
    const missing = await request(path);
    assert.equal(missing.status, 404, path);
    assert(!missing.headers.get('content-type')?.includes('html'));
  }
  const canonical = await request('/trip-guide/index.html');
  assert.equal(canonical.status, 307);
  assert.equal(new URL(canonical.headers.get('location')!, website).href, website);
  const entry = await request('/trip-guide/');
  assert.equal(entry.status, 200);
  assert.equal(entry.headers.get('cache-control'), 'no-cache');
  assert.equal(entry.headers.get('referrer-policy'), 'no-referrer');
  const html = await entry.text();
  assert(html.includes('旅行指南测试版'));
  const main = html.match(/src="(\/trip-guide\/assets\/[^"]+\.js)"/)![1];
  const css = html.match(/href="(\/trip-guide\/assets\/[^"]+\.css)"/)![1];
  for (const [path, type] of [[main, 'javascript'], [css, 'text/css'], ['/trip-guide/sw.js', 'javascript'],
    ['/trip-guide/manifest.webmanifest', 'manifest+json'], ['/trip-guide/icons/apple-touch-icon.png', 'image/png'],
    ['/trip-guide/fonts/song-regular.woff2', 'font/woff2']]) {
    const response = await request(path);
    assert.equal(response.status, 200, path);
    assert(response.headers.get('content-type')?.includes(type), path);
    if (path === main) assert(response.headers.get('cache-control')?.includes('immutable'));
    await response.arrayBuffer();
  }
}

async function checkOffline(assets: Miniflare, login: boolean) {
  // Chromium resolves only this test origin, directly to the loopback workerd
  // HTTPS listener. All other hostnames are blocked. This server only serves static files.
  const { port, protocol } = await assets.ready;
  assert.equal(protocol, 'https:');
  const host = new URL(website).hostname;
  const browser = await chromium.launch({ args: [
    '--no-proxy-server', '--ignore-certificate-errors',
    `--host-resolver-rules=MAP ${host} 127.0.0.1:${port}, MAP * ~NOTFOUND`,
  ] });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(website);
    await page.getByText('测试环境 · 仅用合成资料', { exact: true }).waitFor();
    await page.waitForFunction(() => !!navigator.serviceWorker?.controller);
    assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.ready).scope), website);
    const pack = page.locator('.offline-pack').filter({ has: page.locator('#offline-pack-size-jeju') });
    await pack.getByRole('button', { name: '下载离线包' }).click();
    await pack.getByText('✓ 已离线').waitFor();
    await context.setOffline(true);
    await page.reload();
    const identity = await settingsPanel(page);
    if (login) await identity.getByRole('button', { name: '使用 GitHub 登录' }).waitFor();
    else await identity.getByText(/登录和内容同步尚未开放/).waitFor();
    await page.keyboard.press('Escape');
    await page.goto(website + '#/jeju/prep');
    const box = page.locator('[data-check-id=prep-check-passport] input');
    await box.click();
    await page.getByText('已保存到本机').waitFor();
    await page.reload();
    await page.waitForFunction(() => document.querySelector('[data-check-id=prep-check-passport] input:checked'));
    const cached = await page.evaluate(async () => (await Promise.all((await caches.keys()).map(async key =>
      (await (await caches.open(key)).keys()).map(r => r.url)))).flat());
    assert(cached.length > 0 && cached.every(url => url.startsWith(website) && !url.includes('/v1/')));
    console.log(login ? '联调包' : '静态包', 'Chromium 离线服务、安装范围、离线包下载、断网重开与缓存隔离通过。');
  } finally { await browser.close(); }
}

async function settingsPanel(page: Page) {
  await page.getByRole('button', { name: '设置', exact: true }).click();
  return page.getByRole('dialog');
}

async function checkWebKitCandidate() {
  const stage = await mkdtemp(resolve('.local-build', 'candidate-check-'));
  const publicDir = join(stage, 'public');
  const outDir = join(stage, 'assets-root', 'trip-guide');
  const requested = new Set<string>();
  const contentTypes: Record<string, string> = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css',
    '.woff2': 'font/woff2', '.webp': 'image/webp', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://127.0.0.1');
    if (!url.pathname.startsWith('/trip-guide/')) { response.writeHead(404).end(); return; }
    const file = url.pathname.slice('/trip-guide/'.length) || 'index.html';
    requested.add(file);
    void readFile(join(outDir, file)).then(body => response.writeHead(200, {
      'content-type': contentTypes[extname(file)] ?? 'application/json', 'cache-control': 'no-store',
    }).end(body), () => response.writeHead(404).end());
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const base = origin + '/trip-guide/';
  try {
    await mkdir(publicDir);
    // Reuse the checked test package's distinct icon set and public fonts. Loopback is a secure context.
    const checked = resolve('.local-build/pages-test/trip-guide');
    for (const directory of ['icons', 'fonts']) await cp(join(checked, directory), join(publicDir, directory), { recursive: true });
    await build({ mode: 'web-test-candidate', define: { __TRIP_GUIDE_CANDIDATE_ORIGIN__: JSON.stringify(origin) },
      publicDir, build: { outDir }, logLevel: 'error' });
    const context = await webkit.launchPersistentContext(join(stage, 'profile'));
    try {
      const page = context.pages()[0] ?? await context.newPage();
      await page.goto(base);
      await page.getByText('测试环境 · 仅用合成资料', { exact: true }).waitFor();
      await page.getByText('基础阅读已就绪', { exact: true }).waitFor();
      const pack = page.locator('.offline-pack').filter({ has: page.locator('#offline-pack-size-jeju') });
      assert.equal(await pack.getByLabel('包含标准 PDF').count(), 0);
      await pack.getByRole('button', { name: '下载离线包' }).click();
      await pack.getByText('✓ 已离线').waitFor();
      await context.setOffline(true);
      await page.close();
      const reopened = await context.newPage();
      await reopened.goto(base);
      await reopened.getByText('✓ 已离线').waitFor();
      assert.equal(requested.has('pdf-manifest.json'), false);
      await context.setOffline(false);
      const wrongPage = await context.newPage();
      await wrongPage.goto(base.replace('127.0.0.1', 'localhost'));
      await wrongPage.getByText(/测试站地址不匹配/).waitFor();
      assert.equal(await wrongPage.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 0);
      console.log('WebKit 静态候选包安装、真实缓存、断网重开、省略 PDF 目录及错误来源拒绝通过。');
    } finally { await context.close(); }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await rm(stage, { recursive: true, force: true });
  }
}

const closed = site(false), opened = site(true);
const worker = await localWorker();
try {
  const scripts = (await readdir('dist/assets')).filter(name => name.endsWith('.js'));
  const prod = (await Promise.all(scripts.map(name => readFile('dist/assets/' + name, 'utf8')))).join('');
  assert(!/trip-guide-(?:auth-(?:mock|test)|sync-test)|\/mock\/github\/|github\.com\/login\/oauth\/authorize/.test(prod));
  await checkStatic(closed);
  await checkStatic(opened);
  console.log('正式构建、两套静态测试包、资源类型、规范路径、缺失资源和 API 404 通过。');
  await checkOffline(closed, false);
  await checkOffline(opened, true);
  await checkWebKitCandidate();
  await worker.migrate();

  for (const engine of [chromium, webkit]) {
    // A closed local proxy prevents real traffic even if interception is missed.
    const browser = await engine.launch({ proxy: { server: 'http://127.0.0.1:9' } });
    try {
      // Serve the actual test bundle at a different origin in an isolated profile.
      const mismatch = await browser.newContext({ serviceWorkers: 'block' });
      const wrongPage = await mismatch.newPage();
      const refused: string[] = [];
      await mismatch.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'preview.invalid') {
          refused.push(url.origin);
          return route.abort();
        }
        const asset = await opened.dispatchFetch(cfg.appOrigin + url.pathname);
        return route.fulfill({ contentType: asset.headers.get('content-type') ?? 'text/plain',
          status: asset.status, body: Buffer.from(await asset.arrayBuffer()) });
      });
      await wrongPage.goto('https://preview.invalid/trip-guide/');
      await wrongPage.getByText(/测试站地址不匹配/).waitFor({ timeout: 8000 });
      assert.deepEqual(refused, []);
      assert.equal(await wrongPage.evaluate(async () => (await indexedDB.databases()).length), 0);
      await mismatch.close();
      const context = await browser.newContext({ serviceWorkers: 'block' });
      context.setDefaultTimeout(8000);
      let login = false, loseNextResponse = false, refreshes = 0;
      const unexpected: string[] = [], errors: string[] = [];
      const calls: string[] = [];
      context.on('weberror', event => errors.push(event.error().message));
      await context.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin + url.pathname === githubAuthorizeUrl) {
          // Simulate top-level navigation without visiting GitHub.
          const callback = worker.authorize(url.href);
          return route.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(callback)})</script>` });
        }
        if (url.origin !== cfg.appOrigin) {
          unexpected.push(url.origin);
          return route.abort();
        }
        // Intercepted requests buffer the whole response, so emulate a
        // network where live notifications are unavailable.
        if (url.pathname.endsWith('/notifications')) return route.abort();
        const api = url.pathname.startsWith('/v1/');
        const requestHeaders = await request.allHeaders();
        if (api) {
          calls.push(url.pathname);
          if (url.pathname === '/v1/auth/refresh') refreshes++;
          // Playwright intercepts before the browser adds Fetch Metadata. Only
          // reconstruct it for the verified app frame's same-origin device GET.
          if (url.pathname === '/v1/devices' && request.method() === 'GET') {
            const frame = new URL(request.frame().url());
            assert.equal(frame.origin + frame.pathname, website);
            requestHeaders['sec-fetch-site'] ??= 'same-origin';
          }
        }
        const result = api
          ? await onRequest({
            request: new Request(url.href, {
              method: request.method(), headers: requestHeaders, body: request.postData() ?? undefined,
            }),
            env: {
              DEMO_CHECKLIST_ENABLED: 'true', TRIP_CHECKLIST_ENABLED: 'true',
              AUTH_PROXY_ENABLED: login ? settings.env.production.vars.AUTH_PROXY_ENABLED : 'false',
              AUTH_TEST: { async fetch(input) {
                const upstream = await worker.fetch(input.url, input.method, Object.fromEntries(input.headers),
                  input.body ? await input.text() : undefined);
                return new Response(await upstream.arrayBuffer(), {
                  status: upstream.status, headers: Object.fromEntries(upstream.headers),
                });
              } },
            },
          })
          : await (login ? opened : closed).dispatchFetch(url.href, { redirect: 'manual' });
        // Playwright routes only the first hop of an HTTP redirect. Follow
        // the actual Worker Location as a new intercepted top-level navigation.
        if (url.href.startsWith(cfg.redirectUri + '?') && result.status === 303) {
          const destination = result.headers.get('location')!;
          assert(destination.startsWith(website + '#auth-return?'));
          return route.fulfill({ contentType: 'text/html',
            body: `<script>location.replace(${JSON.stringify(destination)})</script>` });
        }
        const body = Buffer.from(await result.arrayBuffer());
        if (loseNextResponse && url.pathname === '/v1/auth/refresh') {
          loseNextResponse = false;
          return route.abort();
        }
        const headers = Object.fromEntries(result.headers);
        for (const key of ['content-encoding', 'content-length', 'transfer-encoding', 'connection']) delete headers[key];
        await route.fulfill({ status: result.status, headers, body });
      });
      const page = await context.newPage();
      await page.goto(website);
      await (await settingsPanel(page)).getByText(/登录和内容同步尚未开放/).waitFor();
      assert.equal(calls.length, 0);
      await page.evaluate(() => {
        localStorage.setItem('trip-guide/fonts', '{"body":"kai"}');
        localStorage.setItem('trip-guide/check/jeju/prep/["prep-docs-list","护照原件，出发前确认有效期"]/0', '1');
      });
      await page.goto(website + '#/jeju/prep');
      await page.waitForFunction(() => document.querySelector('[data-check-id=prep-check-passport] input:enabled'));
      const box = page.locator('[data-check-id=prep-check-passport] input');
      assert.equal(await box.isChecked(), false);
      await box.click();
      await page.getByText('已保存到本机').waitFor();
      await page.goto(website + '#/jeju?v=settings');
      await page.getByText(/待上传 1 条/).waitFor();
      assert.equal(await page.getByRole('button', { name: /导入并合并|导出账本|全部备份/ }).count(), 0);
      login = true;
      await page.goto(website);
      await page.reload();
      const panel = await settingsPanel(page);
      const signedIn = '已登录测试环境 · 仅同步测试清单与合成账本';
      const font = panel.getByRole('combobox', { name: '正文' });
      assert.equal(await font.inputValue(), '');
      await font.selectOption('song');
      assert.equal(await page.evaluate(() => localStorage.getItem('auth-test/trip-guide/fonts')), '{"body":"song"}');
      await panel.getByRole('button', { name: '使用配对码登录' }).click();
      const [pair] = await Promise.all([context.waitForEvent('page'), panel.getByRole('link', { name: '打开 GitHub 授权页' }).click()]);
      const code = await pair.locator('strong').textContent();
      assert.match(code ?? '', /^\d{8}$/);
      assert.equal(pair.url(), cfg.redirectUri);
      await pair.close();
      await panel.getByRole('textbox', { name: '配对码' }).fill(code!);
      await panel.getByRole('button', { name: '完成授权' }).click();
      await panel.getByText(signedIn).waitFor();
      await page.goto(website + '#/jeju/ledger?v=entries');
      await page.getByRole('button', { name: /记一笔/ }).click();
      await panel.getByRole('combobox', { name: '币种' }).selectOption('CNY');
      await panel.getByRole('button', { name: '2', exact: true }).click();
      await panel.getByRole('button', { name: /保存/ }).click();
      await panel.waitFor({ state: 'hidden' });
      await page.goto(website + '#/');
      await settingsPanel(page);
      await panel.getByRole('button', { name: '退出登录' }).click();
      await panel.getByRole('button', { name: '确认退出' }).click();
      await panel.getByRole('button', { name: '使用 GitHub 登录' }).click();
      await panel.getByText(signedIn).waitFor();
      assert.equal(page.url(), website + '#/');
      assert.equal(await page.evaluate(() => sessionStorage.getItem('trip-guide-auth-test/attempt')), null);
      assert.equal(await page.evaluate(() => localStorage.getItem('trip-guide/fonts')), '{"body":"kai"}');
      const initialRefreshes = refreshes;
      const tabs = await Promise.all([context.newPage(), context.newPage()]);
      await Promise.all(tabs.map(async tab => {
        await tab.goto(website);
        const other = await settingsPanel(tab);
        await other.getByText(signedIn).waitFor();
        await other.getByText('已同步', { exact: true }).waitFor();
      }));
      await Promise.all(tabs.map(tab => tab.close()));
      const before = refreshes;
      assert.equal(before - initialRefreshes, 2, '每个新标签只续期一次');
      loseNextResponse = true;
      await page.reload();
      await (await settingsPanel(page)).getByText(/会话已失效/).waitFor().catch(async err => {
        console.error('renewals', refreshes - before, 'signed out', await panel.getByText('尚未授权').count(),
          'signed in', await panel.getByText(signedIn).count());
        throw err;
      });
      await page.reload();
      await (await settingsPanel(page)).getByText('尚未授权').waitFor();
      assert.equal(refreshes, before + 1);
      login = false;
      await page.reload();
      await page.goto(website + '#/jeju?v=settings');
      await page.getByText(/消费 1 笔.*待上传 2 条/).waitFor();
      const names = await page.evaluate(async () => (await indexedDB.databases()).map(db => db.name));
      assert(names.includes('trip-guide-local-test') && names.includes('trip-guide-auth-test'));
      assert(!names.some(name => ['trip-guide-local', 'trip-guide-ledger', 'trip-guide-auth-mock'].includes(name!)));
      assert(calls.every(path => path.startsWith('/v1/auth/') || path === '/v1/devices' || path === '/v1/trips/demo-island/operations'));
      assert.deepEqual(unexpected, []);
      assert.deepEqual(errors, []);
      console.log(engine.name(), '通过 Pages 转发的静态版切换、双登录、存储隔离、多标签续期、丢失回执和回退通过。');
    } finally { await browser.close(); }
  }
} finally {
  await Promise.all([closed.dispose(), opened.dispose(), worker.dispose()]);
}
