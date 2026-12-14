import { describe, expect, it, vi } from 'vitest';
import { authCallbackPath, mockConfig, mockOrigin, ownerId, validateAuthConfig, type AuthConfig } from '../src/auth/config';
import { accessLifetime, completionLifetime, loginLifetime, refreshLifetime, returnPrefix, type LoginMode } from '../src/auth/protocol';
import { digest, githubProvider, random } from '../server/auth/github';
import { mockGitHub } from '../server/auth/mock';
import { authRoutes } from '../server/auth/routes';
import { createAuthService } from '../server/auth/service';

const production: AuthConfig = {
  environment: 'production', appOrigin: 'https://ybx121.github.io', appReturnUrl: 'https://ybx121.github.io/trip-guide/',
  apiOrigin: 'https://trip-guide-sync.ybx121.workers.dev', clientId: 'Ov23lifx4rjET9lYROpS', owner: ownerId,
  redirectUri: 'https://trip-guide-sync.ybx121.workers.dev' + authCallbackPath,
};
const testOrigin = 'https://trip-guide-web-test.ybx121.workers.dev';
const testConfig: AuthConfig = {
  environment: 'test', appOrigin: testOrigin, appReturnUrl: testOrigin + '/trip-guide/',
  apiOrigin: 'https://trip-guide-sync-test.ybx121.workers.dev', clientId: 'Ov23liJ8yRbTCiWHii0w', owner: ownerId,
  redirectUri: 'https://trip-guide-sync-test.ybx121.workers.dev' + authCallbackPath,
};
const installation = () => random(16);

function scenario(config = mockConfig, approvedTestOrigin?: string) {
  let time = 1_800_000_000_000;
  const now = () => time;
  const github = mockGitHub(now);
  const service = createAuthService(config, github.provider, { now, approvedTestOrigin });
  function begin(mode: LoginMode = 'redirect', install = installation()) {
    const proof = random();
    const started = service.start({ challenge: digest(proof), installation: install, label: '合成设备', mode });
    const url = new URL(started.authorizationUrl);
    return { attempt: started.attempt, installation: install, proof, url, state: url.searchParams.get('state')!,
      challenge: url.searchParams.get('code_challenge')! };
  }
  async function approve(attempt: ReturnType<typeof begin>, owner = ownerId) {
    return service.callback(attempt.state, github.grant(attempt.challenge, owner));
  }
  async function enroll(install?: string) {
    const attempt = begin('redirect', install);
    const { completion } = await approve(attempt);
    return service.finish({ ...attempt, completion: completion! });
  }
  return { github, service, begin, approve, enroll, advance: (ms: number) => { time += ms; } };
}

describe('OAuth 环境和 GitHub 适配器', () => {
  it('将 Client ID、回调、网页来源、返回页与环境绑定，测试来源缺失时停止', () => {
    expect(validateAuthConfig(production)).toEqual(production);
    expect(validateAuthConfig(testConfig, testOrigin)).toEqual(testConfig);
    for (const invalid of [
      { ...production, clientId: testConfig.clientId }, { ...production, redirectUri: testConfig.redirectUri },
      { ...production, apiOrigin: testConfig.apiOrigin }, { ...production, owner: 1 },
      { ...production, appReturnUrl: production.appReturnUrl + '?redirect=https://other.invalid' },
      { ...mockConfig, appOrigin: 'http://localhost:5174' },
    ]) expect(() => validateAuthConfig(invalid)).toThrow('环境配置不匹配');
    expect(() => validateAuthConfig(testConfig)).toThrow('环境配置不匹配');
    const untrusted = 'https://test-web.example.invalid';
    expect(() => validateAuthConfig({ ...testConfig, appOrigin: untrusted, appReturnUrl: untrusted + '/trip-guide/' },
      untrusted)).toThrow('环境配置不匹配');
    expect(() => validateAuthConfig({ ...testConfig, appOrigin: production.appOrigin, appReturnUrl: production.appReturnUrl },
      production.appOrigin)).toThrow('环境配置不匹配');
  });

  it('按 PKCE RFC 测试向量生成 S256，实际 GitHub 适配器只使用固定令牌和公开身份端点', async () => {
    expect(digest('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ token_type: 'bearer', access_token: 'synthetic-token', scope: '' }))
      .mockResolvedValueOnce(Response.json({ id: ownerId, login: 'synthetic-display-name' }));
    const adapter = githubProvider(production, 'fixture-only', { request: fetcher });
    const service = createAuthService(production, adapter);
    const start = service.start({ installation: installation(), challenge: digest(random()), label: '合成设备', mode: 'redirect' });
    const url = new URL(start.authorizationUrl);
    expect(url.origin + url.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(url.searchParams.get('client_id')).toBe(production.clientId);
    expect(url.searchParams.get('redirect_uri')).toBe(production.redirectUri);
    expect(url.searchParams.has('scope')).toBe(false);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    const returned = await service.callback(url.searchParams.get('state')!, 'code-fixture');
    expect(returned.completion).toBeDefined();
    expect(returned).not.toHaveProperty('access_token');
    const [tokenCall, userCall] = fetcher.mock.calls;
    expect(tokenCall[0]).toBe('https://github.com/login/oauth/access_token');
    const body = tokenCall[1]?.body as URLSearchParams;
    expect(body.get('redirect_uri')).toBe(production.redirectUri);
    expect(body.get('client_secret')).toBe('fixture-only');
    expect(digest(body.get('code_verifier')!)).toBe(url.searchParams.get('code_challenge'));
    expect(userCall[0]).toBe('https://api.github.com/user');
    expect(userCall[1]?.headers).toMatchObject({ Authorization: 'Bearer synthetic-token' });
    expect(fetcher.mock.calls.every(([, init]) => init?.redirect === 'error')).toBe(true);
  });

  it('拒绝空服务端凭据、错误账号响应和额外权限，停止调用身份端点', async () => {
    expect(() => githubProvider(production, '')).toThrow();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      token_type: 'bearer', access_token: 'synthetic', scope: 'repo',
    }));
    await expect(githubProvider(production, 'fixture', { request: fetcher }).identity('fixture', random())).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
    const badUser = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ token_type: 'bearer', access_token: 'synthetic', scope: '' }))
      .mockResolvedValueOnce(Response.json({ id: String(ownerId) }));
    await expect(githubProvider(production, 'fixture', { request: badUser }).identity('fixture', random())).rejects.toThrow();
  });

  it('正式、测试和模拟凭据不能交叉使用', async () => {
    const a = scenario(production), b = scenario(testConfig, testOrigin), c = scenario();
    const one = a.begin(), other = b.begin();
    expect(new URL(other.url).searchParams.get('client_id')).toBe(testConfig.clientId);
    const { completion } = await a.approve(one);
    expect(() => b.service.finish({ ...one, completion: completion! })).toThrow('invalid_completion');
    const grant = a.service.finish({ ...one, completion: completion! });
    for (const target of [b, c]) {
      expect(() => target.service.refresh(grant.refresh, grant.installation)).toThrow('session_inactive');
      expect(() => target.service.devices(grant.access)).toThrow('session_inactive');
    }
  });
});

describe('授权事务', () => {
  it('拒绝错误 state、错误 PKCE、非本人和取消，失败后可以重新开始', async () => {
    const s = scenario();
    const attempt = s.begin();
    await expect(s.service.callback(random(), 'unused')).rejects.toThrow('invalid_state');
    const wrongPkce = await s.service.callback(attempt.state, s.github.grant(digest(random()), ownerId));
    expect(wrongPkce).toMatchObject({ error: 'exchange_failed' });
    await expect(s.approve(attempt)).rejects.toThrow('invalid_state');
    expect(await s.approve(s.begin(), ownerId + 1)).toMatchObject({ error: 'wrong_account' });
    const cancelled = s.begin();
    expect(await s.service.callback(cancelled.state)).toMatchObject({ error: 'cancelled' });
    await expect(s.enroll()).resolves.toMatchObject({ owner: ownerId });
  });

  it('交换开始即认领 state，并发回调仅成功一次，交换中的事务也可以取消', async () => {
    let resolve!: (owner: number) => void;
    const identity = vi.fn(() => new Promise<number>(done => { resolve = done; }));
    const service = createAuthService(mockConfig, { identity });
    const install = installation(), proof = random();
    const start = service.start({ installation: install, challenge: digest(proof), label: '合成设备', mode: 'redirect' });
    const state = new URL(start.authorizationUrl).searchParams.get('state')!;
    const exchange = service.callback(state, 'first');
    await expect(service.callback(state, 'second')).rejects.toThrow('invalid_state');
    service.cancel(start.attempt, { installation: install, proof });
    resolve(ownerId);
    expect(await exchange).toMatchObject({ error: 'attempt_expired' });
    expect(identity).toHaveBeenCalledTimes(1);
  });

  it('拒绝过期事务和完成凭据，未过期的完成凭据只能由发起安装实例使用一次', async () => {
    const s = scenario();
    const early = s.begin();
    s.advance(loginLifetime);
    await expect(s.approve(early)).rejects.toThrow('invalid_state');
    const late = s.begin();
    const approved = await s.approve(late);
    s.advance(completionLifetime);
    expect(() => s.service.finish({ ...late, completion: approved.completion! })).toThrow('invalid_completion');
    const correct = s.begin();
    const { completion } = await s.approve(correct);
    for (const invalid of [{ ...correct, installation: installation() }, { ...correct, proof: random() }]) {
      expect(() => s.service.finish({ ...invalid, completion: completion! })).toThrow('invalid_completion');
    }
    const data = { ...correct, completion: completion! };
    expect(s.service.finish(data)).toMatchObject({ installation: correct.installation, owner: ownerId });
    expect(() => s.service.finish(data)).toThrow('invalid_completion');
  });

  it('限制配对码尝试次数，单独持有码或另一安装实例无法使用', async () => {
    const s = scenario(), attempt = s.begin('pair');
    const { completion } = await s.approve(attempt);
    expect(completion).toMatch(/^\d{8}$/);
    expect(() => s.service.finish({ ...attempt, completion: completion!, proof: random() })).toThrow('invalid_completion');
    const miss = completion === '00000000' ? '00000001' : '00000000';
    for (let i = 0; i < 5; i++) expect(() => s.service.finish({ ...attempt, completion: miss })).toThrow('invalid_completion');
    expect(() => s.service.finish({ ...attempt, completion: completion! })).toThrow('invalid_completion');
    const next = s.begin('pair');
    expect(s.service.finish({ ...next, completion: (await s.approve(next)).completion! })).toMatchObject({ owner: ownerId });
  });
});

describe('会话和设备', () => {
  it('续期只能由原安装实例轮换，旧续期凭据被重复使用时撤销同代会话', async () => {
    const s = scenario();
    const current = await s.enroll();
    expect(() => s.service.refresh(current.refresh, installation())).toThrow('session_inactive');
    s.advance(accessLifetime);
    expect(() => s.service.devices(current.access)).toThrow('session_inactive');
    const renewed = s.service.refresh(current.refresh, current.installation);
    expect(renewed.refresh).not.toBe(current.refresh);
    expect(s.service.devices(renewed.access)).toMatchObject([{ status: 'active', current: true }]);
    expect(() => s.service.refresh(current.refresh, current.installation)).toThrow('session_inactive');
    expect(() => s.service.devices(renewed.access)).toThrow('session_inactive');
    expect(() => s.service.refresh(renewed.refresh, renewed.installation)).toThrow('session_inactive');
  });

  it('撤销与退出立即失效，重新授权同一设备不会被旧代次影响', async () => {
    const s = scenario(), a = await s.enroll(), b = await s.enroll();
    expect(s.service.devices(a.access)).toHaveLength(2);
    s.service.revoke(a.access, b.deviceId);
    expect(s.service.devices(a.access)).toMatchObject([{ status: 'active' }, { status: 'revoked' }]);
    expect(() => s.service.devices(b.access)).toThrow('session_inactive');
    expect(() => s.service.refresh(b.refresh, b.installation)).toThrow('session_inactive');
    const enrolledAgain = await s.enroll(b.installation);
    expect(enrolledAgain.deviceId).toBe(b.deviceId);
    expect(() => s.service.logout(b.refresh, b.installation)).toThrow('session_inactive');
    expect(s.service.devices(enrolledAgain.access)).toHaveLength(2);
    s.service.logout(enrolledAgain.refresh, enrolledAgain.installation);
    expect(() => s.service.devices(enrolledAgain.access)).toThrow('session_inactive');
    expect(s.service.devices(a.access)).toHaveLength(2);
    s.advance(refreshLifetime);
    expect(() => s.service.refresh(a.refresh, a.installation)).toThrow('session_inactive');
  });
});

describe('HTTP 接口', () => {
  it('拒绝假来源、缺少环境、任意返回地址和未授权设备读取', async () => {
    const s = scenario(), route = authRoutes(mockConfig, s.service);
    const payload = { installation: installation(), challenge: digest(random()), label: '设备', mode: 'redirect' };
    const call = (body: object, origin: string, env: string) => route(new Request(mockOrigin + '/v1/auth/start', {
      method: 'POST', body: JSON.stringify(body), headers: { Origin: origin, 'X-Trip-Environment': env, 'Content-Type': 'application/json' },
    }));
    const wrong = await call(payload, 'http://localhost:5174', 'mock');
    expect(wrong.status).toBe(403);
    expect(wrong.headers.has('Access-Control-Allow-Origin')).toBe(false);
    expect((await call(payload, mockOrigin, 'test')).status).toBe(403);
    expect((await call({ ...payload, returnUrl: 'https://example.invalid' }, mockOrigin, 'mock')).status).toBe(400);
    const unauthorized = await route(new Request(mockOrigin + '/v1/devices', {
      headers: { Origin: mockOrigin, 'X-Trip-Environment': 'mock' },
    }));
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get('Cache-Control')).toBe('no-store');
    expect((await call(payload, mockOrigin, 'mock')).status).toBe(200);
  });

  it('回调只接受精确主机，固定片段返回且不暴露授权码、state 或校验值', async () => {
    const s = scenario(), route = authRoutes(mockConfig, s.service);
    const attempt = s.begin();
    const code = s.github.grant(attempt.challenge, ownerId);
    const query = '?' + new URLSearchParams({ state: attempt.state, code });
    expect((await route(new Request('http://localhost:5174' + authCallbackPath + query))).status).toBe(403);
    expect((await route(new Request(mockOrigin + authCallbackPath + query + '&state=x'))).status).toBe(400);
    const response = await route(new Request(mockOrigin + authCallbackPath + query));
    expect(response.status).toBe(303);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
    const location = response.headers.get('Location')!;
    expect(location.startsWith(mockConfig.appReturnUrl + returnPrefix)).toBe(true);
    expect(new URL(location).search).toBe('');
    for (const value of [attempt.state, code, attempt.proof]) expect(location).not.toContain(value);
    expect((await route(new Request(mockOrigin + authCallbackPath + query))).status).toBe(400);
  });
});
