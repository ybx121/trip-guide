import { randomInt, timingSafeEqual } from 'node:crypto';
import { validateAuthConfig, type AuthConfig } from '../../src/auth/config';
import {
  accessLifetime, completionLifetime, loginLifetime, pairPattern, refreshLifetime,
  type CompleteLogin, type Device, type Grant, type StartLogin,
} from '../../src/auth/protocol';
import { authorizationUrl, digest, random, type GitHubProvider } from './github';

export class AuthError extends Error {
  constructor(readonly code: string, readonly status = 400) { super(code); }
}

type Attempt = StartLogin & {
  id: string; stateHash: string; verifier: string; expiresAt: number;
  stage: 'waiting' | 'exchanging' | 'approved'; completionHash?: string; failures: number;
};
type Session = {
  installation: string; id: string; label: string; createdAt: number; lastSeenAt: number;
  generation: string; expiresAt: number; revoked: boolean;
};
type Ticket = { deviceId: string; generation: string; expiresAt: number; used?: true };

const equalHash = (a: string, b: string) => timingSafeEqual(Buffer.from(a), Buffer.from(b));
const assert = (condition: unknown, code: string, status?: number) => {
  if (!condition) throw new AuthError(code, status);
};

export function createAuthService(input: AuthConfig, provider: GitHubProvider, {
  now = Date.now, approvedTestOrigin,
}: { now?: () => number; approvedTestOrigin?: string } = {}) {
  const config = validateAuthConfig(input, approvedTestOrigin);
  const attempts = new Map<string, Attempt>();
  const states = new Map<string, string>();
  const sessions = new Map<string, Session>();
  const accessTickets = new Map<string, Ticket>();
  const renewals = new Map<string, Ticket>();
  const starts: { installation: string; time: number }[] = [];

  function erase(attempt: Attempt) {
    states.delete(attempt.stateHash);
    attempts.delete(attempt.id);
    attempt.verifier = '';
    attempt.completionHash = undefined;
  }

  function prune() {
    const time = now();
    for (const attempt of attempts.values()) if (attempt.expiresAt <= time) erase(attempt);
    for (const store of [accessTickets, renewals]) {
      for (const [key, ticket] of store) if (ticket.expiresAt <= time) store.delete(key);
    }
    for (const [id, session] of sessions) if (session.expiresAt + refreshLifetime <= time) sessions.delete(id);
  }

  function start(data: StartLogin) {
    prune();
    const time = now();
    while (starts.length && starts[0].time <= time - 60_000) starts.shift();
    assert(starts.length < 60 && starts.filter(entry => entry.installation === data.installation).length < 8,
      'too_many_attempts', 429);
    assert(attempts.size < 256 && [...attempts.values()].filter(item => item.installation === data.installation).length < 4,
      'too_many_attempts', 429);
    const state = random();
    const attempt: Attempt = {
      ...data, id: random(16), stateHash: digest(state), verifier: random(),
      expiresAt: now() + loginLifetime, stage: 'waiting', failures: 0,
    };
    const url = authorizationUrl(config, state, digest(attempt.verifier));
    attempts.set(attempt.id, attempt);
    states.set(attempt.stateHash, attempt.id);
    starts.push({ installation: data.installation, time });
    return { attempt: attempt.id, authorizationUrl: url.href };
  }

  function byState(state: string) {
    const attempt = attempts.get(states.get(digest(state)) ?? '');
    return attempt?.stage === 'waiting' && attempt.expiresAt > now() ? attempt : undefined;
  }

  async function callback(state: string, code?: string) {
    const attempt = byState(state);
    if (!attempt) throw new AuthError('invalid_state');
    // Claim before exchanging the code, including while the provider request is in flight.
    states.delete(attempt.stateHash);
    attempt.stage = 'exchanging';
    const verifier = attempt.verifier;
    attempt.verifier = '';
    try {
      if (!code) throw new AuthError('cancelled');
      const owner = await provider.identity(code, verifier);
      assert(attempts.get(attempt.id) === attempt && attempt.expiresAt > now(), 'attempt_expired');
      assert(owner === config.owner, 'wrong_account', 403);
      const completion = attempt.mode === 'pair' ? String(randomInt(100_000_000)).padStart(8, '0') : random();
      attempt.stage = 'approved';
      attempt.expiresAt = now() + completionLifetime;
      attempt.completionHash = digest(completion);
      return { attempt: attempt.id, mode: attempt.mode, completion };
    } catch (error) {
      erase(attempt);
      return { attempt: attempt.id, mode: attempt.mode,
        error: error instanceof AuthError ? error.code : 'exchange_failed' };
    }
  }

  function matches(attempt: Attempt | undefined, data: Pick<CompleteLogin, 'installation' | 'proof'>): attempt is Attempt {
    return !!attempt && attempt.expiresAt > now() && attempt.installation === data.installation &&
      equalHash(attempt.challenge, digest(data.proof));
  }

  function cancel(id: string, data: Pick<CompleteLogin, 'installation' | 'proof'>) {
    const attempt = attempts.get(id);
    if (matches(attempt, data)) erase(attempt);
  }

  function issue(session: Session): Grant {
    const time = now();
    const access = random(), refresh = random();
    const accessExpiresAt = Math.min(time + accessLifetime, session.expiresAt);
    const ticket = { deviceId: session.id, generation: session.generation, expiresAt: session.expiresAt };
    accessTickets.set(digest(access), { ...ticket, expiresAt: accessExpiresAt });
    renewals.set(digest(refresh), ticket);
    session.lastSeenAt = time;
    return {
      environment: config.environment, owner: config.owner, installation: session.installation,
      deviceId: session.id, access, accessExpiresAt, refresh, refreshExpiresAt: session.expiresAt,
    };
  }

  function finish(data: CompleteLogin) {
    prune();
    const attempt = attempts.get(data.attempt);
    if (!matches(attempt, data) || attempt.stage !== 'approved' || !attempt.completionHash) {
      throw new AuthError('invalid_completion', 401);
    }
    const valid = equalHash(attempt.completionHash, digest(data.completion));
    if (!valid || (attempt.mode === 'pair' && !pairPattern.test(data.completion))) {
      if (++attempt.failures >= 5) erase(attempt);
      throw new AuthError('invalid_completion', 401);
    }
    erase(attempt);
    const old = [...sessions.values()].find(session => session.installation === data.installation);
    assert(old || sessions.size < 256, 'too_many_devices', 429);
    const time = now();
    const session: Session = {
      id: old?.id ?? random(16), installation: data.installation, label: attempt.label,
      createdAt: time, lastSeenAt: time, expiresAt: time + refreshLifetime, generation: random(16), revoked: false,
    };
    sessions.set(session.id, session);
    return issue(session);
  }

  function current(ticket: Ticket | undefined) {
    const session = ticket && sessions.get(ticket.deviceId);
    if (!session || session.revoked || session.generation !== ticket.generation ||
        session.expiresAt <= now() || ticket.expiresAt <= now()) throw new AuthError('session_inactive', 401);
    return session;
  }

  function renewal(token: string, installation: string) {
    const ticket = renewals.get(digest(token));
    const session = current(ticket);
    if (session.installation !== installation) throw new AuthError('session_inactive', 401);
    return { ticket: ticket!, session };
  }

  function refresh(token: string, installation: string) {
    prune();
    const { ticket, session } = renewal(token, installation);
    if (ticket.used) {
      session.revoked = true;
      throw new AuthError('session_inactive', 401);
    }
    ticket.used = true;
    return issue(session);
  }

  function logout(token: string, installation: string) {
    const { session } = renewal(token, installation);
    session.revoked = true;
  }

  function access(token: string) {
    const session = current(accessTickets.get(digest(token)));
    session.lastSeenAt = now();
    return session;
  }

  function devices(token: string): Device[] {
    const caller = access(token);
    return [...sessions.values()].map(session => ({
      id: session.id, label: session.label, createdAt: session.createdAt, lastSeenAt: session.lastSeenAt,
      current: session.id === caller.id,
      status: session.revoked ? 'revoked' : session.expiresAt <= now() ? 'expired' : 'active',
    }));
  }

  function revoke(token: string, id: string) {
    const caller = access(token);
    const target = sessions.get(id);
    if (!target) throw new AuthError('device_missing', 404);
    if (target.id === caller.id) throw new AuthError('use_logout', 409);
    target.revoked = true;
  }

  function mockChallenge(state: string) {
    const attempt = config.environment === 'mock' ? byState(state) : undefined;
    return attempt && digest(attempt.verifier);
  }

  return { start, mockChallenge, callback, cancel, finish, refresh, logout, devices, revoke };
}
