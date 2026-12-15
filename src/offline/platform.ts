import type { Failure } from './fetch';
import type { CoreStep, ResourceManifest } from './resources';

export const appScope = () => new URL(import.meta.env.BASE_URL, window.location.origin);
export const workerUrl = () => new URL('sw.js', appScope()).href;
export const offlineSupported = () => !import.meta.env.DEV && window.isSecureContext &&
  'serviceWorker' in navigator && 'caches' in window;
export const appleStandalone = () => (navigator as Navigator & { standalone?: boolean }).standalone === true;
export const installedApp = () => appleStandalone() || window.matchMedia('(display-mode: standalone)').matches;

export function appController() {
  const controller = navigator.serviceWorker?.controller;
  return controller?.scriptURL === workerUrl() ? controller : null;
}

export function installRequiredForLocalWrites() {
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return !import.meta.env.DEV && ios && !installedApp();
}

export type WorkerStatus = {
  manifest: ResourceManifest;
  missing: number;
  extras: number;
  extrasFailure?: Failure;
  completed: number;
  total: number;
  installFailure?: Failure;
  recent?: CoreStep;
  unavailable?: boolean;
};

export type OfflineStatus = {
  phase: 'registering' | 'installing' | 'waiting' | 'activating' | 'unclaimed' | 'ready' | 'failed' | 'previous';
  elapsed: number;
  stages: Partial<Record<OfflineStatus['phase'], number>>;
  worker?: WorkerStatus;
  build?: string;
  progress?: { completed: number; total: number; recent?: CoreStep; failure?: Failure };
  registration?: { installing?: ServiceWorkerState; waiting?: ServiceWorkerState; active?: ServiceWorkerState; controlled: boolean };
  failure?: Failure;
  reopen?: boolean;
};

export const offlineEvents = new EventTarget();
let status: OfflineStatus = { phase: 'registering', elapsed: 0, stages: {} };
export const offlineStatus = () => status;
export function reportOfflineStatus(value: OfflineStatus) {
  status = value;
  offlineEvents.dispatchEvent(new Event('service'));
}
export const requestOfflineAction = (action: 'check' | 'retry' | 'reopen') =>
  offlineEvents.dispatchEvent(new Event(action));
export const currentResourceManifest = () => status.phase === 'ready' ? status.worker?.manifest : undefined;

export function matchesPage(manifest: ResourceManifest) {
  const entry = new URL(manifest.entry, appScope()).href;
  return Array.from(document.querySelectorAll<HTMLScriptElement>('script[type=module][src]')).some(script => script.src === entry);
}

export function offlineUnsupportedReason() {
  if (import.meta.env.DEV) return '开发预览未启用离线服务，可用生产预览检查。';
  if (!window.isSecureContext) return '离线服务需要 HTTPS 或本机生产预览。';
  if (!('serviceWorker' in navigator)) return '当前浏览器未提供离线服务。';
  if (!('caches' in window)) return '当前浏览器未提供离线缓存。';
  return '';
}

export function readWorkerStatus(worker: ServiceWorker): Promise<WorkerStatus | undefined> {
  return new Promise(resolve => {
    const channel = new MessageChannel();
    const done = (value?: WorkerStatus) => {
      window.clearTimeout(timeout);
      channel.port1.close();
      resolve(value);
    };
    const timeout = window.setTimeout(() => done(), 2500);
    channel.port1.onmessage = event => done(event.data?.manifest ? event.data : undefined);
    try { worker.postMessage({ type: 'OFFLINE_STATUS' }, [channel.port2]); }
    catch { done(); }
  });
}
