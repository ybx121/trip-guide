import assert from 'node:assert/strict';
import { get } from 'node:https';
import { testConfig, testOrigin, testReturn } from '../src/auth/test-site';
import project from '../package.json';

// Explicit online check, never part of the offline test suite. Use only
// synthetic requests. An Origin value is just a header, never a request target.
assert.equal(testOrigin, 'https://trip-guide-test-ybx121.pages.dev');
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
      assert.deepEqual(JSON.parse(body), expected === 200 ? { ok: true } : { error: 'auth_unavailable' });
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
await probe('/v1/auth/start', 503, valid);
for (const Origin of [production, previous, 'null']) await probe('/v1/auth/start', 403, { ...valid, Origin });
await probe('/v1/auth/start', 403, { ...valid, 'X-Trip-Environment': 'production' });
await probe('/v1/auth/start', 403, {});
for (const action of ['cancel', 'finish', 'refresh', 'logout']) await probe('/v1/auth/' + action, 503, valid);
await probe('/v1/devices', 403);
await probe('/v1/devices', 503, { 'Sec-Fetch-Site': 'same-origin', 'X-Trip-Environment': 'test' }, 'GET');
await probe('/v1/devices/' + 'x'.repeat(22) + '/revoke', 503, valid);
await probe('/v1/auth/start', 405);
await probe('/v1/events', 404);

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
}
const state = 's'.repeat(43);
await callback('', 503);
await callback('state=' + state + '&code=synthetic-code', 503);
await callback('state=' + state + '&error=access_denied&error_description=synthetic-denied', 503);
await callback('state=' + state + '&code=synthetic-code&code=duplicate', 400);
console.log('登录保持关闭，来源隔离、回调清理与未开放接口检查通过。');
