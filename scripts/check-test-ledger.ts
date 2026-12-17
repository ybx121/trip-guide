import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { D1Database } from '@cloudflare/workers-types';
import { getPlatformProxy } from 'wrangler';
import worker from '../cloudflare/auth-test.json';
import { testConfig } from '../src/auth/test-site';
import { ledgerPath } from '../server/synthetic-ledger';
import { exercise, type Exchange, type Reply } from './support/ledger-worker-check';

const write = process.argv[2] === '--exercise';
assert.deepEqual(process.argv.slice(2), write ? ['--exercise'] : []);
const { database_name, database_id } = worker.d1_databases[0];
assert.equal(database_name, 'trip-guide-data-test');
assert.equal(database_id, '95938a86-39f0-4da7-be06-372ab5955e53');
assert.equal(worker.name, 'trip-guide-sync-test');
assert.equal(worker.vars.APP_ENV, 'test');
assert.equal(worker.vars.APP_ORIGIN, testConfig.apiOrigin);
assert(!worker.workers_dev && !worker.preview_urls);
type Binding = { fetch(url: string, init: RequestInit): Promise<Response> };
type Env = { DB: D1Database; PROBE: Binding; DEFAULT: Binding };
const dir = await mkdtemp(join(tmpdir(), 'trip-guide-ledger-check-'));
const configPath = join(dir, 'wrangler.json');
const options = { configPath, persist: false, envFiles: [], remoteBindings: true };

async function connect<T>(run: (env: Env, call: Exchange) => Promise<T>) {
  const proxy = await getPlatformProxy<Env>(options);
  try {
    const { DB, PROBE, DEFAULT } = proxy.env;
    const marker = await DB.prepare('SELECT environment, owner_id, client_id, schema_version FROM auth_context WHERE singleton=1').first();
    assert.deepEqual(marker, { environment: 'test', owner_id: testConfig.owner, client_id: testConfig.clientId, schema_version: 1 });
    // The CLI is not a browser origin. The default entrypoint must reject
    // this request; the isolated named service does not accept a user session.
    const send = (service: Binding, trip: 'jeju' | 'japan', body: object) => service.fetch(testConfig.apiOrigin + ledgerPath(trip), {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Trip-Environment': 'test' },
      body: JSON.stringify(body), redirect: 'manual',
    });
    const input = { protocol: 1, trip: 'jeju' };
    const unauth = await send(DEFAULT, 'jeju', input);
    assert.equal(unauth.status, 403);
    assert.deepEqual(await unauth.json(), { error: 'wrong_origin' });
    assert.equal((await send(PROBE, 'japan', input)).status, 400, '路径与旅行不符');
    assert.equal((await send(PROBE, 'jeju', { ...input, ledger: {} })).status, 400, '拒绝任意账本');
    const call: Exchange = async (trip, command, expected = 200) => {
      const response = await send(PROBE, trip, { protocol: 1, trip, command });
      assert.equal(response.status, expected, trip + ' ' + (command?.kind ?? 'read') + ' HTTP ' + response.status);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      if (expected !== 200) return {} as Reply;
      const data = await response.json() as Reply & { version: string };
      assert.equal(data.version, worker.vars.TEST_WORKER_VERSION);
      assert.equal(data.book.environment, 'test');
      assert.equal(data.book.trip, trip);
      assert.equal(data.book.synthetic, true);
      return data;
    };
    return await run(proxy.env, call);
  } finally { await proxy.dispose(); }
}

async function baseline(db: D1Database) {
  const result = await db.prepare(`SELECT 'demo' AS scope,COUNT(*) AS n FROM demo_checklist_commits
    UNION ALL SELECT trip,COUNT(*) FROM test_checklist_commits GROUP BY trip
    UNION ALL SELECT 'session_events',COUNT(*) FROM test_ledger_events WHERE channel='session'
    UNION ALL SELECT 'session_receipts',COUNT(*) FROM test_ledger_receipts WHERE channel='session'
    ORDER BY scope`).all();
  return result.results;
}

// Test the second statement's constraint failure on the isolated probe partition.
// A failed batch must leave neither event nor receipt. Never install triggers remotely.
async function rollback(db: D1Database) {
  const id = crypto.randomUUID();
  const command = JSON.stringify({ id, kind: 'create', slot: 'bus', base: 0, sample: 'shared' });
  const available = await db.prepare("SELECT count(*) AS n FROM test_ledger_events WHERE channel='probe' AND trip='jeju' AND sequence=64").first('n');
  assert.equal(available, 0);
  await assert.rejects(db.batch([
    db.prepare("INSERT INTO test_ledger_events VALUES('probe','jeju',64,?,?)").bind(id, command),
    db.prepare("INSERT INTO test_ledger_receipts VALUES('probe','jeju',?,?,?,?)").bind(id, 'x'.repeat(43), -1, 'applied'),
  ]), /CHECK constraint failed.*revision/i);
  for (const table of ['test_ledger_events', 'test_ledger_receipts']) {
    assert.equal(await db.prepare("SELECT count(*) AS n FROM " + table + " WHERE channel='probe' AND op_id=?").bind(id).first('n'), 0);
  }
  console.log('远程第二条语句违反版本约束，首条操作与回执都未落库。');
}

try {
  await writeFile(configPath, JSON.stringify({
    name: 'trip-guide-ledger-check', compatibility_date: worker.compatibility_date,
    d1_databases: [{ binding: 'DB', database_name, database_id, remote: true }],
    services: [
      { binding: 'PROBE', service: worker.name, entrypoint: 'SyntheticLedgerProbe', remote: true },
      { binding: 'DEFAULT', service: worker.name, remote: true },
    ],
  }));
  const first = await connect(async ({ DB }, call) => {
    const before = await baseline(DB);
    if (write) await rollback(DB);
    const books = write ? await exercise(call) : { jeju: (await call('jeju')).book, japan: (await call('japan')).book };
    console.log('Worker', worker.vars.TEST_WORKER_VERSION, '验收账本版本', books.jeju.revision, books.japan.revision);
    return { before, books };
  });
  await connect(async ({ DB }, call) => {
    for (const trip of ['jeju', 'japan'] as const) {
      assert.deepEqual((await call(trip)).book, first.books[trip]);
      const counts = await DB.prepare(`SELECT COUNT(*) AS events, COUNT(r.op_id) AS receipts,
        COUNT(DISTINCT e.op_id) AS ids FROM test_ledger_events e LEFT JOIN test_ledger_receipts r
        USING(channel,trip,op_id) WHERE e.channel='probe' AND e.trip=?`).bind(trip).first();
      const expected = write ? (trip === 'jeju' ? 2 : 1) : first.books[trip].revision;
      assert.deepEqual(counts, { events: expected, receipts: expected, ids: expected });
      console.log(trip, counts);
    }
    const after = await baseline(DB);
    assert.deepEqual(after, first.before);
    console.log('重新建立私有绑定后两账本一致。清单及设备分区计数未变', after);
  });
} finally { await rm(dir, { recursive: true, force: true }); }
