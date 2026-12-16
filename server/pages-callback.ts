import { idPattern, returnPrefix, secretPattern } from '../src/auth/protocol';
import { testReturn } from '../src/auth/test-site';

export const privateHeaders = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};

// Malformed callbacks and binding failures never reach the Worker's own cleanup page.
export function callbackError(status: number) {
  const nonce = crypto.randomUUID().replaceAll('-', '');
  const message = status === 503 ? '测试版登录暂不可用。' : '请回到测试站，从「设置 → 个人同步」重新登录。';
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
    <script nonce="${nonce}">history.replaceState(null,"",location.pathname)</script>
    <title>授权未完成</title><main><h1>授权未完成</h1><p>${message}</p>
    <a href="${testReturn}" rel="noreferrer">返回旅行指南测试站</a></main></html>`;
  return new Response(html, { status, headers: {
    ...privateHeaders, 'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': privateHeaders['Content-Security-Policy'] + `; script-src 'nonce-${nonce}'`,
  } });
}

// Pin GitHub's RFC 9207 issuer. Never use it as a request or redirect target.
const githubIssuer = 'https://github.com/login/oauth';

export function callbackQuery(url: URL) {
  if (url.search.length > 4096) return null;
  const query = url.searchParams;
  const state = query.get('state'), code = query.get('code'), error = query.get('error');
  if (!state || !secretPattern.test(state) || (code === null) === (error === null)) return null;
  // Also accept the original single-provider callback without an issuer.
  const issuers = query.getAll('iss');
  if (issuers.length > 1 || (issuers.length === 1 && issuers[0] !== githubIssuer)) return null;
  if (code !== null && /^[\w.-]{1,512}$/.test(code) && query.size === 2 + issuers.length) {
    return new URLSearchParams({ state, code });
  }
  if (!error || !/^[a-z_]{1,64}$/.test(error)) return null;
  for (const key of query.keys()) {
    if (!['state', 'error', 'iss', 'error_uri', 'error_description'].includes(key) || query.getAll(key).length !== 1) return null;
  }
  return new URLSearchParams({ state, error });
}

export function callbackResponse(response: Response, enabled: boolean) {
  const { status, headers } = response;
  const target = headers.get('location');
  if (enabled && status === 303 && target?.startsWith(testReturn + returnPrefix)) {
    const params = new URLSearchParams(target.slice((testReturn + returnPrefix).length));
    const completion = params.get('completion'), error = params.get('error');
    if (params.size === 3 && params.get('environment') === 'test' && idPattern.test(params.get('attempt') ?? '') &&
        (secretPattern.test(completion ?? '') || ['cancelled', 'wrong_account', 'attempt_expired', 'exchange_failed'].includes(error ?? ''))) {
      return new Response(null, { status, headers: { ...privateHeaders, Location: testReturn + returnPrefix + params } });
    }
  }
  if (target !== null || !headers.get('content-type')?.startsWith('text/html;') ||
      headers.get('referrer-policy') !== 'no-referrer') return callbackError(502);
  if (status === 503) return callbackError(status);
  if (!enabled) return callbackError(502);
  if (status !== 200) return callbackError([400, 401, 403, 405, 429].includes(status) ? status : 502);
  // The trusted binding can serve an inline, nonce-protected pairing page.
  const csp = headers.get('content-security-policy') ?? '';
  if (!csp.startsWith(privateHeaders['Content-Security-Policy']) ||
      !/^; script-src 'nonce-[\w-]{22}'$/.test(csp.slice(privateHeaders['Content-Security-Policy'].length))) return callbackError(502);
  return new Response(response.body, { headers: {
    ...privateHeaders, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp,
  } });
}
