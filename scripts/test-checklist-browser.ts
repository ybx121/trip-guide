import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { Miniflare, convertV4MiniflareOptions, Response as LocalResponse } from 'miniflare';
import { chromium, webkit, type Page } from 'playwright';
import { onRequest } from '../server/pages-test';
import { demoPath, demoRequest, watchPath } from '../src/sync/demo';
import { testConfig as cfg } from '../src/auth/test-site';
import { localWorker } from './support/local-worker';
import settings from '../cloudflare/pages-test/wrangler.json';

// Local HTTPS tunnel for Chromium and WebKit. No CONNECT can reach the internet.
// Exercise real streaming bodies and the service worker without routing browser requests.
const backend = await localWorker();
const site = cfg.appReturnUrl;
const host = new URL(site).hostname;
const unexpected: string[] = [];
const writes: string[] = [];
let drop = false;
const front = new Miniflare({ ...convertV4MiniflareOptions({
  host: '127.0.0.1', https: true, cf: false, modules: true,
  compatibilityDate: settings.compatibility_date,
  script: `export default {fetch(req,env) {return env.ROUTER.fetch(req)}}`,
  assets: { directory: resolve('cloudflare/pages-test', settings.pages_build_output_dir),
    routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: false },
    assetConfig: { html_handling: 'auto-trailing-slash', not_found_handling: 'none' } },
  serviceBindings: {
    async ROUTER(req) {
      const url = new URL(req.url);
      if (url.hostname === 'github.com' && url.pathname === '/login/oauth/authorize') {
        const callback = new URL(backend.authorize(req.url));
        callback.searchParams.set('iss', 'https://github.com/login/oauth');
        return new LocalResponse(null, { status: 302, headers: { Location: callback.href } });
      }
      if (url.origin !== cfg.appOrigin || !url.pathname.startsWith('/v1/')) return new LocalResponse(null, { status: 404 });
      const body = req.body ? await req.text() : undefined;
      if (url.pathname === demoPath) {
        const input = demoRequest.parse(JSON.parse(body!));
        if (input.operation) writes.push(input.operation.id);
      } else if (![watchPath, '/v1/devices'].includes(url.pathname) && !url.pathname.startsWith('/v1/auth/')) {
        unexpected.push(url.pathname);
      }
      const response = await onRequest({
        request: new Request(req.url, { method: req.method, headers: Object.fromEntries(req.headers), body }),
        env: { ...settings.env.production.vars, AUTH_TEST: { async fetch(input) {
          const upstream = await backend.fetch(input.url, input.method, Object.fromEntries(input.headers),
            input.body ? await input.text() : undefined);
          return new Response(upstream.body as ReadableStream, {
            status: upstream.status, headers: Object.fromEntries(upstream.headers),
          });
        } } },
      });
      if (drop && url.pathname === demoPath && body && JSON.parse(body).operation && response.ok) {
        drop = false;
        return new LocalResponse(null, { status: 503 });
      }
      return new LocalResponse(response.body as unknown as ConstructorParameters<typeof LocalResponse>[0], { status: response.status, headers: Object.fromEntries(response.headers) });
    },
  },
}), logRequests: false });
const tunnel = createServer();
const port = Number((await front.ready).port);
tunnel.on('connect', (req, client, head) => {
  if (![host + ':443', 'github.com:443'].includes(req.url ?? '')) return client.destroy();
  const socket = connect(port, '127.0.0.1', () => {
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head.length) socket.write(head);
    client.pipe(socket).pipe(client);
  });
  client.on('error', () => socket.destroy());
  socket.on('error', () => client.destroy());
});
tunnel.listen(0, '127.0.0.1');
await once(tunnel, 'listening');
const addr = tunnel.address();
assert(addr && typeof addr === 'object');
const launch = { proxy: { server: 'http://127.0.0.1:' + addr.port } };
const browsers = await Promise.all([chromium.launch({ ...launch, args: ['--ignore-certificate-errors'] }), webkit.launch(launch)]);
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true });
const check = (p: Page, name: string) => p.getByRole('checkbox', { name, exact: true });
const synced = (p: Page) => p.getByText('已同步', { exact: true }).waitFor();
const version = (p: Page, n: number) => p.getByText('清单版本 ' + n + ' ·').waitFor();
const errors: string[] = [];
try {
  await backend.migrate();
  const [a, b] = await Promise.all(browsers.map(async browser => {
    const p = await browser.newPage({ ignoreHTTPSErrors: true, serviceWorkers: browser.browserType() === webkit ? 'block' : 'allow' });
    p.setDefaultTimeout(12000);
    p.on('pageerror', e => errors.push(e.name));
    await p.goto(site);
    if (browser.browserType() === chromium) await p.getByText('基础阅读已就绪', { exact: true }).waitFor();
    await button(p, '设置').click();
    await button(p, '使用 GitHub 登录').click();
    await p.getByText(/已连接实时通知/).waitFor();
    await synced(p);
    return p;
  }));
  const both = async (n: number) => {
    await Promise.all([a, b].map(async p => { await version(p, n); await synced(p); }));
  };
  await both(0);
  const start = performance.now();
  await check(a, '遮阳帽').check();
  await both(1);
  assert(await check(b, '遮阳帽').isChecked());
  await check(b, '水壶').check();
  await both(2);
  assert(await check(a, '水壶').isChecked());
  console.log('双向自动接收通过，总计', Math.round(performance.now() - start), 'ms');
  await a.context().setOffline(true);
  await a.getByText('离线', { exact: true }).waitFor();
  await check(a, '雨衣').check();
  await a.getByText(/待上传 1 条/).waitFor();
  await check(a, '相机').check();
  await a.getByRole('checkbox', { name: '相机', checked: true, disabled: false }).waitFor();
  await check(a, '相机').uncheck();
  await a.getByRole('checkbox', { name: '相机', checked: false, disabled: false }).waitFor();
  await a.getByText(/待上传 2 条/).waitFor();
  await a.reload();
  await button(a, '设置').click();
  await a.getByText(/待上传 2 条/).waitFor();
  assert(await check(a, '雨衣').isChecked());
  assert(!(await check(a, '相机').isChecked()));
  await check(b, '相机').check();
  await version(b, 3);
  await a.context().setOffline(false);
  await Promise.all([a, b].map(p => p.getByText(/冲突待确认 1 项/).waitFor()));
  assert(await check(b, '雨衣').isChecked());
  await button(b, '确定取消勾选').click();
  await both(6);
  assert(!(await check(a, '相机').isChecked()));
  console.log('断网保存、无离线包重开、自动补传、相反意图冲突和明确裁决通过。');
  drop = true;
  await check(b, '水壶').uncheck();
  await both(7);
  assert(!drop && writes.at(-1) === writes.at(-2));
  assert(!(await check(a, '水壶').isChecked()));
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
  console.log('丢失回执后原操作重试只提交一次，无账本、备份或其他业务请求。');
} finally {
  await Promise.all(browsers.map(b => b.close()));
  tunnel.close();
  await front.dispose();
  await backend.dispose();
}
