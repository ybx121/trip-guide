import type { D1Database, DurableObjectNamespace } from '@cloudflare/workers-types';
import { validateAuthConfig } from '../src/auth/config';
import { testConfig, testOrigin } from '../src/auth/test-site';
import { d1Auth } from './auth/d1';
import { githubProvider } from './auth/github';
import { authRoutes, callbackPage, privateHeaders } from './auth/routes';
import { checklistService, testSignals } from './demo-checklist';
import { ledgerScope, type Command } from '../src/sync/ledger/protocol';
import { historyPath, type HistoryCommand } from '../src/sync/ledger/history-protocol';
import { exchangeHistory } from './history-d1';
import { exchangeLedger } from './synthetic-ledger-d1';
import { scopeFor, testTrips } from '../src/sync/demo';
export { ChecklistSignals } from './demo-checklist';

export type TestBindings = {
  APP_ENV: string;
  APP_ORIGIN: string;
  APP_RETURN_URL: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_REDIRECT_URI: string;
  GITHUB_ALLOWED_USER_ID: string;
  AUTH_ENABLED?: string;
  DEMO_CHECKLIST_ENABLED?: string;
  TRIP_CHECKLIST_ENABLED?: string;
  TEST_LEDGER_ENABLED?: string;
  TEST_HISTORY_ENABLED?: string;
  TEST_WORKER_VERSION?: string;
  SIGNALS?: DurableObjectNamespace;
  DB?: D1Database;
  GITHUB_CLIENT_SECRET?: string;
  SESSION_SECRET?: string;
};

function unavailable(url: URL) {
  return url.origin + url.pathname === testConfig.redirectUri
    ? callbackPage('授权未完成', '<p>登录服务暂不可用，请返回旅行指南。</p>', 503)
    : Response.json({ error: 'auth_unavailable' }, { status: 503, headers: privateHeaders });
}

export default {
  async fetch(request: Request, env: TestBindings): Promise<Response> {
    const url = new URL(request.url);
    if (url.origin !== testConfig.apiOrigin || env.APP_ENV !== 'test') {
      return new Response(null, { status: 403, headers: privateHeaders });
    }
    if (url.pathname === '/health' && request.method === 'GET' && !url.search) {
      return Response.json({ ok: true }, { headers: privateHeaders });
    }
    const scope = scopeFor(url.pathname);
    const ledger = env.TEST_LEDGER_ENABLED === 'true' && env.SIGNALS && ledgerScope(url.pathname);
    const enabled = (scope === 'demo-island' ? env.DEMO_CHECKLIST_ENABLED : env.TRIP_CHECKLIST_ENABLED) === 'true';
    const history = env.TEST_HISTORY_ENABLED === 'true' && url.pathname === historyPath;
    if (!history && !ledger && !(scope && enabled && env.SIGNALS) && !/^\/v1\/(?:auth\/|devices(?:\/|$))/.test(url.pathname)) {
      return new Response(null, { status: 404, headers: privateHeaders });
    }
    if (env.AUTH_ENABLED !== 'true' || !env.DB || !env.GITHUB_CLIENT_SECRET?.trim() ||
        !env.SESSION_SECRET || env.SESSION_SECRET.trim().length < 32 ||
        env.SESSION_SECRET === env.GITHUB_CLIENT_SECRET || env.GITHUB_ALLOWED_USER_ID !== String(testConfig.owner)) {
      return unavailable(url);
    }
    try {
      const config = validateAuthConfig({
        ...testConfig, appOrigin: env.APP_ORIGIN, appReturnUrl: env.APP_RETURN_URL,
        clientId: env.GITHUB_CLIENT_ID, redirectUri: env.GITHUB_REDIRECT_URI,
      }, testOrigin);
      const provider = githubProvider(config, env.GITHUB_CLIENT_SECRET, { approvedTestOrigin: testOrigin });
      const service = await d1Auth(env.DB, config, provider, env.SESSION_SECRET);
      const hub = env.SIGNALS;
      const db = env.DB;
      const lists = hub && scope ? checklistService(db, hub, scope) : undefined;
      const reset = hub ? async () => {
        await Promise.all(['demo-island', ...testTrips, ...testTrips.map(trip => 'ledger/' + trip)]
          .map(name => testSignals(db, hub, name).signal(true)));
      } : undefined;
      const events = ledger && hub && testSignals(db, hub, 'ledger/' + ledger);
      const synthetic = ledger && events ? {
        listen: events.listen,
        async exchange(token: string, command?: Command) {
          const result = await exchangeLedger(db, { channel: 'session', token }, ledger, command);
          if (command) await events.signal();
          return result;
        },
      } : undefined;
      const imports = history ? (token: string, command?: HistoryCommand) => exchangeHistory(db, token, command) : undefined;
      return await authRoutes(config, service, lists, reset, synthetic, imports)(request);
    } catch {
      // No logging of callback URLs, SQL values or upstream error bodies.
      return unavailable(url);
    }
  },
};
