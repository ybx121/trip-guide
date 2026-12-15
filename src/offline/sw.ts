/// <reference lib="webworker" />

import { ExpirationPlugin } from 'workbox-expiration';
import { PrecacheController, type PrecacheEntry } from 'workbox-precaching';
import { createPartialResponse, RangeRequestsPlugin } from 'workbox-range-requests';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { CacheFirst } from 'workbox-strategies';
import manifest from 'virtual:offline-resources';
import { isMediaResponse, isPackAsset, packPrefix, markerUrl } from './cache';
import { failureOf, fetchResource, OfflineFailure, validateResource, withTimeout } from './fetch';
import { parsePdfCatalog, pdfCatalogCache } from './pdf-catalog';
import { corePrefix, downloadHeader, installation, isShared, legacyCore, manifestKey, pdfProgram, sharedCache,
  validType, type CoreStep, type ResourceManifest } from './resources';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: (string | PrecacheEntry)[] };

const scope = new URL(self.registration.scope);
const scopePath = scope.pathname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const index = new URL('index.html', scope);
const entries = manifest.resources.filter(item => item.kind === 'core');
const byUrl = new Map(manifest.resources.map(item => [new URL(item.path, scope).href, item]));
const coreName = corePrefix(scope.href) + manifest.build;
let completed = 0;
let recent: CoreStep | undefined;
let installFailure: ReturnType<typeof failureOf> | undefined;
let extrasFailure: ReturnType<typeof failureOf> | undefined;
let extrasJob: Promise<void> | undefined;
let coreRepair: Promise<void> | undefined;
const setupTime = 'X-Trip-Guide-Activated';

async function broadcast(data: object) {
  for (const client of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) {
    if (client.url.startsWith(scope.href)) client.postMessage({ type: 'OFFLINE_PROGRESS', build: manifest.build, ...data });
  }
}

const precache = new PrecacheController({ cacheName: coreName, plugins: [{
  async handlerWillStart({ request, event }) {
    if (event.type !== 'install') return;
    const path = new URL(request.url).pathname;
    recent = path.endsWith('.html') ? 'page' : path.endsWith('.js') ? 'script' : path.endsWith('.css') ? 'style' : 'asset';
    void broadcast({ phase: 'core', completed, total: entries.length, recent });
  },
  async fetchDidSucceed({ request, response }) {
    const url = new URL(request.url);
    const item = byUrl.get(url.href);
    const canonicalIndex = url.href === index.href && response.url === scope.href;
    if (!item || response.status !== 200 || (response.url !== url.href && !canonicalIndex)) {
      throw new OfflineFailure(response.status >= 500 ? 'temporary' : 'version');
    }
    await validateResource(url, item, response);
    return response;
  },
  async handlerDidComplete({ event, error }) {
    if (event.type !== 'install' || error) return;
    completed++;
    void broadcast({ phase: 'core', completed, total: entries.length, recent });
  },
}] });
precache.addToCacheList(self.__WB_MANIFEST);

async function missingCore() {
  const keys = await caches.has(coreName) ? await (await caches.open(coreName)).keys() : [];
  const urls = new Set(keys.map(request => request.url));
  return entries.filter(item => !urls.has(precache.getCacheKeyForURL(new URL(item.path, scope).href) ?? '')).length;
}

async function installCore(event: ExtendableEvent) {
  const fresh = !(await caches.has(coreName));
  try {
    await precache.install(event);
    if (await missingCore()) throw new OfflineFailure('storage');
  } catch (error) {
    // WebKit can keep an unreadable entry after a failed install. Only discard
    // the cache created by this attempt, never an existing or rollback build.
    if (fresh) await caches.delete(coreName).catch(() => false);
    installFailure = error instanceof OfflineFailure ? error.reason : 'network';
    await broadcast({ phase: 'core', completed, total: entries.length, recent, failure: installFailure });
    throw error;
  }
}

self.addEventListener('install', event => event.waitUntil(installCore(event)));

const isManual = (request: Request) => request.headers.has(downloadHeader);
registerRoute(({ url, request }) => !isManual(request) && byUrl.get(url.href)?.kind === 'core', precache.strategy);
registerRoute(new NavigationRoute(precache.createHandlerBoundToURL(index.href), {
  allowlist: [new RegExp(`^${scopePath}(?:index\\.html)?(?:\\?.*)?$`)],
}));

async function migrateAuxiliary() {
  const cache = await caches.open(sharedCache(scope.href));
  const names = (await caches.keys()).filter(name => name === legacyCore(scope.href) || name.startsWith(corePrefix(scope.href)));
  for (const item of manifest.resources.filter(isShared)) {
    const url = new URL(item.path, scope);
    if (await cache.match(url.href)) continue;
    for (const name of names) {
      if (name === coreName) continue;
      const previous = await caches.open(name);
      // Legacy Workbox precached public fonts and icons with an internal revision query.
      const path = new URL(url.pathname, scope).href;
      const response = await previous.match(path, { ignoreSearch: true });
      if (!response) continue;
      try { await validateResource(url, item, response); }
      catch { continue; }
      await cache.put(url.href, response);
      break;
    }
  }
}

// The release serving existing tabs remains available. Cache names are scoped to this application.
self.addEventListener('activate', event => event.waitUntil((async () => {
  try {
    const cache = await caches.open(coreName);
    await cache.put(manifestKey(scope), Response.json(manifest, { headers: { [setupTime]: new Date().toISOString() } }));
    await migrateAuxiliary();
  } catch (error) { extrasFailure = failureOf(error); }
  await self.clients.claim();
})()));

async function buildState() {
  const missing = await missingCore();
  const shared = await caches.has(sharedCache(scope.href)) ? await (await caches.open(sharedCache(scope.href))).keys() : [];
  const sharedUrls = new Set(shared.map(request => request.url));
  return { manifest, missing, extras: installation(manifest).filter(item => !sharedUrls.has(new URL(item.path, scope).href)).length,
    extrasFailure, completed: entries.length - missing, total: entries.length, installFailure, recent };
}

function prepareInstallation() {
  extrasJob ??= (async () => {
    const cache = await caches.open(sharedCache(scope.href));
    extrasFailure = undefined;
    for (const item of installation(manifest)) {
      const url = new URL(item.path, scope);
      if (await cache.match(url.href)) continue;
      try { await cache.put(url.href, await fetchResource(url, item)); }
      catch (error) { extrasFailure = failureOf(error); }
    }
    await broadcast({ phase: 'install-extras' });
  })().finally(() => { extrasJob = undefined; });
  return extrasJob;
}

function repairCore() {
  coreRepair ??= (async () => {
    installFailure = undefined;
    try {
      const cache = await caches.open(coreName);
      for (const item of entries) {
        const url = new URL(item.path, scope);
        const key = precache.getCacheKeyForURL(url.href)!;
        if (await cache.match(key)) continue;
        await cache.put(key, await fetchResource(item.path === 'index.html' ? scope : url, item));
      }
    } catch (error) { installFailure = failureOf(error); }
    await broadcast({ phase: 'core-repair', failure: installFailure });
  })().finally(() => { coreRepair = undefined; });
  return coreRepair;
}

async function retireUnusedBuilds(source: Client, releaseProgram: boolean) {
  if (self.registration.installing || self.registration.waiting || (await buildState()).missing) return;
  const clients = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
    .filter(client => client.url.startsWith(scope.href));
  if (clients.length !== 1 || clients[0].id !== source.id) return;
  const builds = new Set([manifest.build]);
  const names = await caches.keys();
  const packs = names.filter(name => name.startsWith(packPrefix(scope.href)));
  for (const name of packs) {
    const response = await caches.match(markerUrl(scope), { cacheName: name });
    const marker = await response?.json().catch(() => undefined);
    // A pre-upgrade marker still relies on the legacy precache.
    if (marker && !marker.build) return;
    if (marker?.build) builds.add(marker.build);
  }
  const previous = (await Promise.all(names.filter(name => name.startsWith(corePrefix(scope.href)) && name !== coreName)
    .map(async name => {
      const saved = await caches.match(manifestKey(scope), { cacheName: name });
      const data: ResourceManifest | undefined = await saved?.json().catch(() => undefined);
      const activated = saved?.headers.get(setupTime);
      return data && activated ? [{ name, data, activated }] : [];
    }))).flat().sort((a, b) => b.activated.localeCompare(a.activated));
  if (previous[0]) builds.add(previous[0].data.build); // Keep one verified rollback build.
  const keep = new Set([manifest, ...previous.filter(item => builds.has(item.data.build)).map(item => item.data)]
    .flatMap(item => item.resources.filter(isShared).map(resource => resource.path)));
  const stale = previous.filter(item => !builds.has(item.data.build));
  for (const item of stale) await caches.delete(item.name);
  const sharedName = sharedCache(scope.href);
  if (!await caches.has(sharedName)) return;
  const shared = await caches.open(sharedName);
  for (const { data } of stale) {
    for (const item of data.resources.filter(isShared)) {
      if (!keep.has(item.path)) await shared.delete(new URL(item.path, scope).href);
    }
  }
  if (releaseProgram && packs.length === 0 && self.navigator.locks) {
    await self.navigator.locks.request(sharedName, async () => {
      if ((await caches.keys()).some(name => name.startsWith(packPrefix(scope.href)))) return;
      for (const item of pdfProgram(manifest)) await shared.delete(new URL(item.path, scope).href);
      await broadcast({ phase: 'pack-removal' });
    });
  }
}

self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') event.waitUntil(self.skipWaiting());
  if (event.data?.type === 'OFFLINE_STATUS' && event.ports[0]) {
    event.waitUntil(buildState().then(state => event.ports[0].postMessage(state), () =>
      event.ports[0].postMessage({ manifest, unavailable: true })));
  }
  if (event.data?.type === 'OFFLINE_INSTALL_EXTRAS') event.waitUntil(prepareInstallation());
  if (event.data?.type === 'OFFLINE_REPAIR_CORE') event.waitUntil(repairCore());
  if (event.data?.type === 'OFFLINE_RETIRE' && event.data.build === manifest.build &&
      event.source && 'type' in event.source && event.source.type === 'window') {
    event.waitUntil(retireUnusedBuilds(event.source, event.data.releaseProgram === true).catch(() => {}));
  }
});

function oldAsset(url: URL) {
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return false;
  const path = url.pathname.slice(scope.pathname.length);
  return /^assets\/[\w.-]+-[\w-]{8}\.(?:js|css)$/.test(path) || /^fonts\/(?:kai|song)-(?:regular|bold)\.woff2$/.test(path);
}

registerRoute(({ url, request }) => !isManual(request) && Boolean(byUrl.get(url.href) && isShared(byUrl.get(url.href)!)), async ({ request, url }) => {
  const cached = await caches.match(url.href, { cacheName: sharedCache(scope.href) });
  if (cached && validType(url, byUrl.get(url.href)!, cached)) return cached;
  return fetch(request);
});
registerRoute(({ url, request }) => !isManual(request) && oldAsset(url), async ({ url, request }) => {
  const shared = await caches.match(url.href, { cacheName: sharedCache(scope.href) });
  if (shared) return shared;
  for (const name of (await caches.keys()).filter(name => name === legacyCore(scope.href) || name.startsWith(corePrefix(scope.href)))) {
    const cached = await caches.match(url.href, { cacheName: name, ignoreSearch: !url.search });
    if (cached) return cached;
  }
  return fetch(request);
});

async function readCatalog() {
  const files = new Map<string, NonNullable<ReturnType<typeof parsePdfCatalog>>['files'][number]>();
  let generatedAt = '';
  for (const name of (await caches.keys()).filter(name => name.startsWith(packPrefix(scope.href)))) {
    const marker = await caches.match(markerUrl(scope), { cacheName: name });
    const catalog = parsePdfCatalog((await marker?.json().catch(() => undefined))?.catalog);
    if (!catalog) continue;
    if (catalog.generatedAt > generatedAt) generatedAt = catalog.generatedAt;
    for (const file of catalog.files) files.set(`${file.trip}/${file.section}`, file);
  }
  return generatedAt ? Response.json({ generatedAt, files: [...files.values()] }) : undefined;
}

if (manifest.standardPdf) registerRoute(({ url, request }) => !isManual(request) && url.href === new URL('pdf-manifest.json', scope).href,
  async ({ request, event }) => {
    const cacheName = pdfCatalogCache(scope.href);
    // A cached response can finish the page request while waitUntil still holds
    // the old worker open. Bound the network refresh independently of the page.
    const network = withTimeout(6000, async signal => {
      const response = await fetch(request, { signal });
      if (!response.ok || response.redirected || !response.headers.get('content-type')?.includes('application/json') ||
          !parsePdfCatalog(await response.clone().json())) throw Error('目录暂不可用');
      await (await caches.open(cacheName)).put(request, response.clone()).catch(() => {});
      return response;
    }).catch(() => undefined);
    event.waitUntil(network.then(() => {}));
    let timeout: number | undefined;
    const result = await Promise.race([network, new Promise<undefined>(done => { timeout = self.setTimeout(done, 3000); })]);
    clearTimeout(timeout);
    if (result) return result;
    const cached = await readCatalog() ?? await caches.match(request, { cacheName });
    if (!cached) return (await network) ?? new Response(null, { status: 503 });
    const headers = new Headers(cached.headers);
    headers.set('X-Trip-Guide-Cached-Catalog', '1');
    return new Response(cached.body, { headers });
  });

const runtime = new CacheFirst({
  cacheName: `trip-guide-media-v1:${scope.href}`,
  plugins: [
    { cacheWillUpdate: async ({ request, response }) =>
      response.status === 200 && isMediaResponse(new URL(request.url), response) ? response : null,
    cachedResponseWillBeUsed: async ({ request, cachedResponse }) =>
      cachedResponse && isMediaResponse(new URL(request.url), cachedResponse) ? cachedResponse : null },
    new RangeRequestsPlugin(),
    new ExpirationPlugin({ maxEntries: 100, maxAgeSeconds: 30 * 24 * 60 * 60, purgeOnQuotaError: true }),
  ],
});
registerRoute(({ url, request }) => !isManual(request) && isPackAsset(url, scope) &&
    (manifest.standardPdf || !url.pathname.endsWith('.pdf')), async context => {
  for (const name of await caches.keys()) {
    if (!name.startsWith(packPrefix(scope.href))) continue;
    const response = await caches.match(context.request, { cacheName: name });
    if (response && isMediaResponse(context.url, response)) {
      return context.request.headers.has('range') ? createPartialResponse(context.request, response) : response;
    }
  }
  return runtime.handle(context);
});
