import { mockMode, mockOrigin } from './config';
import { testOrigin, testReturn } from './test-site';
import { returnPrefix } from './protocol';

const mode = import.meta.env.MODE;
export const mockPreview = import.meta.env.DEV && mode === mockMode;
export const testLogin = import.meta.env.PROD && mode === 'web-test-auth';
export const testSite = mode === 'web-test-auth' || mode === 'web-test';
export const authSandbox = mockPreview || testSite;
export const identityBuild = mockPreview || testLogin;
export const environmentLabel = testSite ? '测试环境 · 仅用合成资料' : '测试环境 · 模拟数据';

export function testLocationValid() {
  return window.isSecureContext && location.origin === testOrigin &&
    location.origin + location.pathname === testReturn;
}

export const localIdentityEnabled = () => testLogin ? testLocationValid() :
  mockPreview && window.isSecureContext && location.origin === mockOrigin;

export function takeIdentityReturn() {
  if (!location.hash.startsWith(returnPrefix)) return undefined;
  const params = new URLSearchParams(location.hash.slice(returnPrefix.length));
  history.replaceState(history.state, '', location.pathname + '#/');
  return params;
}
