import { describe, expect, it } from 'vitest';
import { onRequest } from '../server/pages-test';
import { authRedirect, callbackPage, privateHeaders } from '../server/auth/routes';
import worker from '../server/worker';
import api from '../cloudflare/auth-test.json';
import { testConfig, testOrigin, testReturn } from '../src/auth/test-site';
import { authCallbackPath } from '../src/auth/config';
import { random } from '../server/auth/github';

const headers = { Origin: testOrigin, 'X-Trip-Environment': 'test', 'Content-Type': 'application/json' };
const state = random(), id = random(16), bearer = 'Bearer ' + random();
const accepted = authCallbackPath + '?code=synthetic-code&state=' + state;
const denied = authCallbackPath + '?state=' + state + '&error=access_denied';
const issuer = 'iss=https%3A%2F%2Fgithub.com%2Flogin%2Foauth';
const target = testReturn + '#auth-return?environment=test&attempt=' + id;
const json = (data: unknown) => Response.json(data, { headers: privateHeaders });

function proxy(enabled?: string, fetch = (req: Request) => worker.fetch(req, api.vars)) {
  const seen: Request[] = [];
  const send = (path: string, init?: RequestInit) => onRequest({
    request: new Request(testOrigin + path, init),
    env: { AUTH_PROXY_ENABLED: enabled, AUTH_TEST: { fetch(req) { seen.push(req); return fetch(req); } } },
  });
  return { seen, send };
}

async function cleanPage(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.has('location')).toBe(false);
  expect(response.headers.has('set-cookie')).toBe(false);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('referrer-policy')).toBe('no-referrer');
  const html = await response.text();
  const nonce = html.match(/<script nonce="([\w-]+)">history\.replaceState/)?.[1];
  expect(nonce).toBeTruthy();
  expect(response.headers.get('content-security-policy')).toContain("script-src 'nonce-" + nonce + "'");
  expect(html).not.toContain(state);
  expect(html).not.toContain('synthetic-');
  if (status !== 200) expect(html).toContain('<a href="' + testReturn + '" rel="noreferrer">');
}

describe('Pages 认证请求与回调', () => {
  it('关闭或开关缺失时仅检查上游拒绝状态，不传出正文、凭据和临时查询参数', async () => {
    for (const flag of [undefined, 'false', 'TRUE']) {
      const { send, seen } = proxy(flag);
      const privateInput = { ...headers, Cookie: 'x=1', Authorization: bearer, Referer: 'https://example.invalid' };
      for (const action of ['start', 'finish', 'cancel', 'refresh', 'logout']) {
        expect((await send('/v1/auth/' + action, { method: 'POST', headers: privateInput, body: '{}' })).status).toBe(503);
      }
      expect((await send('/v1/devices', { headers: privateInput })).status).toBe(503);
      expect((await send('/v1/devices/' + id + '/revoke', { headers: privateInput, method: 'POST', body: '{}' })).status).toBe(503);
      await cleanPage(await send(accepted, { headers: privateInput }), 503);
      await cleanPage(await send(denied), 503);
      expect(seen).toHaveLength(9);
      for (const req of seen) {
        expect(req.body).toBeNull();
        expect(new URL(req.url).search).toBe('');
        expect(req.redirect).toBe('manual');
        expect([...req.headers.keys()].every(k => k === 'origin' || k === 'x-trip-environment')).toBe(true);
      }
    }
  });

  it('拒绝回调重参、附加目标、错误来源和方法，错误页也清除查询串', async () => {
    const { send, seen } = proxy('true');
    for (const path of [authCallbackPath, accepted + '&code=x', accepted + '&error=x', denied + '&state=' + state,
      accepted + '&redirect_uri=https://example.invalid', accepted.replace(state, 'bad'), denied + '&error=failed',
      accepted + '&state=' + state, denied + '&error_description=' + 'x'.repeat(4100)]) {
      await cleanPage(await send(path), 400);
    }
    await cleanPage(await send(accepted, { headers: { Origin: 'https://ybx121.github.io' } }), 403);
    await cleanPage(await send(accepted, { headers: { 'X-Trip-Environment': 'production' } }), 403);
    await cleanPage(await send(accepted, { headers: { 'Sec-Fetch-Mode': 'cors' } }), 403);
    await cleanPage(await send(accepted, { method: 'POST' }), 405);
    expect(seen).toHaveLength(0);
  });

  it('只保留授权结果与状态，验证完成地址，允许拒绝和配对页', async () => {
    const { send, seen } = proxy('true', async () => authRedirect(target + '&error=cancelled'));
    const response = await send(denied + '&error_description=synthetic-text&error_uri=https://example.invalid', {
      headers: { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', Cookie: 'x=y', Authorization: bearer },
    });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(target + '&error=cancelled');
    expect(seen[0].url).toBe(testOrigin + denied);
    expect([...seen[0].headers.keys()]).toEqual([]);
    const pair = proxy('true', async () => callbackPage('回到设备', '<strong>12345678</strong>'));
    await cleanPage(await pair.send(accepted), 200);
  });

  it('识别 GitHub 成功和拒绝回调的签发方，只将必要字段交给测试 Worker', async () => {
    const completion = random();
    const { send, seen } = proxy('true', async req => authRedirect(target +
      (new URL(req.url).searchParams.has('code') ? '&completion=' + completion : '&error=cancelled')));
    const navigate = { headers: { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'cross-site' } };
    const success = await send(authCallbackPath + '?code=synthetic-code&' + issuer + '&state=' + state, navigate);
    expect(success.status).toBe(303);
    expect(success.headers.get('location')).toBe(target + '&completion=' + completion);
    const refusal = await send(denied + '&' + issuer + '&error_description=synthetic-text', navigate);
    expect(refusal.status).toBe(303);
    expect(refusal.headers.get('location')).toBe(target + '&error=cancelled');
    expect(seen.map(req => req.url)).toEqual([
      testConfig.redirectUri + '?state=' + state + '&code=synthetic-code', testOrigin + denied,
    ]);
    const closed = proxy('false');
    await cleanPage(await closed.send(accepted + '&' + issuer), 503);
    expect(closed.seen[0].url).toBe(testConfig.redirectUri);
  });

  it('阻止错误、重复、二次编码的签发方及夹带额外参数的回调', async () => {
    const { send, seen } = proxy('true');
    for (const path of [accepted, denied]) {
      for (const suffix of ['iss=', 'iss=https://github.com', 'iss=https://github.com.example.invalid/login/oauth',
        issuer + '%2F', issuer.replaceAll('%', '%25'), issuer + '&iss=bad', issuer + '&' + issuer,
        issuer + '&redirect_uri=https://example.invalid', issuer + '&state=' + state, issuer + '&code=x']) {
        await cleanPage(await send(path + '&' + suffix), 400);
      }
    }
    expect(seen).toHaveLength(0);
  });

  it('阻止跨站、跨环境、附加参数、Cookie 和意外开启的回调', async () => {
    for (const location of ['https://example.invalid/', target.replace('=test', '=production') + '&completion=' + random(),
      target + '&error=cancelled&code=synthetic-code', target + '&error=unknown', target + '&completion=short']) {
      await cleanPage(await proxy('true', async () => authRedirect(location)).send(accepted), 502);
    }
    await cleanPage(await proxy('false', async () => authRedirect(target + '&completion=' + random())).send(accepted), 502);
    await cleanPage(await proxy('true', async () => { throw Error('synthetic-error'); }).send(accepted), 502);
    const bad = callbackPage('synthetic-error', '');
    bad.headers.set('Set-Cookie', 'ignored=1');
    await cleanPage(await proxy('true', async () => bad).send(accepted), 502);
  });

  it('设备访问需同源和测试环境，仅在设备接口传送 Bearer，拒绝多余路径和请求', async () => {
    const { send, seen } = proxy('true', async () => json({ ok: true }));
    const get = { 'Sec-Fetch-Site': 'same-origin', 'X-Trip-Environment': 'test', Authorization: bearer };
    expect((await send('/v1/devices', { headers: { ...get, 'Sec-Fetch-Site': 'same-site' } })).status).toBe(403);
    expect((await send('/v1/devices', { headers })).status).toBe(401);
    const post = { method: 'POST', headers: { ...headers, Authorization: bearer, Cookie: 'x=y' }, body: '{}' };
    expect((await send('/v1/devices/bad/revoke', post)).status).toBe(404);
    expect((await send('/v1/auth/refresh?x=1', post)).status).toBe(400);
    expect((await send('/v1/auth/logout', { ...post, headers: { ...headers, 'Content-Type': 'text/plain' } })).status).toBe(415);
    expect((await send('/v1/auth/logout', { ...post, headers: { ...headers, 'Content-Length': '4097' } })).status).toBe(413);
    expect(seen).toHaveLength(0);
    expect((await send('/v1/devices', { headers: get })).status).toBe(200);
    expect((await send('/v1/devices/' + id + '/revoke', post)).status).toBe(200);
    expect((await send('/v1/auth/cancel', post)).status).toBe(200);
    expect(seen.map(req => req.headers.get('Authorization'))).toEqual([bearer, bearer, null]);
    expect(seen.every(req => !req.headers.has('Cookie'))).toBe(true);
    expect(await seen[2].text()).toBe('{}');
    const mismatch = proxy('true', async () => json({ environment: 'production', owner: testConfig.owner }));
    expect((await mismatch.send('/v1/auth/finish', post)).status).toBe(502);
  });
});
