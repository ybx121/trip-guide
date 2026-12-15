import { downloadHeader, validType, type Resource } from './resources';

export type Failure = 'offline' | 'timeout' | 'network' | 'temporary' | 'version' | 'type' | 'quota' | 'storage';
export const failureLabels: Record<Failure, string> = {
  offline: '等待联网', timeout: '请求超时', network: '请求失败，具体环节待查', temporary: '服务暂不可用',
  version: '资源版本异常', type: '文件类型异常', quota: '存储空间不足', storage: '暂时无法读写离线缓存',
};

export class OfflineFailure extends Error {
  constructor(readonly reason: Failure, readonly retryAfter = 0) { super(failureLabels[reason]); }
}

export function failureOf(error: unknown): Failure {
  if (error instanceof OfflineFailure) return error.reason;
  return error instanceof DOMException && error.name === 'QuotaExceededError' ? 'quota' : 'storage';
}

export async function withTimeout<T>(ms: number, operation: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ms);
  try { return await operation(controller.signal); }
  catch (error) {
    if (controller.signal.aborted) throw new OfflineFailure('timeout');
    throw error;
  } finally { clearTimeout(timeout); }
}

export async function validateResource(url: URL, item: Resource, response: Response) {
  if (!validType(url, item, response)) throw new OfflineFailure('type');
  if (!item.sha256 && item.bytes === undefined) return;
  const bytes = await response.clone().arrayBuffer();
  if (item.bytes !== undefined && bytes.byteLength !== item.bytes) throw new OfflineFailure('version');
  if (item.sha256) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    if (!hex.startsWith(item.sha256)) throw new OfflineFailure('version');
  }
}

function retryAfter(response: Response) {
  const value = response.headers.get('retry-after');
  if (!value) return 0;
  return /^\d+$/.test(value) ? Number(value) * 1000 : Math.max(0, Date.parse(value) - Date.now()) || 0;
}

export async function fetchResource(url: URL, item: Resource, onRetry?: (count: number, reason: Failure) => void) {
  const delays = [2000, 5000, 10_000];
  const ms = item.kind === 'pdf' ? 60_000 : item.kind === 'font' || item.kind === 'image' ? 30_000 : 15_000;
  for (let retry = 0; ; retry++) {
    try {
      return await withTimeout(ms, async signal => {
        let response: Response;
        try {
          response = await fetch(url, { signal, cache: 'reload', redirect: 'manual', credentials: 'same-origin',
            headers: { [downloadHeader]: '1' } });
        } catch {
          throw new OfflineFailure(navigator.onLine === false ? 'offline' : 'network');
        }
        if (response.status === 429 || response.status >= 500) throw new OfflineFailure('temporary', retryAfter(response));
        if (response.status !== 200 || response.url !== url.href) throw new OfflineFailure('version');
        try { await validateResource(url, item, response); }
        catch (error) {
          if (error instanceof OfflineFailure) throw error;
          throw new OfflineFailure(navigator.onLine === false ? 'offline' : 'network');
        }
        return response;
      });
    } catch (error) {
      if (!(error instanceof OfflineFailure) || !['temporary', 'network', 'timeout'].includes(error.reason) ||
          retry >= delays.length || navigator.onLine === false) throw error;
      onRetry?.(retry + 1, error.reason);
      // Long server delays are left for an explicit later retry.
      if (error.retryAfter > 60_000) throw error;
      await new Promise(resolve => setTimeout(resolve, Math.max(delays[retry], error.retryAfter)));
      if (!isOnline()) throw new OfflineFailure('offline');
    }
  }
}

function isOnline() { return navigator.onLine !== false; }
