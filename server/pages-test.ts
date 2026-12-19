import { historyPath, historyResponse } from '../src/sync/ledger/history-protocol';
import { ledgerScope, ledgerWatchPath, ledgerResponse } from '../src/sync/ledger/protocol';
import { scopeFor, protocols, notificationsPath, operationsPath } from '../src/sync/demo';
import { checkedAuthorizationUrl } from '../src/auth/authorization';
import { authCallbackPath, githubAuthorizeUrl } from '../src/auth/config';
import { idPattern } from '../src/auth/protocol';
import { testConfig, testOrigin } from '../src/auth/test-site';
import { callbackError, callbackQuery, callbackResponse, privateHeaders } from './pages-callback';

type PagesContext = {
  request: Request;
  env: { AUTH_TEST?: { fetch(request: Request): Promise<Response> }; AUTH_PROXY_ENABLED?: string; DEMO_CHECKLIST_ENABLED?: string; TRIP_CHECKLIST_ENABLED?: string; TEST_LEDGER_ENABLED?: string; TEST_HISTORY_ENABLED?: string };
};

const reject = (status: number) => new Response(null, { status, headers: privateHeaders });
const posts = new Set(['/v1/auth/start', '/v1/auth/cancel', '/v1/auth/finish', '/v1/auth/refresh', '/v1/auth/logout']);

export async function onRequest({ request, env }: PagesContext) {
  const url = new URL(request.url);
  const path = url.pathname;
  const health = path === '/health', callback = path === authCallbackPath;
  const devices = path === '/v1/devices', revoke = /^\/v1\/devices\/[\w-]{22}\/revoke$/.test(path);
  const scope = scopeFor(path);
  const history = path === historyPath;
  const ledger = ledgerScope(path);
  const watch = (ledger && path === ledgerWatchPath(ledger)) || (scope && path === notificationsPath(scope));
  const feature = scope === 'demo-island' ? env.DEMO_CHECKLIST_ENABLED : env.TRIP_CHECKLIST_ENABLED;
  const fail = callback ? callbackError : reject;
  const origin = request.headers.get('Origin');
  const environment = request.headers.get('X-Trip-Environment');
  const site = request.headers.get('Sec-Fetch-Site');
  const enabled = env.AUTH_PROXY_ENABLED === 'true';
  if (url.origin !== testOrigin || (environment !== null && environment !== 'test') ||
      (origin !== null && origin !== testOrigin && !(callback && origin === 'https://github.com'))) return fail(403);
  if (scope && (!enabled || feature !== 'true')) return reject(404);
  if (ledger && (!enabled || env.TEST_LEDGER_ENABLED !== 'true')) return reject(404);
  if (history && (!enabled || env.TEST_HISTORY_ENABLED !== 'true')) return reject(404);
  if (!history && !ledger && !scope && !health && !callback && !devices && !revoke && !posts.has(path)) return reject(404);
  if (request.method !== (health || callback || devices ? 'GET' : 'POST')) return fail(405);
  if (!callback && url.search) return reject(400);

  // Build a fresh request to the private service. In closed mode
  // omit the payload, credentials, callback query and all browser metadata.
  const upstream = new URL(path, testOrigin);
  const init: RequestInit & { duplex?: 'half' } = { method: request.method, redirect: 'manual' };
  if (callback) {
    const mode = request.headers.get('Sec-Fetch-Mode');
    if (mode && mode !== 'navigate') return fail(403);
    const query = callbackQuery(url);
    if (!query && (url.search || enabled)) return fail(400);
    if (enabled && query) upstream.search = query.toString();
  } else if (!health) {
    const sameOriginGet = devices && origin === null && site === 'same-origin';
    if (environment !== 'test' || (!origin && !sameOriginGet) || (site && site !== 'same-origin')) return reject(403);
    const headers = new Headers({ Origin: testOrigin, 'X-Trip-Environment': 'test' });
    init.headers = headers;
    if (enabled && (devices || revoke || scope || ledger || history)) {
      const bearer = request.headers.get('Authorization') ?? '';
      if (!/^Bearer [\w-]{43}$/.test(bearer)) return reject(401);
      headers.set('Authorization', bearer);
    }
    if (enabled && !devices) {
      if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json' ||
          request.headers.has('Content-Encoding')) return reject(415);
      if (Number(request.headers.get('Content-Length')) > 4096) return reject(413);
      headers.set('Content-Type', 'application/json');
      init.body = request.body; // Worker enforces 4096 bytes also for chunked bodies.
      init.duplex = 'half';
    }
  }
  if (!env.AUTH_TEST) return fail(502);
  try {
    const response = await env.AUTH_TEST.fetch(new Request(upstream, init));
    const { headers, status } = response;
    if (response.redirected || headers.get('cache-control') !== 'no-store' || headers.has('set-cookie')) return fail(502);
    if (callback) return callbackResponse(response, enabled);
    if (watch && status === 200 && !headers.has('location') &&
        headers.get('content-type') === 'text/event-stream') {
      return new Response(response.body, { headers: { ...privateHeaders, 'Content-Type': 'text/event-stream' } });
    }
    if (headers.has('location') || headers.get('content-type')?.split(';')[0] !== 'application/json') return reject(502);
    const data = await response.json() as Record<string, unknown>;
    if (health) {
      if (status !== 200 || data.ok !== true) return reject(502);
      return Response.json({ ok: true }, { headers: privateHeaders });
    }
    if (!enabled) {
      if (status !== 503 || data.error !== 'auth_unavailable') return reject(502);
      return Response.json({ error: 'auth_unavailable' }, { status, headers: privateHeaders });
    }
    if (status !== 200) {
      if (status < 400 || status >= 600 || typeof data.error !== 'string' || !/^[a-z_]{1,64}$/.test(data.error)) return reject(502);
      return Response.json({ error: data.error }, { status, headers: privateHeaders });
    }
    if (history) {
      const parsed = historyResponse.safeParse(data);
      if (!parsed.success) return reject(502);
      return Response.json(parsed.data, { headers: privateHeaders });
    }
    if (ledger) {
      const parsed = ledgerResponse(ledger).safeParse(data);
      if (watch || !parsed.success) return reject(502);
      return Response.json(parsed.data, { headers: privateHeaders });
    }
    if (scope) {
      const parsed = protocols[scope].response.safeParse(data);
      if (path !== operationsPath(scope) || !parsed.success) return reject(502);
      return Response.json(parsed.data, { headers: privateHeaders });
    }
    if (path === '/v1/auth/start') {
      if (typeof data.attempt !== 'string' || !idPattern.test(data.attempt) || typeof data.authorizationUrl !== 'string') return reject(502);
      const authorizationUrl = checkedAuthorizationUrl(data.authorizationUrl, githubAuthorizeUrl, testConfig);
      return Response.json({ attempt: data.attempt, authorizationUrl }, { headers: privateHeaders });
    }
    if ((path === '/v1/auth/finish' || path === '/v1/auth/refresh') &&
        (data.environment !== 'test' || data.owner !== testConfig.owner)) return reject(502);
    return Response.json(data, { headers: privateHeaders });
  } catch {
    return fail(502);
  }
}
