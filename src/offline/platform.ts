export const appScope = () => new URL(import.meta.env.BASE_URL, window.location.origin);
export const workerUrl = () => new URL('sw.js', appScope()).href;
export const offlineSupported = () =>
  !import.meta.env.DEV && window.isSecureContext && 'serviceWorker' in navigator && 'caches' in window;
export const appleStandalone = () => (navigator as Navigator & { standalone?: boolean }).standalone === true;

export function appController() {
  const controller = navigator.serviceWorker?.controller;
  return controller?.scriptURL === workerUrl() ? controller : null;
}

export function installRequiredForLocalWrites() {
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = appleStandalone() || window.matchMedia('(display-mode: standalone)').matches;
  return !import.meta.env.DEV && ios && !standalone;
}

export const offlineEvents = new EventTarget();
let registrationError = false;
export const offlineRegistrationFailed = () => registrationError;
export function reportOfflineRegistration(failed = false) {
  registrationError = failed;
  offlineEvents.dispatchEvent(new Event('change'));
}
