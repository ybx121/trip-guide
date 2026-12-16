import { testOrigin } from '../src/auth/test-site';

type ProbeContext = {
  request: Request;
  env: { AUTH_TEST?: { fetch(request: Request): Promise<Response> } };
};

const reject = (status: number) => new Response(null, {
  status, headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
});

// Connectivity only. Never send browser credentials, payloads or query strings
// across the binding. The health response must come from the independent Worker.
export async function onRequest({ request, env }: ProbeContext): Promise<Response> {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin');
  const environment = request.headers.get('X-Trip-Environment');
  if (url.origin !== testOrigin || (origin !== null && origin !== testOrigin) ||
      (environment !== null && environment !== 'test')) return reject(403);

  const health = url.pathname === '/health';
  if (!health && url.pathname !== '/v1/auth/start') return reject(404);
  if (url.search) return reject(400);
  if (request.method !== (health ? 'GET' : 'POST')) return reject(405);
  if (!health && (!origin || !environment)) return reject(403);
  if (!env.AUTH_TEST) return reject(502);

  try {
    const probe = new Request(testOrigin + url.pathname, {
      method: request.method, redirect: 'manual',
      headers: health ? {} : { Origin: testOrigin, 'X-Trip-Environment': 'test' },
    });
    const response = await env.AUTH_TEST.fetch(probe);
    if (response.status !== (health ? 200 : 503) ||
        !response.headers.get('content-type')?.startsWith('application/json') ||
        response.headers.get('cache-control') !== 'no-store') return reject(502);
    return response;
  } catch {
    return reject(502);
  }
}
