import { createStore, get, set } from 'idb-keyval';
import { z } from 'zod';
import { githubAuthorizeUrl, mockAuthorizePath, mockConfig, mockOrigin } from './config';
import { checkedAuthorizationUrl } from './authorization';
import { testConfig } from './test-site';
import {
  idPattern, loginLifetime, pairPattern, secretPattern, type Device, type Grant, type LoginMode,
} from './protocol';

import { operationsPath, notificationsPath, protocols, type Scope, type Operation } from '../sync/demo';
import { historyPath, historyResponse, type HistoryCommand } from '../sync/ledger/history-protocol';
import { ledgerPath, ledgerWatchPath, ledgerResponse, type Command } from '../sync/ledger/protocol';
import type { TestTrip } from '../sync/demo';
import { localIdentityEnabled, testLogin } from './runtime';
const config = testLogin ? testConfig : mockConfig;
const scope = testLogin ? 'trip-guide-auth-test' : 'trip-guide-auth-mock';
const storageKey = scope + '/attempt';
const id = z.string().regex(idPattern);
const secret = z.string().regex(secretPattern);
const grantSchema = z.strictObject({
  environment: z.literal(config.environment), owner: z.literal(config.owner),
  installation: id, deviceId: id, access: secret, accessExpiresAt: z.number(),
  refresh: secret, refreshExpiresAt: z.number(),
});
const deviceSchema = z.strictObject({
  id, label: z.string().max(60), createdAt: z.number(), lastSeenAt: z.number(),
  status: z.enum(['active', 'expired', 'revoked']), current: z.boolean(),
});
const attemptSchema = z.strictObject({
  id, installation: id, version: z.number(), proof: secret, mode: z.enum(['redirect', 'pair']),
  authorizationUrl: z.string(), expiresAt: z.number(),
});
const storedGrantSchema = grantSchema.omit({ access: true, accessExpiresAt: true });
const vaultSchema = z.strictObject({
  installation: id, version: z.number().int().nonnegative(), credential: storedGrantSchema.optional(),
});
type Vault = z.infer<typeof vaultSchema>;
type Attempt = z.infer<typeof attemptSchema>;
type Access = Pick<Grant, 'deviceId' | 'access' | 'accessExpiresAt' | 'refreshExpiresAt'>;

const message: Record<string, string> = {
  wrong_account: '当前 GitHub 账号没有授权。',
  wrong_environment: '登录环境不匹配，请从原入口重新打开。',
  cancelled: '已取消授权，可以重新开始。',
  exchange_failed: '授权验证中断，请重新开始。',
  attempt_expired: '登录事务已过期，请重新开始。',
  too_many_attempts: '登录尝试过多，请稍后重试。',
  invalid_completion: '请在发起登录的窗口完成授权。若已过期，请重新开始或改用配对码登录。',
  session_inactive: '当前设备会话已失效，请重新登录。',
  auth_unavailable: '暂时无法核验会话，请联网后重试。',
};

export class RequestError extends Error {
  constructor(readonly code: string) {
    super(Object.hasOwn(message, code) ? message[code] : '身份验证请求无法完成，请重试。');
  }
}

function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
const random = (size: number) => encode(crypto.getRandomValues(new Uint8Array(size)));
const challenge = async (value: string) =>
  encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))));

function authorizationUrl(raw: string) {
  return checkedAuthorizationUrl(raw, testLogin ? githubAuthorizeUrl : mockOrigin + mockAuthorizePath, config);
}

async function request<T>(path: string, responseSchema: z.ZodType<T>, body?: object, access?: string) {
  if (!localIdentityEnabled()) throw new RequestError('wrong_environment');
  let response: Response;
  try {
    response = await fetch(new URL(path, config.apiOrigin), {
      method: body ? 'POST' : 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store',
      referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(10_000),
      headers: {
        'X-Trip-Environment': config.environment,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(access ? { Authorization: 'Bearer ' + access } : {}),
      },
      body: body && JSON.stringify(body),
    });
  } catch { throw new RequestError('auth_unavailable'); }
  const data: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const error = z.object({ error: z.string() }).safeParse(data);
    throw new RequestError(error.success ? error.data.error : 'auth_unavailable');
  }
  const result = responseSchema.safeParse(data);
  if (!result.success) throw new RequestError('wrong_environment');
  return result.data;
}

const ok = z.strictObject({ ok: z.literal(true) });
const attemptBody = (attempt: Attempt) => ({ attempt: attempt.id, installation: attempt.installation, proof: attempt.proof });
let notice = '';
export function takeAuthNotice() {
  const previous = notice;
  notice = '';
  return previous;
}

function activeAttempt() {
  const raw = sessionStorage.getItem(storageKey);
  if (!raw) return undefined;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { /* Discard a damaged login record and allow a new attempt. */ }
  const row = attemptSchema.safeParse(value);
  if (row.success && row.data.expiresAt > Date.now()) return row.data;
  sessionStorage.removeItem(storageKey);
}

function createClient() {
  const database = createStore(scope, 'auth');
  const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(scope);
  const events = new EventTarget();
  let memory: Access | undefined;
  channel?.addEventListener('message', () => {
    memory = undefined;
    events.dispatchEvent(new Event('change'));
  });

  function locked<T>(task: () => Promise<T>) {
    if (!navigator.locks) throw new Error('当前浏览器无法安全地协调会话续期。');
    return navigator.locks.request(scope, task);
  }

  async function readVault(): Promise<Vault> {
    const value = await get('installation', database);
    if (value !== undefined) {
      const saved = vaultSchema.parse(value);
      if (saved.credential && saved.credential.installation !== saved.installation) throw new RequestError('wrong_environment');
      return saved;
    }
    const vault = { installation: random(16), version: 0 };
    await set('installation', vault, database);
    return vault;
  }

  function broadcast() { channel?.postMessage('changed'); }

  async function saveGrant(vault: Vault, grant: Grant) {
    const { access, accessExpiresAt, ...credential } = grant;
    if (credential.installation !== vault.installation || accessExpiresAt > credential.refreshExpiresAt ||
        accessExpiresAt <= Date.now()) throw new RequestError('wrong_environment');
    try {
      await set('installation', { ...vault, credential } satisfies Vault, database);
    } catch (error) {
      await request('/v1/auth/logout', ok, { installation: vault.installation, refresh: credential.refresh }).catch(() => {});
      throw error;
    }
    memory = { access, accessExpiresAt, deviceId: grant.deviceId, refreshExpiresAt: grant.refreshExpiresAt };
    return access;
  }

  async function clear(vault: Vault) {
    memory = undefined;
    await set('installation', { installation: vault.installation, version: vault.version + 1 } satisfies Vault, database);
    broadcast();
  }

  async function obtainAccess(vault: Vault, force = false) {
    const credential = vault.credential;
    if (!credential) throw new RequestError('session_inactive');
    if (credential.refreshExpiresAt <= Date.now()) {
      await clear(vault);
      throw new RequestError('session_inactive');
    }
    // Another tab rotating the single-use refresh token does not invalidate
    // this tab's access token. Sign-out and new grants also clear it via the channel.
    if (!force && memory && memory.refreshExpiresAt === credential.refreshExpiresAt &&
        memory.deviceId === credential.deviceId &&
        memory.accessExpiresAt > Date.now() + 15_000) return memory.access;
    if (!navigator.onLine) throw new RequestError('auth_unavailable');
    // Retire the single-use credential under the Web Lock before sending it.
    // A lost response or a crashed tab must not lead to a later replay.
    const next = { installation: vault.installation, version: vault.version + 1 };
    await set('installation', next satisfies Vault, database);
    memory = undefined;
    try {
      const grant = await request('/v1/auth/refresh', grantSchema, {
        refresh: credential.refresh, installation: vault.installation,
      });
      if (grant.deviceId !== credential.deviceId) throw new RequestError('wrong_environment');
      return await saveGrant(next, grant);
    } catch {
      broadcast();
      throw new RequestError('session_inactive');
    }
  }

  function authorized<T>(run: (access: string) => Promise<T>, device?: string) {
    return locked(async () => {
      const vault = await readVault();
      if (device && vault.credential?.deviceId !== device) throw new RequestError('session_inactive');
      const access = await obtainAccess(vault);
      try { return await run(access); }
      catch (error) {
        if (!(error instanceof RequestError) || error.code !== 'session_inactive') throw error;
        return run(await obtainAccess(await readVault(), true));
      }
    });
  }

  function begin(mode: LoginMode, label: string) {
    return locked(async () => {
      const vault = await readVault();
      if (vault.credential) throw new Error('请先退出当前账号。');
      const preceding = activeAttempt();
      if (preceding) await request('/v1/auth/cancel', ok, attemptBody(preceding)).catch(() => {});
      sessionStorage.removeItem(storageKey);
      const proof = random(32);
      const started = await request('/v1/auth/start', z.strictObject({ attempt: id, authorizationUrl: z.string() }), {
        mode, label, installation: vault.installation, challenge: await challenge(proof),
      });
      const attempt = {
        id: started.attempt, installation: vault.installation, version: vault.version,
        mode, proof, expiresAt: Date.now() + loginLifetime, authorizationUrl: '',
      };
      try {
        attempt.authorizationUrl = authorizationUrl(started.authorizationUrl);
        sessionStorage.setItem(storageKey, JSON.stringify(attempt));
      } catch (error) {
        await request('/v1/auth/cancel', ok, attemptBody(attempt)).catch(() => {});
        throw error;
      }
      return attempt.authorizationUrl;
    });
  }

  function cancel() {
    return locked(async () => {
      const attempt = activeAttempt();
      sessionStorage.removeItem(storageKey);
      if (attempt) await request('/v1/auth/cancel', ok, attemptBody(attempt)).catch(() => {});
    });
  }

  function complete(completion: string, mode: LoginMode, idFromReturn?: string) {
    return locked(async () => {
      const attempt = activeAttempt();
      const vault = await readVault();
      if (!attempt || attempt.mode !== mode || (idFromReturn && attempt.id !== idFromReturn) ||
          attempt.installation !== vault.installation || attempt.version !== vault.version || vault.credential) {
        throw new RequestError('invalid_completion');
      }
      try {
        const grant = await request('/v1/auth/finish', grantSchema, { ...attemptBody(attempt), completion });
        await saveGrant(vault, grant);
        broadcast();
        sessionStorage.removeItem(storageKey);
      } catch (error) {
        if (mode === 'redirect') {
          sessionStorage.removeItem(storageKey);
          await request('/v1/auth/cancel', ok, attemptBody(attempt)).catch(() => {});
        }
        throw error;
      }
    });
  }

  async function fromRedirect(params: URLSearchParams) {
    const attempts = params.getAll('attempt'), completions = params.getAll('completion'), errors = params.getAll('error');
    const [attempt] = attempts, [completion] = completions, [error] = errors;
    const started = activeAttempt();
    if (params.size !== 3 || params.getAll('environment').length !== 1 || params.get('environment') !== config.environment ||
        attempts.length !== 1 || !idPattern.test(attempt) || (completions.length + errors.length !== 1) ||
        started?.id !== attempt || started?.mode !== 'redirect') {
      throw new RequestError('invalid_completion');
    }
    if (error) {
      await cancel();
      throw new RequestError(error);
    }
    if (!secretPattern.test(completion)) throw new RequestError('invalid_completion');
    await complete(completion, 'redirect', attempt);
  }

  async function session(): Promise<
    { status: 'signed-in'; devices: Device[] } | { status: 'signed-out' | 'expired' | 'offline' }
  > {
    const hasCredential = await locked(async () => !!(await readVault()).credential);
    if (!hasCredential) return { status: 'signed-out' };
    try {
      const result = await authorized(access => request('/v1/devices', z.strictObject({ devices: z.array(deviceSchema) }), undefined, access));
      return { status: 'signed-in', devices: result.devices };
    } catch (error) {
      if (error instanceof RequestError) {
        if (error.code === 'session_inactive') return { status: 'expired' };
        if (error.code === 'auth_unavailable') return { status: 'offline' };
      }
      throw error;
    }
  }

  function logout() {
    return locked(async () => {
      const vault = await readVault();
      sessionStorage.removeItem(storageKey);
      await clear(vault);
      if (!vault.credential) return true;
      try {
        await request('/v1/auth/logout', ok, { installation: vault.installation, refresh: vault.credential.refresh });
        return true;
      } catch { return false; }
    });
  }

  const exchangeHistory = testLogin ? (device: string, command?: HistoryCommand) => authorized(access =>
    request(historyPath, historyResponse, { protocol: 1, command }, access), device) : undefined;
  const exchangeLedger = testLogin ? (trip: TestTrip, device: string, command?: Command) => authorized(access =>
    request(ledgerPath(trip), ledgerResponse(trip), { protocol: 1, trip, command }, access), device) : undefined;
  const checklist = testLogin ? {
    async current() {
      return locked(async () => {
        const saved = (await readVault()).credential;
        return saved && saved.refreshExpiresAt > Date.now() ? saved.deviceId : undefined;
      });
    },
    exchange: (trip: Scope, device: string, operation?: Operation) => authorized(access =>
      request(operationsPath(trip), protocols[trip].response,
        { protocol: 1, trip: trip === 'demo-island' ? undefined : trip, operation }, access), device),
    subscribe: (trip: Scope, device: string, signal: AbortSignal, ledger = false) => authorized(async access => {
      if (!localIdentityEnabled()) throw new RequestError('wrong_environment');
      const path = ledger && trip !== 'demo-island' ? ledgerWatchPath(trip) : notificationsPath(trip);
      const response = await fetch(new URL(path, config.apiOrigin), {
        method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error', signal,
        referrerPolicy: 'no-referrer', body: JSON.stringify({ protocol: 1, trip: trip === 'demo-island' ? undefined : trip }),
        headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json', 'X-Trip-Environment': 'test' },
      });
      if (response.status === 401) throw new RequestError('session_inactive');
      if (!response.ok || !response.body || response.headers.get('content-type') !== 'text/event-stream') {
        throw new RequestError('auth_unavailable');
      }
      return response.body.getReader();
    }, device),
  } : undefined;

  return {
    exchangeHistory, exchangeLedger, checklist, events, begin, cancel, pendingPair: () => {
      const attempt = activeAttempt();
      return attempt?.mode === 'pair' ? authorizationUrl(attempt.authorizationUrl) : undefined;
    },
    pair: (code: string) => {
      if (!pairPattern.test(code)) throw new Error('请输入 8 位配对码。');
      return complete(code, 'pair');
    },
    fromRedirect, session, logout,
    revoke: (device: string) => authorized(access => request(`/v1/devices/${id.parse(device)}/revoke`, ok, {}, access)),
  };
}
let singleton: ReturnType<typeof createClient> | undefined;
export function localIdentity() {
  if (!localIdentityEnabled()) return undefined;
  return singleton ??= createClient();
}

export async function handleIdentityReturn(params: URLSearchParams) {
  const client = localIdentity();
  if (!client) return false;
  try {
    await client.fromRedirect(params);
    notice = '已授权此设备。';
  } catch (error) {
    notice = error instanceof Error ? error.message : '登录未完成，请重新开始。';
  }
  return true;
}
