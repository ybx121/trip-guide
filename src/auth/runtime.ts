import { mockMode, mockOrigin } from './config';
import { testOrigin, testReturn } from './test-site';
import { returnPrefix } from './protocol';

const mode = import.meta.env.MODE;
declare const __TRIP_GUIDE_CANDIDATE_ORIGIN__: string;
const candidate = mode === 'web-test-candidate';
export const mockPreview = import.meta.env.DEV && mode === mockMode;
export const testLogin = import.meta.env.PROD && mode === 'web-test-auth';
export const testSite = mode === 'web-test-auth' || mode === 'web-test' || candidate;
export const authSandbox = mockPreview || testSite;
export const identityBuild = mockPreview || testLogin;
export const environmentLabel = testSite ? '测试环境 · 仅用合成资料' : '测试环境 · 模拟数据';

export function testLocationValid() {
  const origin = candidate ? __TRIP_GUIDE_CANDIDATE_ORIGIN__ : testOrigin;
  const entry = candidate ? origin + '/trip-guide/' : testReturn;
  return window.isSecureContext && location.origin === origin && location.origin + location.pathname === entry;
}

export const localIdentityEnabled = () => testLogin ? testLocationValid() :
  mockPreview && window.isSecureContext && location.origin === mockOrigin;

export function takeIdentityReturn() {
  if (!location.hash.startsWith(returnPrefix)) return undefined;
  const params = new URLSearchParams(location.hash.slice(returnPrefix.length));
  history.replaceState(history.state, '', location.pathname + '#/');
  return params;
}
