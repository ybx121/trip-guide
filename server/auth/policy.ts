import { randomInt } from 'node:crypto';
import { random, type GitHubProvider } from './github';
import type { LoginMode } from '../../src/auth/protocol';

export class AuthError extends Error {
  constructor(readonly code: string, readonly status = 400) { super(code); }
}

export async function verifyOwner(provider: GitHubProvider, owner: number, verifier: string, mode: LoginMode, code?: string) {
  if (!code) throw new AuthError('cancelled');
  if (await provider.identity(code, verifier) !== owner) throw new AuthError('wrong_account', 403);
  return mode === 'pair' ? String(randomInt(100_000_000)).padStart(8, '0') : random();
}
