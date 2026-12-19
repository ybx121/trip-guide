import assert from 'node:assert/strict';
import { demoResponse, protocols, type TestTrip } from '../src/sync/demo';
import { localWorker } from './support/local-worker';
import { testConfig as cfg } from '../src/auth/test-site';
import { digest, random } from '../server/auth/github';
import type { Grant, StartedLogin } from '../src/auth/protocol';
import { draft, snapshot } from '../src/sync/ledger/history-plan';
import { historyResponse } from '../src/sync/ledger/history-protocol';
import { exercise, type Exchange, type Reply } from './support/ledger-worker-check';

const api = await localWorker();
const headers = { Origin: cfg.appOrigin, 'Content-Type': 'application/json', 'X-Trip-Environment': 'test' };
const post = (path: string, body: object, extra = {}) =>
  api.fetch(cfg.apiOrigin + '/v1/' + path, 'POST', { ...headers, ...extra }, JSON.stringify(body));
const device = (grant: Grant) => api.fetch(cfg.apiOrigin + '/v1/devices', 'GET',
  { ...headers, Authorization: 'Bearer ' + grant.access });
const renew = (grant: Grant) => post('auth/refresh', { installation: grant.installation, refresh: grant.refresh });
const create = (installation = random(16), pair = false) => {
  const proof = random();
  return { proof, body: { installation, label: '本地合成设备', mode: pair ? 'pair' : 'redirect', challenge: digest(proof) } };
};
async function begin(installation?: string, pair = false) {
  const { proof, body } = create(installation, pair);
  const result = await post('auth/start', body);
  assert.equal(result.status, 200);
  const { attempt, authorizationUrl } = await result.json() as StartedLogin;
  return { authorizationUrl, payload: { proof, attempt, installation: body.installation } };
}
async function approve(start: Awaited<ReturnType<typeof begin>>) {
  const result = await api.fetch(api.authorize(start.authorizationUrl));
  assert.equal(result.status, 303);
  const redirect = new URL(result.headers.get('location')!);
  assert.equal(redirect.origin + redirect.pathname, cfg.appReturnUrl);
  assert.equal(redirect.search, '');
  const fields = new URLSearchParams(redirect.hash.split('?')[1]);
  assert.equal(fields.get('environment'), 'test');
  assert.equal(fields.get('error'), null);
  return { ...start.payload, completion: fields.get('completion')! };
}
async function enroll(installation?: string) {
  const response = await post('auth/finish', await approve(await begin(installation)));
  assert.equal(response.status, 200);
  return await response.json() as Grant;
}
try {
  assert.equal((await api.fetch(cfg.apiOrigin + '/health')).status, 200);
  assert.equal((await api.fetch(cfg.apiOrigin + '/v1/heads')).status, 404);
  assert.equal((await post('auth/start', create().body)).status, 503);
  await api.migrate();
  const startUrl = cfg.apiOrigin + '/v1/auth/start';
  for (const override of [{ AUTH_ENABLED: 'false' }, { APP_ORIGIN: 'https://ybx121.github.io' },
    { GITHUB_CLIENT_SECRET: '' }, { SESSION_SECRET: '' }, { GITHUB_ALLOWED_USER_ID: '1' }] as Record<string, string>[]) {
    await api.restart(override);
    assert.equal((await post('auth/start', create().body)).status, 503);
  }
  await api.restart();
  const preflight = (origin: string, allowed = 'content-type,x-trip-environment,authorization') =>
    api.fetch(startUrl, 'OPTIONS', { Origin: origin, 'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': allowed });
  const permitted = await preflight(cfg.appOrigin);
  assert.equal(permitted.status, 204);
  assert.equal(permitted.headers.get('access-control-allow-origin'), cfg.appOrigin);
  assert.equal(permitted.headers.get('vary'), 'Origin');
  assert.equal((await preflight(cfg.appOrigin, 'x-unapproved')).status, 403);
  for (const origin of ['null', 'http://127.0.0.1:5174', 'https://ybx121.github.io', cfg.appOrigin + '.invalid']) {
    const result = await preflight(origin);
    assert.equal(result.status, 403);
    assert(!result.headers.has('Access-Control-Allow-Origin'));
    assert.equal((await post('auth/start', create().body, { Origin: origin })).status, 403);
  }
  assert.equal((await post('auth/start', create().body, { 'X-Trip-Environment': 'production' })).status, 403);
  assert.equal((await post('auth/start', { ...create().body, label: '测'.repeat(2000) })).status, 413);
  console.log('测试后端默认关闭、缺失配置、绑定检查、跨域预检和来源拒绝通过。');

  const start = await begin();
  const db = await api.database();
  const attempt = await db.prepare('SELECT * FROM login_attempts WHERE id = ?').bind(start.payload.attempt).first();
  assert(attempt && String(attempt.verifier).length > 43);
  assert(!JSON.stringify(attempt).includes(start.payload.proof));
  assert(!JSON.stringify(attempt).includes(new URL(start.authorizationUrl).searchParams.get('state')!));
  await api.restart();
  const callback = api.authorize(start.authorizationUrl);
  const responses = await Promise.all([api.fetch(callback), api.fetch(callback)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [303, 400]);
  assert.equal(api.exchanges(), 1);
  const target = new URL(responses.find(r => r.status === 303)!.headers.get('location')!);
  const completion = new URLSearchParams(target.hash.split('?')[1]).get('completion')!;
  const payload = { ...start.payload, completion };
  await api.restart();
  assert.equal((await post('auth/finish', { ...payload, proof: random() })).status, 401);
  const finishes = await Promise.all([post('auth/finish', payload), post('auth/finish', payload)]);
  assert.deepEqual(finishes.map(r => r.status).sort(), [200, 401]);
  const session = await finishes.find(r => r.status === 200)!.json() as Grant;
  assert.equal(session.owner, cfg.owner);
  assert.equal(session.environment, 'test');
  await api.restart();
  assert.equal((await device(session)).status, 200);
  const deviceHeaders = { Authorization: 'Bearer ' + session.access, 'X-Trip-Environment': 'test' };
  const devices = cfg.apiOrigin + '/v1/devices';
  assert.equal((await api.fetch(devices, 'GET', deviceHeaders)).status, 403);
  assert.equal((await api.fetch(devices, 'GET', { ...deviceHeaders, 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await api.fetch(devices, 'GET', { ...deviceHeaders, 'Sec-Fetch-Site': 'same-origin' })).status, 200);
  const rotations = await Promise.all([renew(session), renew(session)]);
  assert.deepEqual(rotations.map(r => r.status).sort(), [200, 401]);
  const rotated = await rotations.find(r => r.status === 200)!.json() as Grant;
  assert.equal((await device(rotated)).status, 401);
  assert.equal((await renew(rotated)).status, 401);
  console.log('持久化授权、并发回调、单次签发、续期轮换和重放撤销通过。');

  const pair = await begin(undefined, true);
  const pairResponse = await api.fetch(api.authorize(pair.authorizationUrl));
  const value = (await pairResponse.text()).match(/<strong>(\d{8})<\/strong>/)?.[1];
  assert(value);
  const wrong = { ...pair.payload, completion: value === '00000000' ? '11111111' : '00000000' };
  for (let i = 0; i < 4; i++) assert.equal((await post('auth/finish', wrong)).status, 401);
  await api.restart();
  assert.equal((await post('auth/finish', wrong)).status, 401);
  assert.equal((await post('auth/finish', { ...pair.payload, completion: value })).status, 401);
  const stranger = await begin();
  const refused = await api.fetch(api.authorize(stranger.authorizationUrl, 1));
  assert.match(refused.headers.get('location')!, /error=wrong_account/);

  const cancelled = await begin();
  let unblock!: () => void, signal!: () => void;
  const entered = new Promise<void>(done => { signal = done; });
  api.onExchange(() => new Promise<void>(done => { unblock = done; signal(); }));
  const exchange = api.fetch(api.authorize(cancelled.authorizationUrl));
  const timeout = AbortSignal.timeout(6000);
  await Promise.race([entered, new Promise<never>((_, reject) => timeout.addEventListener('abort',
    () => reject(new Error('未进入模拟授权码交换')), { once: true }))]);
  try { assert.equal((await post('auth/cancel', cancelled.payload)).status, 200); }
  finally { unblock(); api.onExchange(); }
  assert.match((await exchange).headers.get('location')!, /error=attempt_expired/);
  console.log('跨重启错误次数、其他账号拒绝、交换中取消通过。');

  const a = await enroll(session.installation), b = await enroll();
  assert.equal(a.deviceId, session.deviceId);
  assert.equal((await renew(session)).status, 401);
  assert.equal((await device(a)).status, 200);
  const revoke = (id: string, token = a.access) => post('devices/' + id + '/revoke', {}, { Authorization: 'Bearer ' + token });
  assert.equal((await revoke(a.deviceId)).status, 409);
  assert.equal((await revoke(b.deviceId, random())).status, 401);
  assert.equal((await device(b)).status, 200);
  assert.equal((await revoke(b.deviceId)).status, 200);
  await api.restart();
  assert.equal((await device(b)).status, 401);
  assert.equal((await renew(b)).status, 401);
  const rows = JSON.stringify((await (await api.database()).prepare('SELECT * FROM auth_sessions').all()).results);
  for (const token of [a.refresh, a.access, b.refresh, b.access]) assert(!rows.includes(token));
  assert.equal((await post('auth/logout', { refresh: a.refresh, installation: a.installation })).status, 200);
  assert.equal((await device(a)).status, 401);
  const storage = await api.database();
  const expired = await begin();
  await storage.prepare('UPDATE login_attempts SET expires = 1 WHERE id = ?').bind(expired.payload.attempt).run();
  const count = api.exchanges();
  assert.equal((await api.fetch(api.authorize(expired.authorizationUrl))).status, 400);
  const damaged = await begin();
  await storage.prepare("UPDATE login_attempts SET verifier = 'broken' WHERE id = ?").bind(damaged.payload.attempt).run();
  const interrupted = await api.fetch(api.authorize(damaged.authorizationUrl));
  assert.match(interrupted.headers.get('location')!, /error=exchange_failed/);
  assert.equal(api.exchanges(), count);

  // Fail in the middle of a D1 batch. Neither a partial grant nor a consumed
  // completion may survive a rolled-back INSERT.
  const candidate = await approve(await begin());
  await storage.prepare(`CREATE TRIGGER fail_access BEFORE INSERT ON auth_access
    BEGIN SELECT RAISE(ABORT, 'local fault'); END`).run();
  assert.equal((await post('auth/finish', candidate)).status, 503);
  const readSession = () => storage.prepare('SELECT id FROM auth_sessions WHERE installation = ?')
    .bind(candidate.installation).first();
  assert.equal(await readSession(), null);
  await storage.prepare('DROP TRIGGER fail_access').run();
  assert.equal((await post('auth/finish', candidate)).status, 200);
  assert(await readSession());
  console.log('过期拒绝、损坏验证材料拒绝、D1 写入中断整体回滚和恢复通过。');

  const first = await enroll(), second = await enroll();
  const auth = (g: Grant) => ({ Authorization: 'Bearer ' + g.access });
  const historyURL = 'test-history/exchange';
  const history = async (g: Grant, command?: object, expected = 200) => {
    const response = await post(historyURL, { protocol: 1, command }, auth(g));
    assert.equal(response.status, expected);
    if (expected === 200) return historyResponse.parse(await response.json());
  };
  assert.equal((await post(historyURL, { protocol: 1 })).status, 401);
  assert.equal((await post(historyURL, { protocol: 1, ledger: {} }, auth(first))).status, 400);
  {
    const base = (await history(first))!.view;
    assert.deepEqual(base, snapshot(0, null));
    const pc = { ...draft(base)!.command, id: crypto.randomUUID() };
    await history(first, { ...pc, amount: 1 }, 400);
    await history(first, { ...pc, result: '0'.repeat(64) }, 409);
    const [saved, replay] = await Promise.all([history(first, pc), history(first, pc)]);
    assert.deepEqual(saved, replay);
    assert.deepEqual(saved!.view, snapshot(1, 'pc'));
    await history(second, pc, 409);
    await history(second, { ...pc, id: crypto.randomUUID() }, 409);
    const pad = { ...draft((await history(second))!.view)!.command, id: crypto.randomUUID() };
    await history(first, pad, 409);
    await history(second, { ...pad, member: 'original' }, 400);
    const mergedHistory = (await history(second, pad))!;
    assert.deepEqual(mergedHistory.view, snapshot(2, 'pad'));
    assert.equal(mergedHistory.view.fen, 89864);
    const duplicate = { ...draft(mergedHistory.view)!.command, id: crypto.randomUUID() };
    assert.equal((await history(second, duplicate))!.receipt?.outcome, 'unchanged');
    await history(second, { ...duplicate, id: pad.id }, 409);
    await api.restart({ TEST_HISTORY_ENABLED: 'false' });
    await history(first, undefined, 404);
    await api.restart();
    const again = (await history(first, pc))!;
    assert.deepEqual(again.view, snapshot(2, 'pc'));
    assert.deepEqual(again.receipt, saved!.receipt);
    assert.equal(await (await api.database()).prepare('SELECT count(*) AS n FROM test_history_imports').first('n'), 3);
    console.log('合成历史账本双设备、成员确认、并发重试、重复导入、独立关闭与重启通过。');
  }
  const ledgerURL = (trip: string) => 'test-ledgers/' + trip + '/exchange';
  const ledger = (g: Grant): Exchange => async (trip, command, expected = 200) => {
    const response = await post(ledgerURL(trip), { protocol: 1, trip, command }, auth(g));
    assert.equal(response.status, expected);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return await response.json() as Reply;
  };
  const read = { protocol: 1, trip: 'jeju' };
  assert.equal((await post(ledgerURL('jeju'), read)).status, 401);
  assert.equal((await post(ledgerURL('other'), read, auth(first))).status, 404);
  assert.equal((await post(ledgerURL('japan'), read, auth(first))).status, 400);
  for (const data of [{ channel: 'probe' }, { ledger: {} }, { command: { kind: 'create', slot: 'meal', base: 0,
    id: crypto.randomUUID(), sample: 'shared', amount: 101 } }]) {
    assert.equal((await post(ledgerURL('jeju'), { ...read, ...data }, auth(first))).status, 400);
  }
  assert.equal((await post(ledgerURL('jeju'), read, { ...auth(first), Origin: 'https://ybx121.github.io' })).status, 403);
  assert.equal((await post(ledgerURL('jeju'), read, { ...auth(first), 'X-Trip-Environment': 'production' })).status, 403);
  assert.equal((await post('trips/jeju/ledger', read, auth(first))).status, 404);
  assert.equal((await post('backups', read, auth(first))).status, 404);
  const client = ledger(first);
  const countLedger = async () => (await api.database()).prepare(`SELECT
    (SELECT count(*) FROM test_ledger_events) AS events,
    (SELECT count(*) FROM test_ledger_receipts) AS receipts`).first();
  await (await api.database()).prepare(`CREATE TRIGGER fail_ledger BEFORE INSERT ON test_ledger_receipts
    BEGIN SELECT RAISE(ABORT, 'local fault'); END`).run();
  await client('jeju', { kind: 'create', slot: 'meal', base: 0, id: crypto.randomUUID(), sample: 'shared' }, 503);
  assert.deepEqual(await countLedger(), { events: 0, receipts: 0 });
  await (await api.database()).prepare('DROP TRIGGER fail_ledger').run();
  const initial = await exercise(client);
  await api.restart();
  assert.deepEqual(await exercise(ledger(second)), initial);
  assert.deepEqual(await countLedger(), { events: 3, receipts: 3 });
  const conflictId = crypto.randomUUID();
  const corrected = { id: crypto.randomUUID(), kind: 'edit', slot: 'meal', sample: 'corrected', base: 1 } as const;
  await client('jeju', corrected);
  const ledgerConflict = await ledger(second)('jeju', { ...corrected, id: conflictId, sample: 'fractional' });
  assert.deepEqual(ledgerConflict.book.conflicts, [{ id: conflictId, slot: 'meal', baseFen: 101, confirmedFen: 303, candidateFen: 5778 }]);
  assert.deepEqual(ledgerConflict.book.suggestions, []);
  const solved = (await client('jeju', { kind: 'resolve', id: crypto.randomUUID(), conflictId, pick: 'current',
    basis: ledgerConflict.book.revision })).book;
  const old = initial.jeju.suggestions[0];
  await client('jeju', { id: crypto.randomUUID(), kind: 'settle', basis: old.basisRevision, suggestionId: old.suggestionId }, 409);
  const settle = { kind: 'settle', basis: solved.revision, suggestionId: solved.suggestions[0].suggestionId } as const;
  const settled = await Promise.all([first, second].map(grant => ledger(grant)('jeju', { ...settle, id: crypto.randomUUID() })));
  assert.deepEqual(settled.map(r => r.receipt?.outcome).sort(), ['applied', 'unchanged']);
  const paid = settled[0].book;
  assert.equal(paid.settlements.length, 1);
  const undo = { ...settle, kind: 'undo', basis: paid.revision, id: crypto.randomUUID() } as const;
  const reversed = (await client('jeju', undo)).book;
  assert.deepEqual(reversed.balances, solved.balances);
  assert.deepEqual((await client('jeju', { ...settle, id: crypto.randomUUID() })).book, reversed);
  assert.deepEqual((await client('japan')).book, initial.japan);
  await api.restart({ TEST_LEDGER_ENABLED: 'false' });
  assert.equal((await post(ledgerURL('jeju'), read, auth(first))).status, 404);
  assert.equal((await device(first)).status, 200);
  await api.restart();
  assert.deepEqual((await client('jeju')).book, reversed);
  console.log('合成账本 D1 原子回滚、双端重放、跨旅行同 ID、持久化、冲突、结清与撤销及独立关闭通过。');
  const ops = 'trips/demo-island/operations', stream = 'trips/demo-island/notifications';
  const request = (g: Grant, operation?: object) => post(ops, { protocol: 1, operation }, auth(g));
  const apply = async (g: Grant, operation?: object) => {
    const res = await request(g, operation);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return demoResponse.parse(await res.json());
  };
  const change = (item: string, base: number, checked: boolean, action = 'edit') =>
    ({ item, base, checked, action, id: crypto.randomUUID() });
  assert.equal((await post(ops, { protocol: 1 })).status, 401);
  assert.equal((await post(stream, { protocol: 1 })).status, 401);
  assert.equal((await post(ops, { protocol: 1, ledger: {} }, auth(first))).status, 400);
  assert.equal((await request(first, change('prep-check-passport', 0, true))).status, 400);
  assert.equal((await request(first, change('hat', 1, true))).status, 409);
  assert.equal((await apply(first)).board.version, 0);
  const tripRequest = (trip: TestTrip, operation?: object, grant = first) =>
    post('trips/' + trip + '/operations', { protocol: 1, trip, operation }, auth(grant));
  const exchangeTrip = async (trip: TestTrip, operation?: object) => {
    const res = await tripRequest(trip, operation);
    assert.equal(res.status, 200);
    return protocols[trip].response.parse(await res.json());
  };
  const shared = change('prep-check-charger', 0, true);
  const jeju = await exchangeTrip('jeju', shared);
  assert.equal(jeju.board.version, 1);
  assert.equal(jeju.board.items[shared.item].checked, true);
  assert.equal((await tripRequest('japan', shared)).status, 409);
  assert.equal((await tripRequest('jeju', { ...shared, checked: false })).status, 409);
  assert.equal((await tripRequest('jeju', shared, second)).status, 409);
  assert.equal((await tripRequest('japan', change('prep-check-passport', 0, true))).status, 400);
  assert.equal((await tripRequest('jeju', change('ledger/anything', 0, true))).status, 400);
  assert.equal((await post('trips/jeju/operations', { protocol: 1, trip: 'japan', operation: shared }, auth(first))).status, 400);
  assert.equal((await post('trips/korea/operations', { protocol: 1, trip: 'korea' }, auth(first))).status, 404);
  assert.equal((await exchangeTrip('japan')).board.version, 0);
  const japan = await exchangeTrip('japan', change(shared.item, 0, false));
  assert.equal(japan.board.items[shared.item].checked, false);
  assert.equal(japan.board.version, 1);
  assert.deepEqual(await exchangeTrip('jeju', shared), jeju);
  const same = change('prep-check-adapter', 0, true);
  const parallel = await Promise.all([exchangeTrip('japan', same), exchangeTrip('japan', same)]);
  assert.deepEqual(parallel[0], parallel[1]);
  assert.equal(parallel[0].board.version, 2);
  assert.equal(await (await api.database()).prepare('SELECT count(*) AS n FROM test_checklist_commits').first('n'), 3);
  const watch = await post(stream, { protocol: 1 }, auth(second));
  assert.equal(watch.status, 200);
  const reader = watch.body!.getReader();
  async function hint() {
    const { value } = await reader.read();
    assert.equal(new TextDecoder().decode(value), 'data: check\n\n');
  }
  await hint();
  const one = change('hat', 0, true);
  const saved = await apply(first, one);
  await hint();
  assert.equal(saved.board.version, 1);
  assert.deepEqual(await apply(first, one), saved);
  assert.equal((await request(first, { ...one, checked: false })).status, 409);
  assert.equal((await request(second, one)).status, 409);
  assert.equal((await apply(second, change('hat', 0, true))).board.version, 1);
  const conflict = await apply(second, change('hat', 0, false));
  assert.equal(conflict.receipt?.outcome, 'conflict');
  assert.deepEqual(conflict.board.items.hat, { checked: true, version: 2, conflict: true });
  const choices = await Promise.all([apply(first, change('hat', 2, true, 'resolve')),
    apply(second, change('hat', 2, false, 'resolve'))]);
  assert.deepEqual(choices.map(c => c.receipt?.outcome).sort(), ['applied', 'stale']);
  await Promise.all([apply(first, change('coat', 0, false)), apply(second, change('bottle', 0, true))]);
  const merged = await apply(second);
  assert.equal(merged.board.version, 5);
  assert.equal(merged.board.items.coat.checked, false);
  assert.equal(merged.board.items.bottle.checked, true);
  await reader.cancel();
  await api.restart();
  assert.deepEqual(await apply(first), merged);
  assert.equal((await post('devices/' + second.deviceId + '/revoke', {}, auth(first))).status, 200);
  await history(second, undefined, 401);
  assert.equal((await request(second, change('camera', 0, true))).status, 401);
  assert.equal((await tripRequest('jeju', shared, second)).status, 401);
  await ledger(second)('jeju', undefined, 401);
  assert.deepEqual(await exchangeTrip('jeju', shared), jeju);
  await api.restart({ TRIP_CHECKLIST_ENABLED: 'false' });
  assert.equal((await tripRequest('jeju')).status, 404);
  assert.equal((await tripRequest('japan')).status, 404);
  console.log('旅行隔离、回执重放、并发去重、重启、撤销与独立开关通过。');
  assert.equal((await post(stream, { protocol: 1 }, auth(second))).status, 401);
  assert.deepEqual(await apply(first), merged);
  await api.restart({ DEMO_CHECKLIST_ENABLED: 'false' });
  assert.equal((await request(first)).status, 404);
  assert.equal((await device(first)).status, 200);
  await api.restart();
  console.log('合成清单通知、回执、并发、冲突、重启、撤销、独立关闭与账本隔离通过。');

  const installation = random(16);
  for (let i = 0; i < 4; i++) await begin(installation);
  await api.restart();
  assert.equal((await post('auth/start', create(installation).body)).status, 429);
  // Corrupt only the disposable local database. Every mismatch must stop
  // both session reads and creation before any credential or attempt is written.
  const dbLocal = await api.database();
  const before = await dbLocal.prepare('SELECT COUNT(*) AS n FROM auth_starts').first('n');
  for (const [environment, owner, client, schema] of [
    ['production', cfg.owner, cfg.clientId, 1], ['test', 1, cfg.clientId, 1],
    ['test', cfg.owner, 'wrong-client', 1], ['test', cfg.owner, cfg.clientId, 2],
  ]) {
    await dbLocal.prepare('UPDATE auth_context SET environment = ?, owner_id = ?, client_id = ?, schema_version = ?')
      .bind(environment, owner, client, schema).run();
    assert.equal((await post('auth/start', create().body)).status, 503);
    assert.equal((await device(a)).status, 503);
  }
  assert.equal(await dbLocal.prepare('SELECT COUNT(*) AS n FROM auth_starts').first('n'), before);
  console.log('旧代隔离、退出、设备撤销持久化、限流和数据库环境、所有者、客户端、版本错配拒绝通过。');
} finally {
  await api.dispose();
}
