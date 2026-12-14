import { describe, expect, it } from 'vitest';
import { checkedAuthorizationUrl } from '../src/auth/authorization';
import { githubAuthorizeUrl, validateAuthConfig } from '../src/auth/config';
import { testConfig, testOrigin } from '../src/auth/test-site';
import { authorizationUrl, random } from '../server/auth/github';
import worker from '../server/worker';
import api from '../cloudflare/auth-test.json';
import site from '../cloudflare/web-test.json';

describe('独立测试站的构建与身份边界', () => {
  it('固定静态站、后端和回调，测试站无服务端绑定，两种服务均无预览入口', () => {
    expect(validateAuthConfig(testConfig, testOrigin)).toEqual(testConfig);
    expect(testConfig.appOrigin).toBe('https://' + site.name + '.ybx121.workers.dev');
    expect(testConfig.apiOrigin).toBe('https://' + api.name + '.ybx121.workers.dev');
    expect(site).not.toHaveProperty('main');
    expect(site).not.toHaveProperty('vars');
    expect(site).not.toHaveProperty('d1_databases');
    expect(site.assets.directory).toBe('../.local-build/web-test');
    expect(site.preview_urls || api.preview_urls).toBe(false);
    expect(api.vars).toEqual({
      APP_ENV: 'test', APP_ORIGIN: testOrigin, APP_RETURN_URL: testConfig.appReturnUrl,
      GITHUB_CLIENT_ID: testConfig.clientId, GITHUB_REDIRECT_URI: testConfig.redirectUri,
      GITHUB_ALLOWED_USER_ID: String(testConfig.owner), AUTH_ENABLED: 'false',
    });
  });

  it('未启用时只提供健康检查。不会开放认证、同步或在响应中回传临时参数', async () => {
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
