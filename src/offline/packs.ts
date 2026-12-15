import type { CompiledTrip, ImageSource } from '../content/types';
import { isPackAsset, markerUrl, packCache } from './cache';
import { failureLabels, failureOf, fetchResource, OfflineFailure, validateResource, type Failure } from './fetch';
import { parsePdfCatalog, type PdfManifest } from './pdf-catalog';
import { pdfUrl, tripPdfCatalog, type PdfListing } from './pdfs';
import { appController, appScope, currentResourceManifest, offlineEvents } from './platform';
import { pdfProgram, resourceLabels, sharedCache, validType, type Resource, type ResourceKind,
  type ResourceManifest } from './resources';

type Download = { completed: number; total: number; running: boolean; recent?: ResourceKind; retry?: number;
  error?: string; failed?: Partial<Record<ResourceKind, Failure>> };
type Marker = { files: string[]; includePdfs: boolean; build?: string; savedAt?: string; catalog?: PdfManifest };
type Candidate = { includePdfs: boolean; blocked?: boolean };
const jobs = new Map<string, Download>();
const remoteJobs = new Map<string, Download>();
let channel: BroadcastChannel | undefined;
const remoteTimers = new Map<string, number>();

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

const candidateUrl = (scope: URL) => new URL('__offline_candidate__', scope).href;
function cacheWrite<T>(name: string, operation: () => Promise<T>) {
  return navigator.locks ? navigator.locks.request(name, operation) : operation();
}
export function listenForPacks() {
  if (!channel && typeof window !== 'undefined' && 'BroadcastChannel' in window) {
    channel = new BroadcastChannel('trip-guide-offline:' + appScope().href);
    channel.onmessage = ({ data }) => {
      window.clearTimeout(remoteTimers.get(data.id));
      remoteTimers.delete(data.id);
      if (data.job?.running) {
        remoteJobs.set(data.id, data.job);
        remoteTimers.set(data.id, window.setTimeout(() => {
          remoteJobs.delete(data.id);
          remoteTimers.delete(data.id);
          offlineEvents.dispatchEvent(new CustomEvent('pack', { detail: data.id }));
        }, 90_000));
      } else remoteJobs.delete(data.id);
      offlineEvents.dispatchEvent(new CustomEvent('pack', { detail: data.id }));
    };
  }
}
function notify(id: string) {
  listenForPacks();
  channel?.postMessage({ id, job: jobs.get(id) });
  offlineEvents.dispatchEvent(new CustomEvent('pack', { detail: id }));
}
export const packDownload = (id: string) => jobs.get(id) ?? remoteJobs.get(id);

async function existing(name: string) {
  return await caches.has(name) ? caches.open(name) : undefined;
}

async function readMarker(cache: Cache | undefined, scope: URL): Promise<Marker | undefined> {
  const saved = await (await cache?.match(markerUrl(scope)))?.json().catch(() => undefined);
  if (!saved || typeof saved.includePdfs !== 'boolean' || !Array.isArray(saved.files) ||
      !saved.files.every((url: unknown) => typeof url === 'string')) return undefined;
  return { ...saved, catalog: parsePdfCatalog(saved.catalog) };
}

function selection(trip: CompiledTrip, scope: URL, manifest: ResourceManifest | undefined, includePdfs: boolean,
    listing?: PdfListing, saved?: Marker) {
  const assets = new Map(manifest?.resources.map(item => [new URL(item.path, scope).href, item]));
  const items = packAssets(trip, scope, false).map(path => assets.get(path) ?? { path, kind: 'image' as const });
  const program = manifest ? pdfProgram(manifest) : [];
  const catalog = !includePdfs ? undefined : tripPdfCatalog(trip, listing?.catalog) ?? tripPdfCatalog(trip, saved?.catalog);
  const standards = new Map(catalog?.files.map(file => [pdfUrl(file, scope), {
    path: pdfUrl(file, scope), kind: 'pdf' as const, sha256: file.revision, bytes: file.bytes,
  } as Resource]));
  if (includePdfs && !catalog) {
    for (const path of [...packAssets(trip, scope, true), ...saved?.files ?? []]) {
      const url = new URL(path, scope);
      const revision = url.searchParams.get('v');
      if (url.pathname.startsWith(new URL(`pdf/${trip.meta.id}/`, scope).pathname) &&
          isPackAsset(url, scope) && revision && /^[a-f0-9]{16}$/.test(revision)) {
        standards.set(url.href, { path: url.href, kind: 'pdf', sha256: revision });
      }
    }
  }
  const files = [...items, ...standards.values()].map(item => new URL(item.path, scope).href).sort();
  return { files, items, program, standards: [...standards.values()], catalog };
}

async function cachedResourceBytes(response: Response) {
  const length = response.headers.get('content-length');
  const encoding = response.headers.get('content-encoding')?.toLowerCase();
  if ((!encoding || encoding === 'identity') && length && /^\d+$/.test(length)) {
    const bytes = Number(length);
    if (Number.isSafeInteger(bytes)) return bytes;
  }
  return (await response.blob()).size;
}

async function missing(cache: Cache | undefined, items: Resource[], scope: URL) {
  const result: ResourceKind[] = [];
  for (const item of items) {
    const url = new URL(item.path, scope);
    const response = await cache?.match(url.href);
    if (!response || response.status !== 200 || !validType(url, item, response)) result.push(item.kind);
  }
  return result;
}

export async function packState(trip: CompiledTrip, choice?: boolean, listing?: PdfListing, manifest = currentResourceManifest()) {
  const scope = appScope();
  const cache = await existing(packCache(scope.href, trip.meta.id));
  const saved = await readMarker(cache, scope);
  const candidate = await (await cache?.match(candidateUrl(scope)))?.json().catch(() => undefined) as Candidate | undefined;
  const includePdfs = choice ?? candidate?.includePdfs ?? saved?.includePdfs ?? false;
  const selected = selection(trip, scope, manifest, includePdfs, listing, saved);
  const shared = manifest ? await existing(sharedCache(scope.href)) : undefined;
  const programMissing = await missing(shared, selected.program, scope);
  const imagesMissing = await missing(cache, selected.items, scope);
  const standardsMissing = await missing(cache, selected.standards, scope);
  const catalogMissing = includePdfs && !selected.catalog;
  const absent = [...programMissing, ...imagesMissing, ...standardsMissing];
  if (catalogMissing) absent.push('catalog');
  const complete = Boolean(saved && saved.includePdfs === includePdfs &&
    JSON.stringify(saved.files) === JSON.stringify(selected.files) && absent.length === 0);
  let bytes: number | undefined = 0;
  let stored = Boolean(saved || candidate);
  for (const request of await cache?.keys() ?? []) {
    if (request.url === markerUrl(scope) || request.url === candidateUrl(scope)) continue;
    stored = true;
    if (bytes === undefined) continue;
    try {
      const response = await cache?.match(request);
      if (response) bytes += await cachedResourceBytes(response);
    } catch { bytes = undefined; }
  }
  const standardAvailable = Boolean(selected.catalog || tripPdfCatalog(trip, listing?.catalog));
  return { includePdfs, complete, saved: Boolean(saved), stored, bytes: stored ? bytes : undefined, missing: absent,
    pdfReady: Boolean(manifest && !programMissing.length), standardReady: Boolean(includePdfs && !catalogMissing && !standardsMissing.length),
    standardAvailable, candidate, lastSuccess: saved?.savedAt };
}

async function ensureResource(cache: Cache, item: Resource, scope: URL, onRetry?: (count: number, reason: Failure) => void,
    recheck = false) {
  const url = new URL(item.path, scope);
  const response = await cache.match(url.href);
  if (response && validType(url, item, response)) {
    if (!recheck) return;
    try { await validateResource(url, item, response); return; } catch { /* Fetch the expected release. */ }
  }
  await cache.put(url.href, await fetchResource(url, item, onRetry));
}

export async function prepareLocalPdf() {
  const manifest = currentResourceManifest();
  if (!manifest) {
    if (navigator.onLine === false) throw new OfflineFailure('offline');
    return;
  }
  const scope = appScope();
  const name = sharedCache(scope.href);
  await cacheWrite(name, async () => {
    const cache = await caches.open(name);
    for (const item of pdfProgram(manifest)) await ensureResource(cache, item, scope);
  });
}

export async function downloadPack(trip: CompiledTrip, includePdfs: boolean, listing: PdfListing) {
  const id = trip.meta.id;
  const manifest = currentResourceManifest();
  if (!manifest || !appController() || jobs.get(id)?.running) return;
  const scope = appScope();
  const job: Download = { completed: 0, total: 0, running: true, failed: {} };
  jobs.set(id, job);
  notify(id);
  try {
    const name = packCache(scope.href, id);
    await cacheWrite(name, async () => {
      const cache = await caches.open(name);
      const saved = await readMarker(cache, scope);
      const selected = selection(trip, scope, manifest, includePdfs, listing, saved);
      const key = candidateUrl(scope);
      const sharedName = sharedCache(scope.href);
      const expected = [...selected.items, ...selected.standards];
      if (saved?.build === manifest.build && saved.includePdfs === includePdfs &&
          JSON.stringify(saved.files) === JSON.stringify(selected.files) && (!includePdfs || selected.catalog) &&
          !(await missing(cache, expected, scope)).length &&
          !(await missing(await existing(sharedName), selected.program, scope)).length) {
        if (await cache.match(key)) await cache.delete(key);
        return;
      }
      const candidate: Candidate = { includePdfs };
      await cache.put(key, Response.json(candidate));
      job.total = selected.items.length + selected.program.length + selected.standards.length;
      if (includePdfs && !selected.catalog) job.failed!.catalog = 'version';
      const prepare = async (target: Cache, items: Resource[], checkOld: boolean) => {
        for (const item of items) {
          job.recent = item.kind;
          job.retry = 0;
          notify(id);
          try {
            await ensureResource(target, item, scope, (count, reason) => {
              job.retry = count;
              job.error = `${resourceLabels[item.kind]} · ${failureLabels[reason]} · 重试 ${count}/3`;
              notify(id);
            }, checkOld);
            job.completed++;
            job.error = undefined;
            notify(id);
          } catch (error) {
            const reason = failureOf(error);
            job.failed![item.kind] = reason;
            if (['offline', 'quota', 'storage'].includes(reason)) throw error;
          }
        }
      };
      try {
        await prepare(cache, selected.items, saved?.build !== manifest.build && Boolean(saved));
        await cacheWrite(sharedName, async () => prepare(await caches.open(sharedName), selected.program, false));
        await prepare(cache, selected.standards, false);
        if (Object.keys(job.failed!).length) throw new OfflineFailure(Object.values(job.failed!)[0]!);
        if ((await missing(cache, expected, scope)).length ||
            (await missing(await existing(sharedName), selected.program, scope)).length) throw new OfflineFailure('storage');
        const marker: Marker = { files: selected.files, includePdfs, build: manifest.build,
          savedAt: new Date().toISOString(), catalog: selected.catalog };
        await cache.put(markerUrl(scope), Response.json(marker));
        await cache.delete(key);
        job.error = undefined;
      } catch (error) {
        const reason = failureOf(error);
        candidate.blocked = ['type', 'version', 'quota', 'storage'].includes(reason);
        // The last completed marker and its files are left intact.
        await cache.put(key, Response.json(candidate)).catch(() => {});
        throw error;
      }
    });
  } catch (error) {
    const detail = Object.entries(job.failed ?? {}).map(([kind, reason]) => `${resourceLabels[kind as ResourceKind]} · ${failureLabels[reason]}`);
    job.error = detail.length ? detail.join('；') : failureLabels[failureOf(error)];
  } finally {
    job.running = false;
    notify(id);
  }
}

export async function removePack(tripId: string) {
  if (jobs.get(tripId)?.running) return;
  const job: Download = { completed: 0, total: 0, running: true };
  jobs.set(tripId, job);
  notify(tripId);
  try {
    const name = packCache(appScope().href, tripId);
    await cacheWrite(name, () => caches.delete(name));
    jobs.delete(tripId);
    const manifest = currentResourceManifest();
    if (manifest) appController()?.postMessage({ type: 'OFFLINE_RETIRE', build: manifest.build, releaseProgram: true });
  } catch (error) { job.error = failureLabels[failureOf(error)]; }
  finally { job.running = false; notify(tripId); }
}
