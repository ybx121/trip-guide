import type { AuthConfig } from './config';

// Public, pinned addresses. No environment variables or query string overrides.
export const testOrigin = 'https://trip-guide-web-test.ybx121.workers.dev';
export const testReturn = testOrigin + '/trip-guide/';
export const testApi = 'https://trip-guide-sync-test.ybx121.workers.dev';
export const testConfig = /* @__PURE__ */ Object.freeze({
  environment: 'test', appOrigin: testOrigin, appReturnUrl: testReturn,
  apiOrigin: testApi, redirectUri: testApi + '/v1/auth/github/callback',
  clientId: 'Ov23liJ8yRbTCiWHii0w', owner: 148679092,
} satisfies AuthConfig);
