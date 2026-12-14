export const mockOrigin = 'http://127.0.0.1:5174';
export const mockMode = 'auth-mock';
export const authCallbackPath = '/v1/auth/github/callback';
export const mockAuthorizePath = '/mock/github/authorize';
export const githubAuthorizeUrl = 'https://github.com/login/oauth/authorize';

const productionOrigin = 'https://ybx121.github.io';
export const ownerId = 148679092;
const registered = {
  production: { clientId: 'Ov23lifx4rjET9lYROpS', apiOrigin: 'https://trip-guide-sync.ybx121.workers.dev' },
  test: { clientId: 'Ov23liJ8yRbTCiWHii0w', apiOrigin: 'https://trip-guide-sync-test.ybx121.workers.dev' },
  mock: { clientId: 'trip-guide-local-mock', apiOrigin: mockOrigin },
} as const;

export type AuthEnvironment = keyof typeof registered;
export type AuthConfig = {
  environment: AuthEnvironment;
  appOrigin: string;
  appReturnUrl: string;
  apiOrigin: string;
  clientId: string;
  redirectUri: string;
  owner: number;
};

export const mockConfig: AuthConfig = Object.freeze({
  environment: 'mock',
  appOrigin: mockOrigin,
  appReturnUrl: mockOrigin + '/',
  apiOrigin: mockOrigin,
  clientId: registered.mock.clientId,
  redirectUri: mockOrigin + authCallbackPath,
  owner: ownerId,
});

export function validateAuthConfig(config: AuthConfig, approvedTestOrigin?: string) {
  const { environment } = config;
  const registration = Object.hasOwn(registered, environment) ? registered[environment] : undefined;
  const app = new URL(config.appOrigin);
  const expectedOrigin = environment === 'mock' ? mockOrigin : environment === 'production' ? productionOrigin : approvedTestOrigin;
  if (!registration || app.origin !== config.appOrigin || app.origin !== expectedOrigin ||
      (environment !== 'mock' && app.protocol !== 'https:') ||
      (environment === 'test' && (app.origin === productionOrigin ||
        Object.values(registered).some(entry => entry.apiOrigin === app.origin))) ||
      registration.apiOrigin !== config.apiOrigin || registration.clientId !== config.clientId ||
      config.redirectUri !== registration.apiOrigin + authCallbackPath || config.owner !== ownerId ||
      config.appReturnUrl !== app.origin + (environment === 'mock' ? '/' : '/trip-guide/')) {
    throw new Error('身份验证环境配置不匹配');
  }
  return Object.freeze({ ...config });
}
