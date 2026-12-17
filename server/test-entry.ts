import { WorkerEntrypoint } from 'cloudflare:workers';
import type { Request as CfRequest, Response as CfResponse } from '@cloudflare/workers-types';
import { testConfig } from '../src/auth/test-site';
import { AuthError } from './auth/policy';
import { parse, privateHeaders } from './auth/routes';
import { ledgerRequest, ledgerTrip } from './synthetic-ledger';
import { exchangeLedger } from './synthetic-ledger-d1';
import type { TestBindings } from './worker';
export { default, ChecklistSignals } from './worker';

// Separate private service binding for account-authorized D1 acceptance tests.
// Never bound to Pages. This cannot select the session partition, read user
// data, mint a credential, or act on the default HTTP entrypoint.
export class SyntheticLedgerProbe extends WorkerEntrypoint<TestBindings> {
  async fetch(request: CfRequest): Promise<CfResponse> {
    const env = this.env;
    const url = new URL(request.url);
    const trip = ledgerTrip(url.pathname);
    const reject = (status: number) => new Response(null, { status, headers: privateHeaders }) as unknown as CfResponse;
    if (!trip || url.origin !== testConfig.apiOrigin || url.search || env.APP_ENV !== 'test' ||
        env.APP_ORIGIN !== testConfig.appOrigin || env.TEST_LEDGER_ENABLED !== 'true' ||
        env.AUTH_ENABLED !== 'true' || env.GITHUB_ALLOWED_USER_ID !== String(testConfig.owner) ||
        env.GITHUB_CLIENT_ID !== testConfig.clientId || !env.DB) return reject(404);
    if (request.method !== 'POST' || request.headers.get('X-Trip-Environment') !== 'test' ||
        request.headers.has('Authorization') || request.headers.has('Cookie')) return reject(403);
    try {
      const input = await parse(request as unknown as Request, ledgerRequest(trip));
      const result = await exchangeLedger(env.DB, { channel: 'probe' }, trip, input.command);
      return Response.json({ ...result, version: env.TEST_WORKER_VERSION }, { headers: privateHeaders }) as unknown as CfResponse;
    } catch (error) {
      return reject(error instanceof AuthError ? error.status : 503);
    }
  }
}
