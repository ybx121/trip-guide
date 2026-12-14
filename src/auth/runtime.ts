import { mockMode, mockOrigin } from './config';
import { returnPrefix } from './protocol';

export const authSandbox = import.meta.env.MODE === mockMode;
export const localIdentityEnabled = () => import.meta.env.DEV && authSandbox &&
  window.isSecureContext && location.origin === mockOrigin;

export function takeIdentityReturn() {
  if (!location.hash.startsWith(returnPrefix)) return undefined;
  const params = new URLSearchParams(location.hash.slice(returnPrefix.length));
  history.replaceState(history.state, '', location.pathname + '#/');
  return params;
}
