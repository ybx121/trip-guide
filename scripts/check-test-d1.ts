import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { D1Database } from '@cloudflare/workers-types';
import { getPlatformProxy } from 'wrangler';
import worker from '../cloudflare/auth-test.json';
import { d1Auth } from '../server/auth/d1';
import { digest, random } from '../server/auth/github';
import { testConfig as cfg } from '../src/auth/test-site';

// Only this explicit check can opt into remote D1. Never change local dev bindings.
const exercise = process.argv[2] === '--exercise';
assert.deepEqual(process.argv.slice(2), exercise ? ['--exercise'] : []);
const { binding, database_name, database_id } = worker.d1_databases[0];
assert.equal(worker.d1_databases.length, 1);
assert.equal(binding, 'DB');
assert.equal(database_name, 'trip-guide-data-test');
assert.equal(database_id, '95938a86-39f0-4da7-be06-372ab5955e53');
assert.equal(worker.name, 'trip-guide-sync-test');
assert(!worker.workers_dev && !worker.preview_urls);
assert.equal(worker.vars.APP_ENV, 'test');
if (exercise) assert.equal(worker.vars.AUTH_ENABLED, 'false', '登录开放期间禁止写入验证');
assert.equal(worker.vars.APP_ORIGIN, cfg.appOrigin);
assert.equal(worker.vars.GITHUB_ALLOWED_USER_ID, String(cfg.owner));
assert.equal(worker.vars.GITHUB_CLIENT_ID, cfg.clientId);

const secret = random();
const installation = random(16);
// Even on interruption every synthetic credential is expired in real time.
const now = () => Date.UTC(2000, 0, 1);
let challenge: string | null = null;
const mock = {
  async identity(code: string, verifier: string) {
    assert(code === 'synthetic' && digest(verifier) === challenge);
    return cfg.owner;
  },
};
const dir = await mkdtemp(join(tmpdir(), 'trip-guide-d1-'));
const configPath = join(dir, 'wrangler.json');

async function connect<T>(run: (db: D1Database, service: Awaited<ReturnType<typeof d1Auth>>) => Promise<T>) {
  const proxy = await getPlatformProxy<{ DB: D1Database }>({
    configPath, persist: false, envFiles: [], remoteBindings: true,
  });
  try {
    const db = proxy.env.DB;
    return await run(db, await d1Auth(db, cfg, mock, secret, now));
  } finally {
    await proxy.dispose();
  }
}

const tables = ['auth_starts', 'login_attempts', 'auth_sessions', 'auth_access', 'spent_refresh'];
async function empty(db: D1Database) {
  const count = tables.map(table => `(SELECT count(*) FROM ${table})`).join(' + ');
  assert.equal(await db.prepare('SELECT ' + count + ' AS n').first('n'), 0, '测试库有认证记录，停止验证');
}

async function cleanup(db: D1Database) {
  const scoped = (sql: string) => db.prepare(sql).bind(installation);
  const generation = '(SELECT generation FROM auth_sessions WHERE installation = ?)';
  await db.batch([
    scoped('DELETE FROM auth_access WHERE generation IN ' + generation),
    scoped('DELETE FROM spent_refresh WHERE generation IN ' + generation),
    scoped('DELETE FROM auth_sessions WHERE installation = ?'),
    scoped('DELETE FROM login_attempts WHERE installation = ?'),
    scoped('DELETE FROM auth_starts WHERE installation = ?'),
  ]);
  await empty(db);
  console.log('已按本次随机安装标识清理，五张认证业务表均为 0 行。');
}

async function verify() {
  const proof = random();
  let started = false;
  try {
    const login = await connect(async (db, service) => {
      const migrations = await db.prepare('SELECT name FROM d1_migrations ORDER BY id').all();
      assert.deepEqual(migrations.results, [{ name: '0001-test-auth.sql' }, { name: '0002-demo-checklist.sql' },
        { name: '0003-trip-checklists.sql' }, { name: '0004-synthetic-ledgers.sql' }, { name: '0005-test-history.sql' }]);
      const schema = await db.prepare(`SELECT name FROM sqlite_schema WHERE type = 'table'
        AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' ORDER BY name`).all<{ name: string }>();
      assert.deepEqual(schema.results.map(row => row.name), [...tables, 'demo_checklist_commits', 'test_checklist_commits',
        'test_ledger_events', 'test_ledger_receipts', 'test_history_imports', 'auth_context', 'd1_migrations'].sort());
      for (const mismatch of [{ environment: 'production' as const }, { clientId: 'wrong' }, { owner: 1 }]) {
        await assert.rejects(d1Auth(db, { ...cfg, ...mismatch }, mock, secret, now),
          { code: 'wrong_environment', status: 503 });
      }
      if (worker.vars.AUTH_ENABLED === 'false') await empty(db);
      console.log('远程 D1 迁移、测试环境、客户端、所有者及错配拒绝通过。');
      if (!exercise) return;
      started = true;
      return service.start({ mode: 'redirect', installation, challenge: digest(proof), label: 'D1 synthetic' });
    });
    if (!login) return;
    const { attempt, authorizationUrl } = login;
    const params = new URL(authorizationUrl).searchParams;
    const state = params.get('state');
    challenge = params.get('code_challenge');
    assert(state && challenge);
    const grant = await connect(async (db, service) => {
      const approved = await service.callback(state, 'synthetic');
      assert(approved.attempt === attempt && approved.completion);
      await assert.rejects(async () => service.callback(state, 'synthetic'), { code: 'invalid_state' });
      const data = { attempt, installation, proof, completion: approved.completion };
      const grant = await service.finish(data);
      await assert.rejects(async () => service.finish(data), { code: 'invalid_completion' });
      assert(grant.refreshExpiresAt < Date.now());
      const hashes = await db.prepare(`SELECT a.hash, s.refresh_hash FROM auth_sessions s
        JOIN auth_access a ON s.generation = a.generation WHERE s.installation = ?`).bind(installation).first();
      assert(hashes?.hash === digest(grant.access) && hashes.refresh_hash === digest(grant.refresh));
      console.log('重连后授权可完成，状态和完成凭据仅能使用一次，会话凭据摘要匹配。');
      return grant;
    });
    const rotated = await connect(async (_, service) => {
      const devices = await service.devices(grant.access);
      assert(devices.length === 1 && devices[0].current && devices[0].id === grant.deviceId);
      const next = await service.refresh(grant.refresh, installation);
      assert(next.refresh !== grant.refresh && next.access !== grant.access);
      return next;
    });
    await connect(async (_, service) => {
      assert.equal((await service.devices(rotated.access)).length, 1);
      await assert.rejects(async () => service.refresh(grant.refresh, installation), { code: 'session_inactive' });
    });
    await connect(async (_, service) => {
      await assert.rejects(async () => service.devices(rotated.access), { code: 'session_inactive' });
      console.log('会话、续期轮换及重放触发的撤销均跨连接生效。');
    });
  } finally {
    if (started) await connect(cleanup);
  }
}

try {
  await writeFile(configPath, JSON.stringify({
    name: 'trip-guide-db-check', compatibility_date: worker.compatibility_date,
    d1_databases: [{ binding, database_name, database_id, remote: true }],
  }));
  if (exercise) await import('./check-test-link');
  await verify();
} finally {
  await rm(dir, { recursive: true, force: true });
}
