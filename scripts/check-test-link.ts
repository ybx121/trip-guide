import assert from 'node:assert/strict';
import { get } from 'node:https';
import { randomBytes } from 'node:crypto';
import worker from '../cloudflare/auth-test.json';
import pages from '../cloudflare/pages-test/wrangler.json';
import { testConfig, testOrigin, testReturn } from '../src/auth/test-site';
import project from '../package.json';

// Explicit online check, never part of the offline test suite. Use only
// synthetic requests. An Origin value is just a header, never a request target.
assert.equal(testOrigin, 'https://trip-guide-test-ybx121.pages.dev');
const enabled = worker.vars.AUTH_ENABLED === 'true';
assert.equal(pages.env.production.vars.AUTH_PROXY_ENABLED, String(enabled));
assert.equal(worker.vars.APP_ENV, 'test');
assert.equal(worker.vars.APP_ORIGIN, testOrigin);
const valid = { Origin: testOrigin, 'X-Trip-Environment': 'test', 'Content-Type': 'application/json' };
const production = 'https://ybx121.github.io';
const previous = 'https://trip-guide-web-test.ybx121.workers.dev';

async function probe(path: string, expected: number, headers?: Record<string, string>, method = headers ? 'POST' : 'GET') {
  const url = new URL(path, testOrigin);
  assert.equal(url.origin, testOrigin);
  const start = performance.now();
  const response = await fetch(url, {
    method, headers, body: method === 'POST' ? '{}' : undefined, credentials: 'omit',
    redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(10_000),
  });
  const body = await response.text();
  const ms = Math.round(performance.now() - start);
  console.log(method, path, headers?.Origin ?? '', headers?.['X-Trip-Environment'] ?? '',
    response.status, ms + ' ms', response.headers.get('cf-ray')?.split('-').at(-1) ?? '');
  assert.equal(response.status, expected, path);
  assert(!response.headers.has('location') && !response.headers.has('set-cookie'));
  if (path === '/health' || (path.startsWith('/v1/') && expected !== 404)) {
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert(!response.headers.has('access-control-allow-origin'));
    if (expected === 200 || expected === 503) {
      assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/i);
      const data = JSON.parse(body);
      assert(expected === 200 ? data.ok === true : data.error === 'auth_unavailable');
    } else if (expected === 400) {
      assert(JSON.parse(body).error === 'invalid_request');
    } else assert.equal(body, '');
  }
  return body;
}

console.log(new Date().toISOString(), testOrigin);
const manifest = JSON.parse(await probe(new URL(testReturn).pathname + 'offline-resources.json', 200));
assert.equal(manifest.version, project.version);
assert.equal(manifest.standardPdf, false);
console.log('测试前端', manifest.version, manifest.build);
await probe('/health', 200);
// Empty JSON exercises request validation without creating a login attempt.
const invalidInput = enabled ? 400 : 503;
const unauthenticated = enabled ? 401 : 503;
await probe('/v1/auth/start', invalidInput, valid);
for (const Origin of [production, previous, 'null']) await probe('/v1/auth/start', 403, { ...valid, Origin });
await probe('/v1/auth/start', 403, { ...valid, 'X-Trip-Environment': 'production' });
await probe('/v1/auth/start', 403, {});
for (const action of ['cancel', 'finish', 'refresh', 'logout']) await probe('/v1/auth/' + action, invalidInput, valid);
await probe('/v1/devices', 403);
await probe('/v1/devices', unauthenticated, { 'Sec-Fetch-Site': 'same-origin', 'X-Trip-Environment': 'test' }, 'GET');
await probe('/v1/devices/' + 'x'.repeat(22) + '/revoke', unauthenticated, valid);
await probe('/v1/auth/start', 405);
for (const trip of ['demo-island', 'jeju', 'japan']) for (const action of ['operations', 'notifications']) {
  const path = '/v1/trips/' + trip + '/' + action;
  await probe(path, 401, valid);
  await probe(path, 403, { ...valid, Origin: production });
  await probe(path, 403, { ...valid, 'X-Trip-Environment': 'production' });
  await probe(path, 405);
}
for (const trip of ['jeju', 'japan']) for (const action of ['exchange', 'notifications']) {
  const path = '/v1/test-ledgers/' + trip + '/' + action;
  await probe(path, 401, valid);
  await probe(path, 403, { ...valid, Origin: production });
  await probe(path, 403, { ...valid, 'X-Trip-Environment': 'production' });
  await probe(path, 405);
}
const historyPath = '/v1/test-history/exchange';
await probe(historyPath, 401, valid);
await probe(historyPath, 403, { ...valid, Origin: production });
await probe(historyPath, 403, { ...valid, 'X-Trip-Environment': 'production' });
await probe(historyPath, 405);
for (const path of ['/v1/test-history/upload', '/v1/trips/korea/operations', '/v1/trips/jeju/ledger', '/v1/trips/japan/backups', '/v1/trips/demo-island/ledger',
  '/v1/test-ledgers/other/exchange', '/v1/events', '/v1/heads', '/v1/sync', '/v1/backups']) await probe(path, 404);

// A browser navigates to this URL without the app's custom headers. Use
// HTTPS directly so fetch() doesn't rewrite Sec-Fetch-Mode to cors.
async function callback(query: string, expected: number) {
  const url = new URL(testConfig.redirectUri);
  assert.equal(url.origin, testOrigin);
  url.search = query;
  const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
    get(url, {
      signal: AbortSignal.timeout(10_000),
      headers: { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'cross-site' },
    }, resolve).on('error', reject);
  });
  let body = '';
  for await (const chunk of response) body += chunk;
  const h = response.headers;
  console.log('GET', url.pathname, response.statusCode);
  assert.equal(response.statusCode, expected);
  assert(!h.location && !h['set-cookie'] && !h['access-control-allow-origin']);
  assert.equal(h['cache-control'], 'no-store');
  assert.equal(h['referrer-policy'], 'no-referrer');
  assert.match(h['content-type'] ?? '', /^text\/html\b/);
  const nonce = body.match(/<script nonce="([\w-]+)">history\.replaceState/)?.[1];
  assert(nonce && h['content-security-policy']?.includes("script-src 'nonce-" + nonce + "'"));
  assert(!body.includes('synthetic-') && !body.includes(state));
  assert(body.includes('<a href="' + testReturn + '" rel="noreferrer">'));
}
// No valid authorization code or user-issued state is used in these requests.
const state = randomBytes(32).toString('base64url');
const issuer = 'iss=' + encodeURIComponent('https://github.com/login/oauth');
await callback('', invalidInput);
await callback('state=' + state + '&code=synthetic-code', invalidInput);
await callback('code=synthetic-code&' + issuer + '&state=' + state, invalidInput);
await callback('state=' + state + '&code=synthetic-code&iss=https://example.invalid', 400);
await callback('state=' + state + '&error=access_denied&' + issuer + '&' + issuer, 400);
await callback('state=' + state + '&error=access_denied&error_description=synthetic-denied', invalidInput);
await callback('state=' + state + '&code=synthetic-code&code=duplicate', 400);
console.log(enabled ? '测试认证入口已开放，非法请求被拒绝。' : '登录保持关闭。', '来源隔离、回调清理、指定测试清单与合成账本及真实账本与备份入口关闭检查通过。');
