import { z } from 'zod';
import { returnPrefix, idPattern, pairPattern, secretPattern } from '../../src/auth/protocol';
import { type AuthConfig } from '../../src/auth/config';
import { AuthError, type createAuthService } from './service';

const reason = (error: unknown) => error instanceof AuthError ? error : new AuthError('auth_unavailable', 503);
const id = z.string().regex(idPattern);
const secret = z.string().regex(secretPattern);
const installation = { installation: id };
const renewal = z.strictObject({ ...installation, refresh: secret });
const proof = { ...installation, proof: secret, attempt: id };
const cancel = z.strictObject(proof);
const complete = z.strictObject({ ...proof, completion: z.string().regex(/^(?:[A-Za-z0-9_-]{43}|\d{8})$/) });
const start = z.strictObject({
  ...installation, challenge: secret,
  label: z.string().trim().min(1).max(60).regex(/^[^\p{Cc}\p{Cf}]+$/u),
  mode: z.enum(['redirect', 'pair']),
});

export const privateHeaders = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};

export function authPage(title: string, body: string, status = 200) {
  return new Response(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><main><h1>${title}</h1>${body}</main></html>`, {
    status, headers: { ...privateHeaders, 'Content-Type': 'text/html; charset=utf-8' },
  });
}

export function authRedirect(location: string) {
  return new Response(null, { status: 303, headers: { ...privateHeaders, Location: location } });
}

function single(url: URL, name: string) {
  const values = url.searchParams.getAll(name);
  if (values.length > 1) throw new AuthError('invalid_callback');
  return values[0];
}

async function parse<T>(request: Request, schema: z.ZodType<T>) {
  if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') throw new AuthError('invalid_request', 415);
  const raw = await request.text();
  if (raw.length > 4096) throw new AuthError('invalid_request', 413);
  let input: unknown;
  try { input = JSON.parse(raw); } catch { throw new AuthError('invalid_request'); }
  const result = schema.safeParse(input);
  if (!result.success) throw new AuthError('invalid_request');
  return result.data;
}

function bearer(request: Request) {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get('Authorization') ?? '')?.[1];
  if (!token) throw new AuthError('session_inactive', 401);
  return token;
}

const loginErrors: Record<string, string> = {
  cancelled: '授权已取消。', wrong_account: '当前 GitHub 账号没有授权。', attempt_expired: '登录事务已过期。',
  exchange_failed: '授权验证中断。',
};

export function authRoutes(config: AuthConfig, service: ReturnType<typeof createAuthService>) {
  const callbackUrl = new URL(config.redirectUri);
  return async (request: Request) => {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    const headers = new Headers({ ...privateHeaders, 'Content-Type': 'application/json', Vary: 'Origin' });
    if (origin === config.appOrigin) {
      headers.set('Access-Control-Allow-Origin', config.appOrigin);
      headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Trip-Environment');
      headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    }
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers });
    const callback = url.pathname === callbackUrl.pathname;
    try {
      if (url.origin !== config.apiOrigin) throw new AuthError('wrong_environment', 403);
      if (callback) {
        if (request.method !== 'GET') throw new AuthError('invalid_callback', 405);
        const state = single(url, 'state'), code = single(url, 'code'), error = single(url, 'error');
        if (!state || !secretPattern.test(state) || !!code === !!error || (code && !/^[\w.-]{1,512}$/.test(code))) {
          throw new AuthError('invalid_callback');
        }
        const result = await service.callback(state, code);
        if (result.mode === 'pair') {
          if (result.error) return authPage('授权未完成', '<p>' + loginErrors[result.error] + '请回原应用取消后重试。</p>');
          if (!pairPattern.test(result.completion!)) throw new AuthError('invalid_callback');
          return authPage('回原应用完成授权', `<p>一次性配对码 <strong>${result.completion}</strong></p><p>请在 60 秒内回到发起登录的旅行指南输入配对码。</p>`);
        }
        const params = new URLSearchParams({ environment: config.environment, attempt: result.attempt });
        if (result.error) params.set('error', result.error);
        else params.set('completion', result.completion!);
        return authRedirect(config.appReturnUrl + returnPrefix + params);
      }

      const localGet = request.method === 'GET' && !origin && config.apiOrigin === config.appOrigin &&
        request.headers.get('Sec-Fetch-Site') === 'same-origin';
      if (origin !== config.appOrigin && !localGet) throw new AuthError('wrong_origin', 403);
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      if (request.headers.get('X-Trip-Environment') !== config.environment) throw new AuthError('wrong_environment', 403);
      if (url.search) throw new AuthError('invalid_request');

      if (url.pathname === '/v1/devices' && request.method === 'GET') return json({ devices: service.devices(bearer(request)) });
      if (request.method !== 'POST') throw new AuthError('invalid_method', 405);
      switch (url.pathname) {
        case '/v1/auth/start':
          return json(service.start(await parse(request, start)));
        case '/v1/auth/cancel': {
          const data = await parse(request, cancel);
          service.cancel(data.attempt, data);
          break;
        }
        case '/v1/auth/finish':
          return json(service.finish(await parse(request, complete)));
        case '/v1/auth/refresh': {
          const { refresh, installation } = await parse(request, renewal);
          return json(service.refresh(refresh, installation));
        }
        case '/v1/auth/logout': {
          const { refresh, installation } = await parse(request, renewal);
          try { service.logout(refresh, installation); }
          catch (error) { if (!(error instanceof AuthError) || error.code !== 'session_inactive') throw error; }
          break;
        }
        default: {
          const target = /^\/v1\/devices\/([A-Za-z0-9_-]{22})\/revoke$/.exec(url.pathname);
          if (!target) throw new AuthError('not_found', 404);
          await parse(request, z.strictObject({}));
          service.revoke(bearer(request), target[1]);
        }
      }
      return json({ ok: true });
    } catch (error) {
      const { code, status } = reason(error);
      return callback ? authPage('授权未完成', '<p>请返回旅行指南并重新开始授权。</p>', status) : json({ error: code }, status);
    }
  };
}
