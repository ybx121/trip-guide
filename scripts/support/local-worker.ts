import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions, Response as LocalResponse } from 'miniflare';
import { digest, random } from '../../server/auth/github';
import { checkedAuthorizationUrl } from '../../src/auth/authorization';
import { githubAuthorizeUrl } from '../../src/auth/config';
import { testConfig } from '../../src/auth/test-site';
import config from '../../cloudflare/auth-test.json';

// No account, .env, CLI login or network provider. workerd outbound HTTP is
// routed exclusively to the fixture below, including on error paths.
export async function localWorker() {
  const result = await build({
    entryPoints: [join('cloudflare', config.main)], bundle: true, write: false, format: 'esm',
    platform: 'neutral', target: 'es2022', external: ['node:*', 'cloudflare:*'], mainFields: ['module', 'main'],
  });
  const persist = await mkdtemp(join(tmpdir(), 'trip-guide-d1-'));
  const codes = new Map<string, { challenge: string; owner: number }>();
  const tokens = new Map<string, number>();
  let exchanges = 0;
  let pending: (() => Promise<void>) | undefined;
  const options = (override: Record<string, string>) => convertV4MiniflareOptions({
    host: '127.0.0.1', cf: false, name: config.name,
    script: result.outputFiles[0].text, modules: true,
    compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
    durableObjects: { SIGNALS: { className: 'ChecklistSignals', useSQLite: true } },
    d1Databases: { DB: 'trip-guide-data-test' },
    bindings: {
      ...config.vars, AUTH_ENABLED: 'true', GITHUB_CLIENT_SECRET: 'fixture-only',
      SESSION_SECRET: 'local-only-synthetic-session-protection', ...override,
    },
    async outboundService(request) {
      if (request.url === 'https://github.com/login/oauth/access_token' && request.method === 'POST') {
        exchanges++;
        const fields = new URLSearchParams(await request.text());
        const code = fields.get('code') ?? '';
        const entry = codes.get(code);
        codes.delete(code);
        if (!entry || digest(fields.get('code_verifier') ?? '') !== entry.challenge ||
            fields.get('redirect_uri') !== testConfig.redirectUri || fields.get('client_id') !== testConfig.clientId ||
            fields.get('client_secret') !== 'fixture-only') return new LocalResponse(null, { status: 403 });
        if (pending) await pending();
        const token = random();
        tokens.set(token, entry.owner);
        return LocalResponse.json({ token_type: 'bearer', access_token: token, scope: '' });
      }
      if (request.url === 'https://api.github.com/user' && request.method === 'GET') {
        const token = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
        const id = tokens.get(token);
        tokens.delete(token);
        if (id) return LocalResponse.json({ id });
      }
      return new LocalResponse(null, { status: 403 });
    },
  });
  const create = (override: Record<string, string> = {}) => new Miniflare({
    ...options(override), resourcePersistencePath: persist, logRequests: false,
  });
  let instance = create();
  const database = () => instance.getD1Database('DB');
  const migrate = async () => {
    const db = await database();
    const sql = (await Promise.all(['0001-test-auth.sql', '0002-demo-checklist.sql', '0003-trip-checklists.sql', '0004-synthetic-ledgers.sql', '0005-test-history.sql'].map(name =>
      readFile('server/migrations/' + name, 'utf8')))).join('\n');
    const statements = sql.replace(/^--.*$/gm, '').split(';').map(item => item.trim()).filter(Boolean);
    await db.batch(statements.map(statement => db.prepare(statement)));
  };
  function authorize(authorizationUrl: string, owner: number = testConfig.owner) {
    const url = new URL(checkedAuthorizationUrl(authorizationUrl, githubAuthorizeUrl, testConfig));
    const callback = new URL(testConfig.redirectUri);
    const code = random();
    codes.set(code, { owner, challenge: url.searchParams.get('code_challenge')! });
    callback.searchParams.set('code', code);
    callback.searchParams.set('state', url.searchParams.get('state')!);
    return callback.href;
  }
  return {
    database, migrate, authorize,
    exchanges: () => exchanges, onExchange(fn?: () => Promise<void>) { pending = fn; },
    fetch: (url: string, method = 'GET', headers: Record<string, string> = {}, body?: string) =>
      instance.dispatchFetch(url, { method, headers, body, redirect: 'manual' }),
    async restart(override?: Record<string, string>) {
      await instance.dispose();
      instance = create(override);
      await instance.ready;
    },
    async dispose() {
      try { await instance.dispose(); } finally { await rm(persist, { recursive: true, force: true }); }
    },
  };
}
