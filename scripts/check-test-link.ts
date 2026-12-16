import assert from 'node:assert/strict';
import { testOrigin, testReturn } from '../src/auth/test-site';
import project from '../package.json';

// Explicit online check, never part of the offline test suite. Use only empty
// synthetic requests. An Origin value is just a header, never a request target.
assert.equal(testOrigin, 'https://trip-guide-test-ybx121.pages.dev');
const valid = { Origin: testOrigin, 'X-Trip-Environment': 'test', 'Content-Type': 'application/json' };
const production = 'https://ybx121.github.io';
const previous = 'https://trip-guide-web-test.ybx121.workers.dev';

async function probe(path: string, expected: number, headers?: Record<string, string>) {
  const url = new URL(path, testOrigin);
  assert.equal(url.origin, testOrigin);
  const method = headers ? 'POST' : 'GET';
  const start = performance.now();
  const response = await fetch(url, {
    method, headers, body: headers ? '{}' : undefined, credentials: 'omit',
    redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(10_000),
  });
  const body = await response.text();
  const ms = Math.round(performance.now() - start);
  console.log(method, path, headers?.Origin ?? '', headers?.['X-Trip-Environment'] ?? '',
    response.status, ms + ' ms', response.headers.get('cf-ray')?.split('-').at(-1) ?? '');
  assert.equal(response.status, expected, path);
  assert(!response.headers.has('location') && !response.headers.has('set-cookie'));
  if (path === '/health' || path === '/v1/auth/start') {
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
for (const path of ['/v1/auth/github/callback', '/v1/devices', '/v1/events']) await probe(path, 404);
console.log('当前网络可达，登录保持关闭，其他来源和未开放接口均被拒绝。');
