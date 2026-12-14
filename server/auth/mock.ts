import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { authCallbackPath, mockAuthorizePath, mockConfig, mockOrigin, ownerId } from '../../src/auth/config';
import { secretPattern } from '../../src/auth/protocol';
import { authorizationUrl, digest, random, type GitHubProvider } from './github';
import { authPage, authRedirect, authRoutes, privateHeaders } from './routes';
import { createAuthService } from './service';

export function mockGitHub(now = Date.now) {
  const codes = new Map<string, { challenge: string; owner: number; expiresAt: number }>();
  const provider: GitHubProvider = {
    async identity(code, verifier) {
      const key = digest(code), entry = codes.get(key);
      codes.delete(key);
      if (!entry || entry.expiresAt <= now() || entry.challenge !== digest(verifier)) throw new Error('invalid_code');
      return entry.owner;
    },
  };
  function grant(challenge: string, owner: number) {
    for (const [key, entry] of codes) if (entry.expiresAt <= now()) codes.delete(key);
    const code = random();
    codes.set(digest(code), { owner, challenge, expiresAt: now() + 60_000 });
    return code;
  }
  return { provider, grant };
}

async function nodeBody(request: IncomingMessage) {
  const body: Buffer[] = [];
  let length = 0;
  for await (const input of request.iterator({ destroyOnReturn: false })) {
    const chunk = Buffer.isBuffer(input) ? input : Buffer.from(input);
    length += chunk.length;
    if (length > 4096) return undefined;
    body.push(chunk);
  }
  return Buffer.concat(body).toString('utf8');
}

export function mockAuthPlugin(): Plugin {
  return {
    name: 'trip-guide-local-auth',
    apply: 'serve',
    configureServer(server) {
      const { host, port, strictPort } = server.config.server;
      if (host !== '127.0.0.1' || port !== 5174 || !strictPort) throw new Error('模拟授权必须绑定规定的回环地址');
      const github = mockGitHub();
      const service = createAuthService(mockConfig, github.provider);
      const api = authRoutes(mockConfig, service);
      const expectedHost = new URL(mockOrigin).host;

      async function handle(req: IncomingMessage) {
        if (req.headers.host !== expectedHost || !req.url?.startsWith('/') || req.url.startsWith('//')) {
          return authPage('预览地址不匹配', '<p>请使用规定的本机预览地址。</p>', 403);
        }
        const url = new URL(req.url, mockOrigin);
        const method = req.method ?? 'GET';
        const body = method === 'POST' ? await nodeBody(req) : '';
        if (body === undefined) return new Response(null, { status: 413, headers: privateHeaders });
        if (url.pathname === mockAuthorizePath) {
          if (method === 'GET') {
            const state = url.searchParams.get('state') ?? '';
            const challenge = secretPattern.test(state) ? service.mockChallenge(state) : undefined;
            const expected = challenge && authorizationUrl(mockConfig, state, challenge);
            if (!expected || url.href !== expected.href) return authPage('模拟事务无效', '<p>请重新开始登录。</p>', 400);
            const page = authPage('测试环境 · 模拟 GitHub 授权',
              `<p>请选择用于本次设备授权的合成身份。</p><form method="post" action="${mockAuthorizePath}">
                <input type="hidden" name="state" value="${state}">
                <button name="account" value="owner">授权本人账号</button>
                <button name="account" value="other">授权其他账号</button>
                <button name="account" value="cancel">取消授权</button>
              </form>`);
            // A form under no-referrer sends a null Origin in Chromium. The origin-only policy also strips state from the referrer.
            page.headers.set('Referrer-Policy', 'origin');
            return page;
          }
          if (method !== 'POST' || req.headers.origin !== mockOrigin ||
              req.headers['content-type'] !== 'application/x-www-form-urlencoded') {
            return authPage('请求来源不符', '<p>请重新开始登录。</p>', 403);
          }
          const fields = new URLSearchParams(body);
          const state = fields.get('state') ?? '', account = fields.get('account');
          const challenge = secretPattern.test(state) ? service.mockChallenge(state) : undefined;
          if (!challenge || !['owner', 'other', 'cancel'].includes(account ?? '')) {
            return authPage('模拟事务无效', '<p>请重新开始登录。</p>', 400);
          }
          const callback = new URL(authCallbackPath, mockOrigin);
          callback.searchParams.set('state', state);
          if (account === 'cancel') callback.searchParams.set('error', 'access_denied');
          else callback.searchParams.set('code', github.grant(challenge, account === 'owner' ? ownerId : ownerId + 1));
          return authRedirect(callback.href);
        }
        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(key, value);
        return api(new Request(url, { method, headers, body: method === 'POST' ? body : undefined }));
      }

      function reply(response: Response, res: ServerResponse) {
        return response.text().then(body => {
          res.writeHead(response.status, Object.fromEntries(response.headers));
          res.end(body);
        });
      }
      server.middlewares.use((req, res, next) => {
        if (!req.url || !/^\/(?:v1\b|mock\/github\/)/.test(req.url)) return next();
        void handle(req).then(response => reply(response, res)).catch(() => {
          if (!res.headersSent) res.writeHead(503, privateHeaders);
          res.end();
        });
      });
    },
  };
}
