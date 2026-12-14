import type { AuthConfig } from './config';
import { secretPattern } from './protocol';

// Revalidate the stored URL as well as the response to /start before navigating.
export function checkedAuthorizationUrl(raw: string, endpoint: string, config: AuthConfig) {
  const url = new URL(raw);
  const query = url.searchParams;
  const names = ['client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'response_type'];
  if (url.origin + url.pathname !== endpoint || url.username || url.password || url.hash ||
      query.size !== names.length || names.some(key => query.getAll(key).length !== 1) ||
      query.get('client_id') !== config.clientId || query.get('redirect_uri') !== config.redirectUri ||
      query.get('response_type') !== 'code' || query.get('code_challenge_method') !== 'S256' ||
      !secretPattern.test(query.get('state')!) || !secretPattern.test(query.get('code_challenge')!)) {
    throw new Error('授权地址与当前环境不匹配。');
  }
  return url.href;
}
