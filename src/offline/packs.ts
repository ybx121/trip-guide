import type { CompiledTrip, ImageSource } from '../content/types';
import { isMediaResponse, isPackAsset, packCache } from './cache';
import { appController, appScope, offlineEvents } from './platform';

type Download = { completed: number; total: number; running: boolean; error?: string };
type Marker = { files: string[]; includePdfs: boolean };

const jobs = new Map<string, Download>();

export function packAssets(trip: CompiledTrip, scope: URL, includePdfs: boolean) {
  const urls = new Set<string>();
  const add = (path: string) => {
    const url = new URL(path, scope);
    if (isPackAsset(url, scope)) urls.add(url.href);
  };
  const image = (source?: ImageSource) => {
    if (!source) return;
    add(source.src);
    for (const url of source.variants) add(url);
  };
  image(trip.cover);
  for (const section of trip.sections) {
    image(section.cover);
    section.images.forEach(image);
  }
  if (includePdfs) trip.pdfs.forEach(add);
  return [...urls].sort();
}

const markerUrl = (scope: URL) => new URL('__offline_pack__', scope).href;
const cacheWrite = <T>(name: string, operation: () => Promise<T>) =>
  navigator.locks ? navigator.locks.request(name, operation) : operation();
const notify = (id: string) => offlineEvents.dispatchEvent(new CustomEvent('change', { detail: id }));
export const packDownload = (id: string) => jobs.get(id);

async function cachedResourceBytes(response: Response) {
  const length = response.headers.get('content-length');
  const encoding = response.headers.get('content-encoding')?.toLowerCase();
  if ((!encoding || encoding === 'identity') && length && /^\d+$/.test(length)) {
    const bytes = Number(length);
    if (Number.isSafeInteger(bytes)) return bytes;
  }
  return (await response.blob()).size;
}

export async function packState(trip: CompiledTrip, choice?: boolean) {
  const scope = appScope();
  const name = packCache(scope.href, trip.meta.id);
  const cache = await caches.has(name) ? await caches.open(name) : undefined;
  const markerKey = markerUrl(scope);
  const marker = await cache?.match(markerKey);
  const saved: Marker | undefined = await marker?.json().catch(() => undefined);
  const includePdfs = choice ?? saved?.includePdfs ?? false;
  const assets = packAssets(trip, scope, includePdfs);
  const cachedUrls = new Set<string>();
  let bytes: number | undefined = 0;
  if (cache) {
    for (const request of await cache.keys()) {
      if (request.url === markerKey) continue;
      const response = await cache.match(request);
      if (!response) continue;
      cachedUrls.add(request.url);
      if (bytes === undefined) continue;
      try { bytes += await cachedResourceBytes(response); }
      catch { bytes = undefined; }
    }
  }
  const complete = Boolean(saved && saved.includePdfs === includePdfs &&
    JSON.stringify(saved.files) === JSON.stringify(assets) && assets.every(url => cachedUrls.has(url)));
  const stored = Boolean(marker || cachedUrls.size);
  return { includePdfs, complete, saved: Boolean(saved), stored, bytes: stored ? bytes : undefined };
}

export async function downloadPack(trip: CompiledTrip, includePdfs: boolean) {
  const id = trip.meta.id;
  if (!appController() || jobs.get(id)?.running) return;
  const scope = appScope();
  const urls = packAssets(trip, scope, includePdfs);
  const job: Download = { completed: 0, total: urls.length, running: true };
  jobs.set(id, job);
  notify(id);
  try {
    const name = packCache(scope.href, id);
    await cacheWrite(name, async () => {
      const cache = await caches.open(name);
      for (const url of urls) {
        if (!(await cache.match(url))) {
          const response = await fetch(url, { cache: 'reload', signal: AbortSignal.timeout?.(60_000) });
          if (response.status !== 200 || !isMediaResponse(new URL(url), response) ||
              !isPackAsset(new URL(response.url), scope)) {
            throw new Error('离线资源无法下载');
          }
          await cache.put(url, response);
        }
        job.completed++;
        notify(id);
      }
      await cache.put(markerUrl(scope), new Response(JSON.stringify({ files: urls, includePdfs } satisfies Marker)));
      const retained = new Set([...urls, markerUrl(scope)]);
      await Promise.all((await cache.keys()).filter(request => !retained.has(request.url)).map(request => cache.delete(request)));
    });
    jobs.delete(id);
  } catch {
    job.error = '下载未完成，可重试';
  } finally {
    job.running = false;
    notify(id);
  }
}

export async function removePack(tripId: string) {
  if (jobs.get(tripId)?.running) return;
  // Share the same per-trip lock as a download while CacheStorage is mutating.
  const job: Download = { completed: 0, total: 0, running: true };
  jobs.set(tripId, job);
  notify(tripId);
  try {
    const name = packCache(appScope().href, tripId);
    await cacheWrite(name, () => caches.delete(name));
    jobs.delete(tripId);
  } catch {
    job.error = '移除未完成，可重试';
  } finally {
    job.running = false;
    notify(tripId);
  }
}
