import { describe, expect, it } from 'vitest';
import { checkedAuthorizationUrl } from '../src/auth/authorization';
import { githubAuthorizeUrl, validateAuthConfig } from '../src/auth/config';
import { testConfig, testOrigin } from '../src/auth/test-site';
import { authorizationUrl, random } from '../server/auth/github';
import worker from '../server/worker';
import api from '../cloudflare/auth-test.json';
import site from '../cloudflare/pages-test/wrangler.json';
import routes from '../cloudflare/pages-test/_routes.json';
import { snapshot } from '../src/sync/ledger/history-plan';
import { historyPath } from '../src/sync/ledger/history-protocol';
import { onRequest } from '../server/pages-test';

describe('独立测试站的构建与身份边界', () => {
  it('历史账本只转发登录测试请求，过滤额外资料且能独立关闭', async () => {
    const headers = { Origin: testOrigin, 'X-Trip-Environment': 'test', 'Content-Type': 'application/json',
      Authorization: 'Bearer ' + 'a'.repeat(43) };
    let calls = 0;
    const run = (vars = {}, extra = {}, payload = {}) => onRequest({
      request: new Request(testOrigin + historyPath, { method: 'POST', headers: { ...headers, ...extra }, body: '{"protocol":1}' }),
      env: { ...site.env.production.vars, ...vars, AUTH_TEST: { async fetch() {
        calls++;
        return Response.json({ view: { ...snapshot(1, 'pc'), ...payload }, receipt: null },
          { headers: { 'Cache-Control': 'no-store' } });
      } } },
    });
    expect((await run({ TEST_HISTORY_ENABLED: 'false' })).status).toBe(404);
    expect((await run({ AUTH_PROXY_ENABLED: 'false' })).status).toBe(404);
    expect((await run({}, { Origin: 'https://ybx121.github.io' })).status).toBe(403);
    expect((await run({}, { Authorization: '' })).status).toBe(401);
    expect(calls).toBe(0);
    expect((await run({ TEST_LEDGER_ENABLED: 'false' })).status).toBe(200);
    for (const extra of [{ ledger: {} }, { backup: {} }, { synthetic: false }, { environment: 'production' }]) {
      expect((await run({}, {}, extra)).status).toBe(502);
    }
  });

  it('合成账本仅允许同源测试会话，拒绝预览、跨旅行、附带真实数据的回包', async () => {
    const headers = { Origin: testOrigin, 'X-Trip-Environment': 'test', 'Content-Type': 'application/json',
      Authorization: 'Bearer ' + 'a'.repeat(43) };
    const book = { environment: 'test', protocol: 1, synthetic: true, trip: 'jeju', revision: 0, entries: [],
      deleted: [], suggestions: [], balances: [0, 0, 0], conflicts: [], settlements: [] };
    let calls = 0;
    let reply: unknown = book;
    const env = { ...site.env.production.vars, AUTH_TEST: { async fetch(input: Request) {
      calls++;
      expect(input.headers.get('Authorization')).toBe(headers.Authorization);
      expect(input.headers.has('Cookie')).toBe(false);
      return Response.json({ book: reply, receipt: null }, { headers: { 'Cache-Control': 'no-store' } });
    } } };
    const run = (path: string, extra = {}, config = env, origin = testOrigin) => onRequest({ env: config,
      request: new Request(origin + '/v1/test-ledgers/' + path, { method: 'POST',
        headers: { ...headers, Cookie: 'ignored', ...extra }, body: JSON.stringify({ protocol: 1, trip: 'jeju' }) }) });
    for (const path of ['jeju/exchange', 'jeju/notifications']) {
      expect((await run(path, {}, { ...env, TEST_LEDGER_ENABLED: 'false' })).status).toBe(404);
      expect((await run(path, {}, { ...env, AUTH_PROXY_ENABLED: 'false' })).status).toBe(404);
      expect((await run(path, { Origin: 'https://ybx121.github.io' })).status).toBe(403);
      expect((await run(path, { 'X-Trip-Environment': 'production' })).status).toBe(403);
      expect((await run(path, { Authorization: '' })).status).toBe(401);
      expect((await run(path, {}, env, 'https://preview.example.org')).status).toBe(403);
    }
    expect((await run('other/exchange')).status).toBe(404);
    expect(calls).toBe(0);
    expect((await run('jeju/exchange')).status).toBe(200);
    expect((await run('japan/exchange')).status).toBe(502);
    expect((await run('jeju/notifications')).status).toBe(502);
    for (const override of [{ synthetic: false }, { environment: 'production' }, { ledger: {} },
      { balances: [1, 0, 0] }, { revision: 1, entries: [{ slot: 'meal', version: 1, amountFen: 102 }] }]) {
      reply = { ...book, ...override };
      expect((await run('jeju/exchange')).status).toBe(502);
    }
  });

  it('测试 Pages 只有固定站点绑定独立测试 Worker，没有预览绑定、数据库或公网上游', () => {
    expect(validateAuthConfig(testConfig, testOrigin)).toEqual(testConfig);
    expect(testOrigin).toBe('https://trip-guide-test-ybx121.pages.dev');
    expect(testConfig.appOrigin).toBe('https://' + site.name + '.pages.dev');
    expect(testConfig.apiOrigin).toBe(testOrigin);
    expect(site.pages_build_output_dir).toBe('../../.local-build/web-test-auth');
    expect(site).not.toHaveProperty('services');
    expect(site).not.toHaveProperty('vars');
    expect(site).not.toHaveProperty('d1_databases');
    expect(api.name).toBe('trip-guide-sync-test');
    expect(site.env).toEqual({
      production: { vars: { AUTH_PROXY_ENABLED: 'true', DEMO_CHECKLIST_ENABLED: 'true', TRIP_CHECKLIST_ENABLED: 'true', TEST_LEDGER_ENABLED: 'true', TEST_HISTORY_ENABLED: 'true' }, services: [{ binding: 'AUTH_TEST', service: api.name }] },
      preview: { services: [] },
    });
    expect(routes).toEqual({ version: 1, include: [
      '/health', '/v1/auth/start', '/v1/auth/cancel', '/v1/auth/finish', '/v1/auth/refresh', '/v1/auth/logout',
      '/v1/auth/github/callback', '/v1/devices', '/v1/devices/*',
      '/v1/trips/demo-island/operations', '/v1/trips/demo-island/notifications',
      '/v1/trips/jeju/operations',
      '/v1/trips/jeju/notifications',
      '/v1/trips/japan/operations',
      '/v1/trips/japan/notifications',
      '/v1/test-ledgers/jeju/exchange', '/v1/test-ledgers/jeju/notifications',
      '/v1/test-ledgers/japan/exchange', '/v1/test-ledgers/japan/notifications',
      '/v1/test-history/exchange',
    ], exclude: [] });
    expect(api.workers_dev).toBe(false);
    expect(api.preview_urls).toBe(false);
    expect(api.secrets.required).toEqual(['GITHUB_CLIENT_SECRET', 'SESSION_SECRET']);
    expect(api.d1_databases).toEqual([{
      binding: 'DB', database_name: 'trip-guide-data-test',
      database_id: '95938a86-39f0-4da7-be06-372ab5955e53',
      migrations_dir: '../server/migrations',
    }]);
    expect(api.vars).toEqual({
      APP_ENV: 'test', APP_ORIGIN: testOrigin, APP_RETURN_URL: testConfig.appReturnUrl,
      GITHUB_CLIENT_ID: testConfig.clientId, GITHUB_REDIRECT_URI: testConfig.redirectUri,
      GITHUB_ALLOWED_USER_ID: String(testConfig.owner), AUTH_ENABLED: 'true', DEMO_CHECKLIST_ENABLED: 'true', TRIP_CHECKLIST_ENABLED: 'true',
      TEST_LEDGER_ENABLED: 'true', TEST_HISTORY_ENABLED: 'true', TEST_WORKER_VERSION: '0.8.0-beta.10',
    });
  });

  it('已绑定数据库且关闭登录时，健康检查、登录和回调均不读写 D1', async () => {
    let touched = false;
    const DB = new Proxy({} as import('@cloudflare/workers-types').D1Database, {
      get() { touched = true; throw Error('unexpected D1 access'); },
    });
    const bindings = { ...api.vars, AUTH_ENABLED: 'false', DB, GITHUB_CLIENT_SECRET: 'fixture-only', SESSION_SECRET: 'x'.repeat(32) };
    const request = new Request(testOrigin + '/v1/auth/start', {
      method: 'POST', headers: { Origin: testOrigin, 'X-Trip-Environment': 'test' },
    });
    expect((await worker.fetch(new Request(testOrigin + '/health'), bindings)).status).toBe(200);
    expect((await worker.fetch(request, bindings)).status).toBe(503);
    expect((await worker.fetch(new Request(testConfig.redirectUri), bindings)).status).toBe(503);
    expect((await worker.fetch(request, { ...bindings, APP_ENV: 'production' })).status).toBe(403);
    expect(touched).toBe(false);
  });

  it('仅转发探测请求，正式来源、错误环境和未开放的路径均不触达服务绑定', async () => {
    const seen: Request[] = [];
    const env = { AUTH_TEST: { fetch(input: Request) {
      seen.push(input);
      return worker.fetch(input, api.vars);
    } } };
    const run = (url: string, init?: RequestInit) => onRequest({ request: new Request(url, init), env });
    const health = testOrigin + '/health', start = testOrigin + '/v1/auth/start';
    const headers = { Origin: testOrigin, 'X-Trip-Environment': 'test' };
    expect(await (await run(health)).json()).toEqual({ ok: true });
    const closed = await run(start, { method: 'POST', body: 'ignored', headers: {
      ...headers, Authorization: 'Bearer ignored', Cookie: 'ignored=1',
    } });
    expect(closed.status).toBe(503);
    expect(await closed.json()).toEqual({ error: 'auth_unavailable' });
    expect(seen[1].body).toBeNull();
    expect(Object.fromEntries(seen[1].headers)).toEqual({ origin: testOrigin, 'x-trip-environment': 'test' });

    for (const origin of ['https://ybx121.github.io', 'https://preview.trip-guide-test-ybx121.pages.dev',
      'https://trip-guide-web-test.ybx121.workers.dev', 'https://trip-guide-sync-test.ybx121.workers.dev']) {
      expect((await run(origin + '/health')).status).toBe(403);
      expect((await run(start, { method: 'POST', headers: { ...headers, Origin: origin } })).status).toBe(403);
    }
    const invalidHeaders: HeadersInit[] = [{}, { Origin: testOrigin }, { ...headers, Origin: 'null' },
      { ...headers, 'X-Trip-Environment': 'production' }];
    for (const invalid of invalidHeaders) {
      expect((await run(start, { method: 'POST', headers: invalid })).status).toBe(403);
    }
    expect((await run(health + '?query=1')).status).toBe(400);
    expect((await run(health, { method: 'POST' })).status).toBe(405);
    expect((await run(testOrigin + '/v1/events')).status).toBe(404);
    expect((await run(testOrigin + '/v1/devices')).status).toBe(403);
    expect(seen).toHaveLength(2);
  });

  it('绑定缺失、抛错或意外开放登录时不会伪造健康状态或返回授权信息', async () => {
    const request = new Request(testOrigin + '/health');
    expect((await onRequest({ request, env: {} })).status).toBe(502);
    expect((await onRequest({ request, env: { AUTH_TEST: {
      async fetch() { throw new Error('unavailable'); },
    } } })).status).toBe(502);
    const response = await onRequest({
      request: new Request(testOrigin + '/v1/auth/start', {
        method: 'POST', headers: { Origin: testOrigin, 'X-Trip-Environment': 'test' },
      }),
      env: { AUTH_TEST: { async fetch() {
        return Response.json({ authorizationUrl: 'invalid' }, { headers: { 'Cache-Control': 'no-store' } });
      } } },
    });
    expect(response.status).toBe(502);
    expect(await response.text()).toBe('');
  });

  it('缺少密钥或数据库时只提供健康检查。不会开放认证、同步或在响应中回传临时参数', async () => {
    const fetchLocal = (url: string) => worker.fetch(new Request(url), api.vars);
    expect(await (await fetchLocal(testConfig.apiOrigin + '/health')).json()).toEqual({ ok: true });
    expect((await fetchLocal('https://trip-guide-sync.ybx121.workers.dev/health')).status).toBe(403);
    expect((await fetchLocal(testConfig.apiOrigin + '/v1/auth/start')).status).toBe(503);
    expect((await fetchLocal(testConfig.apiOrigin + '/v1/events')).status).toBe(404);
    const response = await fetchLocal(testConfig.redirectUri + '?state=synthetic-state&code=synthetic-code');
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    const body = await response.text();
    expect(body).toContain('history.replaceState');
    expect(body).not.toContain('synthetic-');
  });

  it('客户端只接受登记的 GitHub S256 请求，拒绝错配、重复字段、额外范围和跨环境返回', () => {
    const valid = authorizationUrl(testConfig, random(), random());
    const check = (url: URL) => checkedAuthorizationUrl(url.href, githubAuthorizeUrl, testConfig);
    expect(check(valid)).toBe(valid.href);
    for (const change of [
      (url: URL) => { url.hostname = 'example.invalid'; },
      (url: URL) => { url.username = 'name'; },
      (url: URL) => { url.hash = 'fragment'; },
      (url: URL) => url.searchParams.set('redirect_uri', 'https://example.invalid/'),
      (url: URL) => url.searchParams.set('client_id', 'different-app'),
      (url: URL) => url.searchParams.set('scope', 'repo'),
      (url: URL) => url.searchParams.append('client_id', testConfig.clientId),
      (url: URL) => url.searchParams.append('state', random()),
      (url: URL) => url.searchParams.set('state', 'invalid'),
      (url: URL) => url.searchParams.delete('code_challenge'),
      (url: URL) => url.searchParams.set('code_challenge_method', 'plain'),
    ]) {
      const url = new URL(valid);
      change(url);
      expect(() => check(url)).toThrow();
    }
  });
});
