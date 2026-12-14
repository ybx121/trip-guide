import type { D1Database } from '@cloudflare/workers-types';
import { Buffer } from 'node:buffer';
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import type { AuthConfig } from '../../src/auth/config';
import {
  accessLifetime, completionLifetime, loginLifetime, refreshLifetime,
  type CompleteLogin, type Device, type Grant, type LoginMode, type StartLogin,
} from '../../src/auth/protocol';
import { authorizationUrl, digest, random, type GitHubProvider } from './github';
import { AuthError, verifyOwner } from './policy';
import type { AuthHandlers } from './routes';

type Claim = { id: string; mode: LoginMode; verifier: string };
type Issued = { id: string; expires: number };
const inactive = () => new AuthError('session_inactive', 401);

// A verifier has to be recovered on another instance. State, completion
// credentials and session tokens never need to be recovered from storage.
function protection(root: string) {
  const key = (purpose: string) => createHmac('sha256', root).update('trip-guide/test/v1/' + purpose).digest();
  const encryption = key('pkce');
  const mac = key('completion');
  return {
    seal(id: string, verifier: string) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', encryption, iv);
      cipher.setAAD(Buffer.from(id));
      const data = Buffer.concat([cipher.update(verifier, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
    },
    open(id: string, sealed: string) {
      const bytes = Buffer.from(sealed, 'base64url');
      const cipher = createDecipheriv('aes-256-gcm', encryption, bytes.subarray(0, 12));
      cipher.setAAD(Buffer.from(id));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
    },
    completion(id: string, value: string) {
      return createHmac('sha256', mac).update(id + '/' + value).digest('base64url');
    },
  };
}

export async function d1Auth(db: D1Database, config: AuthConfig, provider: GitHubProvider,
  rootKey: string, now = Date.now): Promise<AuthHandlers> {
  const context = await db.prepare('SELECT * FROM auth_context WHERE singleton = 1').first();
  if (!context || context.environment !== config.environment || context.client_id !== config.clientId ||
      context.owner_id !== config.owner || context.schema_version !== 1 || config.environment !== 'test') {
    throw new AuthError('wrong_environment', 503);
  }
  const protect = protection(rootKey);
  const sql = (query: string, ...values: (number | string)[]) => db.prepare(query).bind(...values);

  async function start(data: StartLogin) {
    const time = now();
    const id = random(16), state = random(), verifier = random();
    const { installation, label, challenge, mode } = data;
    const results = await db.batch([
      sql('DELETE FROM auth_starts WHERE started <= ?', time - 60_000),
      sql('DELETE FROM login_attempts WHERE expires <= ?', time),
      sql('DELETE FROM auth_sessions WHERE expires <= ?', time - refreshLifetime),
      sql('DELETE FROM auth_access WHERE expires <= ?', time),
      sql('DELETE FROM spent_refresh WHERE expires <= ?', time),
      sql(`INSERT INTO auth_starts SELECT ?, ?, ?
        WHERE (SELECT count(*) FROM auth_starts) < 60
          AND (SELECT count(*) FROM auth_starts WHERE installation = ?) < 8
          AND (SELECT count(*) FROM login_attempts) < 256
          AND (SELECT count(*) FROM login_attempts WHERE installation = ?) < 4`,
        id, installation, time, installation, installation),
      sql(`INSERT INTO login_attempts (id, installation, label, mode, challenge, state_hash, verifier, stage, expires)
        SELECT id, installation, ?, ?, ?, ?, ?, 'waiting', ? FROM auth_starts WHERE id = ?`,
        label, mode, challenge, digest(state), protect.seal(id, verifier), time + loginLifetime, id),
    ]);
    if (!results.at(-1)?.meta.changes) throw new AuthError('too_many_attempts', 429);
    return { attempt: id, authorizationUrl: authorizationUrl(config, state, digest(verifier)).href };
  }

  async function callback(state: string, code?: string) {
    // This UPDATE commits before any network I/O. Never retry an ambiguous exchange.
    const claim = await sql(`UPDATE login_attempts SET stage = 'exchanging'
      WHERE state_hash = ? AND stage = 'waiting' AND expires > ? RETURNING id, mode, verifier`,
      digest(state), now()).first<Claim>();
    if (!claim) throw new AuthError('invalid_state');
    const { id, mode } = claim;
    try {
      const verifier = protect.open(id, claim.verifier);
      const completion = await verifyOwner(provider, config.owner, verifier, mode, code);
      const time = now();
      const saved = await sql(`UPDATE login_attempts SET stage = 'approved', verifier = NULL,
        completion_hash = ?, expires = ? WHERE id = ? AND stage = 'exchanging' AND expires > ?`,
        protect.completion(id, completion), time + completionLifetime, id, time).run();
      if (!saved.meta.changes) throw new AuthError('attempt_expired');
      return { attempt: id, mode, completion };
    } catch (error) {
      await sql("DELETE FROM login_attempts WHERE id = ? AND stage = 'exchanging'", id).run();
      return { attempt: id, mode, error: error instanceof AuthError ? error.code : 'exchange_failed' };
    }
  }

  async function cancel(id: string, data: Pick<CompleteLogin, 'proof' | 'installation'>) {
    await sql('DELETE FROM login_attempts WHERE id = ? AND installation = ? AND challenge = ?',
      id, data.installation, digest(data.proof)).run();
  }

  // Only the winning INSERT/UPDATE knows the fresh refresh hash. This guard
  // prevents a zero-row conditional write from issuing any access tickets.
  function issue(access: string, refresh: string, time: number) {
    return sql(`INSERT INTO auth_access SELECT ?, generation, min(expires, ?)
      FROM auth_sessions WHERE refresh_hash = ? AND revoked = 0 AND expires > ?`,
      digest(access), time + accessLifetime, digest(refresh), time);
  }

  function grant(session: Issued, installation: string, access: string, refresh: string, time: number): Grant {
    return {
      environment: config.environment, owner: config.owner, installation, deviceId: session.id,
      access, refresh, accessExpiresAt: Math.min(session.expires, time + accessLifetime), refreshExpiresAt: session.expires,
    };
  }

  async function finish(data: CompleteLogin) {
    const time = now();
    const { attempt, installation } = data;
    const access = random(), refresh = random();
    const match = [attempt, installation, digest(data.proof), time];
    const completion = protect.completion(attempt, data.completion);
    const eligible = "id = ? AND installation = ? AND challenge = ? AND expires > ? AND stage = 'approved' AND failures < 5";
    const [, , sessions, , consumed] = await db.batch<Issued>([
      sql(`UPDATE login_attempts SET failures = failures + 1 WHERE ${eligible} AND completion_hash <> ?`,
        ...match, completion),
      sql('DELETE FROM login_attempts WHERE id = ? AND failures >= 5', attempt),
      sql(`INSERT INTO auth_sessions (id, generation, installation, label, created, last_seen, expires, refresh_hash)
        SELECT ?, ?, installation, label, ?, ?, ?, ? FROM login_attempts
        WHERE ${eligible} AND completion_hash = ? AND
          ((SELECT count(*) FROM auth_sessions) < 256 OR EXISTS(SELECT 1 FROM auth_sessions WHERE installation = ?))
        ON CONFLICT(installation) DO UPDATE SET generation = excluded.generation, label = excluded.label,
          created = excluded.created, last_seen = excluded.last_seen, expires = excluded.expires,
          refresh_hash = excluded.refresh_hash, revoked = 0
        RETURNING id, expires`,
        random(16), random(16), time, time, time + refreshLifetime, digest(refresh), ...match, completion, installation),
      issue(access, refresh, time),
      sql(`DELETE FROM login_attempts WHERE ${eligible} AND completion_hash = ?`, ...match, completion),
    ]);
    const session = sessions.results[0];
    if (!session && consumed.meta.changes) throw new AuthError('too_many_devices', 429);
    if (!session) throw new AuthError('invalid_completion', 401);
    return grant(session, installation, access, refresh, time);
  }

  async function refresh(token: string, installation: string) {
    const time = now();
    const access = random(), next = random();
    const hash = digest(token);
    const active = 'refresh_hash = ? AND installation = ? AND revoked = 0 AND expires > ?';
    const values = [hash, installation, time];
    // Reuse revokes only the matching generation. New logins have a different
    // generation, even when the same device label and installation are reused.
    const [, , , , sessions] = await db.batch<Issued>([
      sql('DELETE FROM auth_access WHERE expires <= ?', time),
      sql('DELETE FROM spent_refresh WHERE expires <= ?', time),
      sql(`UPDATE auth_sessions SET revoked = 1 WHERE installation = ?
        AND generation = (SELECT generation FROM spent_refresh WHERE hash = ?)`, installation, hash),
      sql(`INSERT INTO spent_refresh SELECT refresh_hash, generation, expires FROM auth_sessions WHERE ${active}`, ...values),
      sql(`UPDATE auth_sessions SET refresh_hash = ?, last_seen = ? WHERE ${active} RETURNING id, expires`,
        digest(next), time, ...values),
      issue(access, next, time),
    ]);
    const session = sessions.results[0];
    if (!session) throw inactive();
    return grant(session, installation, access, next, time);
  }

  async function logout(token: string, installation: string) {
    const hash = digest(token);
    await sql(`UPDATE auth_sessions SET revoked = 1 WHERE installation = ?
      AND (refresh_hash = ? OR generation = (SELECT generation FROM spent_refresh WHERE hash = ?))`,
      installation, hash, hash).run();
  }

  const caller = `SELECT s.id FROM auth_sessions s JOIN auth_access a ON a.generation = s.generation
    WHERE a.hash = ? AND a.expires > ? AND s.expires > ? AND s.revoked = 0`;

  async function devices(token: string): Promise<Device[]> {
    const time = now(), values = [digest(token), time, time];
    const [, list] = await db.batch<Device & { is_current: number }>([
      sql(`UPDATE auth_sessions SET last_seen = ? WHERE id = (${caller})`, time, ...values),
      sql(`SELECT id, label, created AS createdAt, last_seen AS lastSeenAt, id = (${caller}) AS is_current,
        CASE WHEN revoked THEN 'revoked' WHEN expires <= ? THEN 'expired' ELSE 'active' END AS status
        FROM auth_sessions WHERE EXISTS (${caller}) ORDER BY created, id`, ...values, time, ...values),
    ]);
    if (!list.results.length) throw inactive();
    return list.results.map(({ is_current, ...row }) => ({ ...row, current: !!is_current }));
  }

  async function revoke(token: string, target: string) {
    const time = now(), values = [digest(token), time, time];
    const [who, revoked] = await db.batch<{ id: string }>([
      sql(caller, ...values),
      sql(`UPDATE auth_sessions SET revoked = 1 WHERE id = ? AND id <> (${caller})`, target, ...values),
    ]);
    if (!who.results.length) throw inactive();
    if (who.results[0].id === target) throw new AuthError('use_logout', 409);
    if (!revoked.meta.changes) throw new AuthError('device_missing', 404);
  }

  return { start, callback, cancel, finish, refresh, logout, devices, revoke };
}
