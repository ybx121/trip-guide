import type { AuthEnvironment } from './config';

export const loginLifetime = 5 * 60_000;
export const completionLifetime = 60_000;
export const accessLifetime = 5 * 60_000;
export const refreshLifetime = 30 * 24 * 60 * 60_000;
export const secretPattern = /^[A-Za-z0-9_-]{43}$/;
export const idPattern = /^[A-Za-z0-9_-]{22}$/;
export const pairPattern = /^\d{8}$/;
export const returnPrefix = '#auth-return?';
export type LoginMode = 'redirect' | 'pair';

export type StartLogin = {
  installation: string;
  challenge: string;
  label: string;
  mode: LoginMode;
};
export type StartedLogin = { attempt: string; authorizationUrl: string };
export type CompleteLogin = { attempt: string; installation: string; proof: string; completion: string };
export type Grant = {
  environment: AuthEnvironment;
  owner: number;
  installation: string;
  deviceId: string;
  access: string;
  accessExpiresAt: number;
  refresh: string;
  refreshExpiresAt: number;
};
export type Device = {
  id: string; label: string; createdAt: number; lastSeenAt: number;
  status: 'active' | 'expired' | 'revoked'; current: boolean;
};
