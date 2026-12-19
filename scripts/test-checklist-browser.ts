import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { once } from 'node:events';
import { resolve, join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { Miniflare, convertV4MiniflareOptions, Response as LocalResponse } from 'miniflare';
import { chromium, webkit, type Page } from 'playwright';
import { onRequest } from '../server/pages-test';
import { demoPath, demoRequest, watchPath, protocols, scopeFor, operationsPath, type Operation } from '../src/sync/demo';
import { testConfig as cfg } from '../src/auth/test-site';
import { localWorker } from './support/local-worker';
import { ledgerScope, ledgerRequest, ledgerWatch, ledgerPath, type Command } from '../src/sync/ledger/protocol';
import { historyPath, historyRequest, type HistoryCommand } from '../src/sync/ledger/history-protocol';
import { testLedgerPanel } from './support/test-ledger-panel';
import settings from '../cloudflare/pages-test/wrangler.json';

// Local HTTPS tunnel for Chromium and WebKit. No CONNECT can reach the internet.
// Exercise real streaming bodies and the service worker without routing browser requests.
const backend = await localWorker();
const site = cfg.appReturnUrl;
const host = new URL(site).hostname;
const unexpected: string[] = [];
const writes: string[] = [];
const tripWrites: Operation[] = [];
let drop = false;
let dropLedger = false, dropHistory = false;
const historyWrites: HistoryCommand[] = [];
const ledgerWrites: Command[] = [];
let ledgerReads = 0;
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
      const trip = scopeFor(url.pathname);
      const ledger = ledgerScope(url.pathname);
      let command: Command | undefined;
      let historical: HistoryCommand | undefined;
      if (url.pathname === historyPath) {
        historical = historyRequest.parse(JSON.parse(body!)).command;
        if (historical) historyWrites.push(historical);
      } else if (ledger) {
        ledgerReads++;
        if (url.pathname === ledgerPath(ledger)) {
          command = ledgerRequest(ledger).parse(JSON.parse(body!)).command;
          if (command) ledgerWrites.push(command);
        } else ledgerWatch(ledger).parse(JSON.parse(body!));
      } else if (trip && trip !== 'demo-island') {
        if (url.pathname === operationsPath(trip)) {
          const payload = protocols[trip].request.parse(JSON.parse(body!));
          if (payload.operation) tripWrites.push(payload.operation);
        }
      } else if (url.pathname === demoPath) {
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
      if (dropHistory && historical && response.ok) {
        dropHistory = false;
        return new LocalResponse(null, { status: 503 });
      }
      if (dropLedger && command && response.ok) {
        dropLedger = false;
        return new LocalResponse(null, { status: 503 });
      }
      if (drop && trip && url.pathname === operationsPath(trip) && body && JSON.parse(body).operation && response.ok) {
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
    const context = await browser.newContext({ ignoreHTTPSErrors: true, serviceWorkers: 'allow' });
    const p = await context.newPage();
    p.setDefaultTimeout(12000);
    p.on('pageerror', e => errors.push(e.name));
    await p.goto(site);
    await p.getByText('基础阅读已就绪', { exact: true }).waitFor();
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
  assert.equal(errors.length, 0, errors.join());
  console.log('丢失回执后原操作重试只提交一次，无账本、备份或其他业务请求。');

  assert.equal(ledgerReads, 0);
  await testLedgerPanel(a, b, () => { dropLedger = true; });
  assert(!dropLedger);
  assert.equal(ledgerWrites.length, 12);
  assert.deepEqual(ledgerWrites[0], ledgerWrites[1]);
  assert.equal(new Set(ledgerWrites.map(c => c.id)).size, 11);
  const countsByTrip = await (await backend.database()).prepare(`SELECT e.trip, count(*) n, count(r.op_id) receipts,
    max(r.revision) revision FROM test_ledger_events e LEFT JOIN test_ledger_receipts r USING(channel,trip,op_id)
    WHERE e.channel='session' GROUP BY e.trip ORDER BY e.trip`).all();
  assert.deepEqual(countsByTrip.results, [{ trip: 'japan', n: 1, receipts: 1, revision: 1 }, { trip: 'jeju', n: 10, receipts: 10, revision: 10 }]);
  assert.deepEqual(unexpected, []);
  assert.equal(errors.length, 0, errors.join());
  console.log('合成账本断网重开、双向同步、原 ID 补传、两类冲突、AA 结清撤销与多旅行隔离通过。');

  {
    const open = '打开合成历史账本';
    const area = (p: Page) => p.locator('.synthetic-history');
    const see = (p: Page, value: string | RegExp) => area(p).getByText(value, { exact: true }).waitFor();
    const click = (p: Page, name: string) => area(p).getByRole('button', { name, exact: true }).click();
    assert.equal(historyWrites.length, 0);
    await click(a, open);
    await see(a, '历史账本版本 0 · 0 笔支出 · ¥0.00');
    await click(a, '确认导入电脑副本');
    await see(a, '历史账本版本 1 · 10 笔支出 · ¥863.11');
    await click(b, open);
    await see(b, '历史账本版本 1 · 10 笔支出 · ¥863.11');
    assert.equal(await area(b).getByText('确认合并 iPad 副本').count(), 0);
    await click(b, '确认两边的乙是同一人');
    await see(b, '预计新增 17 笔支出，合计 27 笔 · ¥898.64');
    assert.equal(historyWrites.length, 1);
    await b.context().setOffline(true);
    await see(b, /离线 · 无待上传/);
    await click(b, '确认合并 iPad 副本');
    await see(b, '离线 · 历史副本待上传 1 条');
    await b.reload();
    await button(b, '设置').click();
    await click(b, open);
    await see(b, '离线 · 历史副本待上传 1 条');
    await see(b, '历史账本版本 1 · 10 笔支出 · ¥863.11');
    assert.equal(historyWrites.length, 1);
    dropHistory = true;
    await b.context().setOffline(false);
    const final = '历史账本版本 2 · 27 笔支出 · ¥898.64';
    await see(b, final);
    assert(!dropHistory);
    assert.deepEqual(historyWrites[1], historyWrites[2]);
    await click(a, '刷新历史副本');
    await see(a, final);
    for (const p of [a, b]) {
      await see(p, '我应收 ¥848.76 · 乙应付 ¥400.13 · 丙应付 ¥448.63');
      await click(p, '重复导入本机副本');
      await see(p, '重复导入已核对，新增 0 笔。');
      await see(p, final);
      await click(p, '收起合成历史账本');
    }
    const counts = await (await backend.database()).prepare(`SELECT count(*) n, max(revision) revision,
      count(distinct actor) actors, sum(outcome='applied') applied FROM test_history_imports`).first();
    assert.deepEqual(counts, { n: 4, revision: 2, actors: 2, applied: 2 });
    assert.equal(historyWrites.length, 5);
    console.log('历史副本通过双端合并、成员确认、离线重开、丢失回执补传及双方重复导入。');
  }

  const path = { jeju: site + '#/jeju/prep', japan: site + '#/japan' };
  const panel = (p: Page) => p.locator('.trip-checklist');
  const item = (p: Page, id: string) => p.locator('[data-check-id=prep-check-' + id + '] input');
  const activate = async (p: Page, trip: keyof typeof path) => {
    await p.goto(path[trip]);
    await button(p, '开启本次旅行清单同步').click();
    await panel(p).getByText(/已连接实时通知/).waitFor();
  };
  const at = async (p: Page, v: number) => {
    await version(p, v);
    await panel(p).getByText(/已同步/).waitFor();
  };
  const counts = async (trip: string) => (await backend.database()).prepare(
    'SELECT count(*) as n FROM test_checklist_commits WHERE trip=?').bind(trip).first('n');
  const prefix = 'auth-test/trip-guide/check/jeju/';
  await a.evaluate(prefix => {
    localStorage.setItem(prefix + 'prep/["prep-packing-list","充电器"]/0', '1');
    localStorage.setItem(prefix + 'prep/["prep-packing-list","转换插头"]/0', '0');
    localStorage.setItem(prefix + 'prep/["old-block","未知测试事项"]/0', '1');
    localStorage.setItem('trip-guide/check/jeju/prep/["prep-packing-list","牙膏"]/0', '1');
  }, prefix);
  await a.goto(path.jeju);
  await panel(a).getByText(/已操作 2 项/).waitFor();
  assert(await item(a, 'charger').isChecked());
  assert(!(await item(a, 'toothpaste').isChecked()));
  await item(a, 'toothbrush').click();
  await panel(a).getByText(/已操作 3 项/).waitFor();
  await item(a, 'toothbrush').click();
  await a.locator('[data-check-id=prep-check-toothbrush] input:enabled:not(:checked)').waitFor();
  assert.equal(tripWrites.length, 0);
  assert.equal(await counts('jeju'), 0);
  await activate(a, 'jeju');
  await at(a, 3);
  assert.equal(await counts('jeju'), 3);
  assert.deepEqual(tripWrites.map(row => [row.item, row.checked]).sort(), [
    ['prep-check-adapter', false], ['prep-check-charger', true], ['prep-check-toothbrush', false],
  ]);
  await a.goto(site + '#/jeju?v=settings');
  await a.getByText(/未知测试事项 · 旧状态/).waitFor();
  await a.goto(path.jeju);
  await at(a, 3);
  assert.equal(await a.evaluate(prefix => localStorage.getItem(prefix + 'prep/["prep-packing-list","充电器"]/0'), prefix), '1');
  await activate(b, 'jeju');
  await at(b, 3);
  assert(await item(b, 'charger').isChecked());
  assert.equal(tripWrites.length, 3);
  console.log('济州岛旧键映射、明确取消、本机队列压缩、未识别事项保留、授权前不上传和重复打开通过。');

  await activate(a, 'japan');
  await at(a, 0);
  assert(!(await item(a, 'charger').isChecked()));
  await item(a, 'adapter').click();
  await at(a, 1);
  await at(b, 3);
  assert(!(await item(b, 'adapter').isChecked()));
  await activate(b, 'japan');
  await at(b, 1);
  assert(await item(b, 'adapter').isChecked());
  assert(!(await item(b, 'charger').isChecked()));
  console.log('日本和济州岛两个同名同 ID 项目保持独立，版本和通知按旅行区分。');

  await Promise.all([a, b].map(p => p.goto(path.jeju)));
  await Promise.all([a, b].map(p => at(p, 3)));
  // Close the WebKit page and launch a fresh one offline with the same site storage.
  const context = b.context();
  await context.setOffline(true);
  await panel(b).getByText(/离线/).waitFor();
  await item(b, 'toothpaste').click();
  await panel(b).getByText(/待上传 1 条/).waitFor();
  await b.close();
  const reopened = await context.newPage();
  reopened.setDefaultTimeout(12000);
  reopened.on('pageerror', e => errors.push(e.name));
  await reopened.goto(path.jeju);
  await panel(reopened).getByText(/离线.*待上传 1 条/).waitFor();
  assert(await item(reopened, 'toothpaste').isChecked());
  assert.equal(await counts('jeju'), 3);
  drop = true;
  await context.setOffline(false);
  await Promise.all([a, reopened].map(p => at(p, 4)));
  assert(!drop);
  assert.equal(tripWrites.length, 6);
  assert.equal(tripWrites.at(-1)!.id, tripWrites.at(-2)!.id);
  assert(await item(a, 'toothpaste').isChecked());
  await reopened.reload();
  await at(reopened, 4);
  assert.equal(await counts('jeju'), 4);
  assert.equal(await counts('japan'), 1);
  assert.equal(errors.length, 0, errors.join());
  assert.deepEqual(unexpected, []);
  console.log('WebKit 断网关闭页面后离线重开、重连补传、提交后丢失回执、原 ID 重试只入库一次通过。');

  // A separate, disposable profile tests a real browser process restart.
  const profile = await mkdtemp(join(tmpdir(), 'trip-guide-cold-start-'));
  const launchProfile = (offline: boolean) => chromium.launchPersistentContext(profile, {
    ...launch, offline, ignoreHTTPSErrors: true, args: ['--ignore-certificate-errors'],
  });
  let profileContext = await launchProfile(false);
  try {
    const original = profileContext.pages()[0];
    original.setDefaultTimeout(12000);
    await original.goto(site);
    await original.getByText('基础阅读已就绪', { exact: true }).waitFor();
    await button(original, '设置').click();
    await button(original, '使用 GitHub 登录').click();
    await synced(original);
    await activate(original, 'japan');
    await at(original, 1);
    await profileContext.setOffline(true);
    await panel(original).getByText(/离线/).waitFor();
    await item(original, 'charger').click();
    await panel(original).getByText(/待上传 1 条/).waitFor();
    await profileContext.close();
    profileContext = await launchProfile(true);
    const cold = profileContext.pages()[0];
    cold.setDefaultTimeout(12000);
    await cold.goto(path.japan);
    await panel(cold).getByText(/离线.*待上传 1 条/).waitFor();
    assert(await item(cold, 'charger').isChecked());
    assert(await item(cold, 'adapter').isChecked());
    assert.equal(await counts('japan'), 1);
    await cold.goto(site + '#/');
    await profileContext.setOffline(false);
    await a.goto(path.japan);
    await at(a, 2);
    assert(await item(a, 'charger').isChecked());
    await cold.goto(path.japan);
    await at(cold, 2);
    assert.equal(await counts('japan'), 2);
    assert.equal(await counts('jeju'), 4);
    console.log('Chromium 进程完全退出、同一临时配置断网启动、回到首页联网补传和另一端接收通过。');
  } finally {
    await profileContext.close();
    await rm(profile, { recursive: true, force: true });
  }
  assert.deepEqual(unexpected, []);
} finally {
  await Promise.all(browsers.map(b => b.close()));
  tunnel.close();
  await front.dispose();
  await backend.dispose();
}
