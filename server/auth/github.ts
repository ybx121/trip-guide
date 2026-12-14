import { createHash, randomBytes } from 'node:crypto';
import { githubAuthorizeUrl, mockAuthorizePath, validateAuthConfig, type AuthConfig } from '../../src/auth/config';

export const digest = (value: string) => createHash('sha256').update(value).digest('base64url');
export const random = (bytes = 32) => randomBytes(bytes).toString('base64url');

export interface GitHubProvider {
  identity(code: string, verifier: string): Promise<number>;
}

export function authorizationUrl(config: AuthConfig, state: string, challenge: string) {
  const url = new URL(config.environment === 'mock' ? config.apiOrigin + mockAuthorizePath : githubAuthorizeUrl);
  url.search = new URLSearchParams({
    client_id: config.clientId, redirect_uri: config.redirectUri, state, code_challenge: challenge,
    code_challenge_method: 'S256', response_type: 'code',
  }).toString();
  return url;
}

// Kept in the server tree. The only running server in this phase uses the simulator.
export function githubProvider(input: AuthConfig, clientSecret: string, {
  request = fetch, approvedTestOrigin,
}: { request?: typeof fetch; approvedTestOrigin?: string } = {}): GitHubProvider {
  const config = validateAuthConfig(input, approvedTestOrigin);
  if (config.environment === 'mock' || !clientSecret.trim()) throw new Error('GitHub OAuth 配置不完整');
  return {
    async identity(code, verifier) {
      const response = await request('https://github.com/login/oauth/access_token', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: config.clientId, client_secret: clientSecret, code,
          code_verifier: verifier, redirect_uri: config.redirectUri,
        }),
      });
      if (!response.ok) throw new Error('GitHub 授权码交换失败');
      const token: { access_token?: string; token_type?: string; scope?: string; error?: string } = await response.json();
      if (token.error || typeof token.access_token !== 'string' || !token.access_token ||
          token.token_type?.toLowerCase() !== 'bearer' || token.scope?.trim()) {
        throw new Error('GitHub 授权响应不符合公开身份要求');
      }
      const user = await request('https://api.github.com/user', {
        headers: {
          Authorization: 'Bearer ' + token.access_token, Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2026-03-10', 'User-Agent': 'Trip-Guide',
        },
        redirect: 'error', signal: AbortSignal.timeout(10_000),
      });
      if (!user.ok) throw new Error('GitHub 账号读取失败');
      const { id } = await user.json();
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error('GitHub 账号标识无效');
      return id;
    },
  };
}
