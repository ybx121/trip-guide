/// <reference lib="webworker" />

import { clientsClaim } from 'workbox-core';
import { ExpirationPlugin } from 'workbox-expiration';
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute, type PrecacheEntry } from 'workbox-precaching';
import { createPartialResponse, RangeRequestsPlugin } from 'workbox-range-requests';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { CacheFirst, NetworkFirst } from 'workbox-strategies';
import { isMediaResponse, isPackAsset, packPrefix } from './cache';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: (string | PrecacheEntry)[] };

clientsClaim();
self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') event.waitUntil(self.skipWaiting());
});

precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

const scope = new URL(self.registration.scope);
const scopePath = scope.pathname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
registerRoute(new NavigationRoute(createHandlerBoundToURL(new URL('index.html', scope).href), {
  allowlist: [new RegExp(`^${scopePath}(?:index\\.html)?(?:\\?.*)?$`)],
}));

registerRoute(({ url }) => url.href === new URL('pdf-manifest.json', scope).href, new NetworkFirst({
  cacheName: `trip-guide-pdf-catalog-v1:${scope.href}`,
  networkTimeoutSeconds: 3,
  plugins: [{ cacheWillUpdate: async ({ response }) =>
    response.status === 200 && response.headers.get('content-type')?.includes('application/json') ? response : null }],
}));

const runtime = new CacheFirst({
  cacheName: `trip-guide-media-v1:${scope.href}`,
  plugins: [
    {
      // A static host can answer a missing image with its HTML fallback and status 200.
      cacheWillUpdate: async ({ request, response }) =>
        response.status === 200 && isMediaResponse(new URL(request.url), response) ? response : null,
      cachedResponseWillBeUsed: async ({ request, cachedResponse }) =>
        cachedResponse && isMediaResponse(new URL(request.url), cachedResponse) ? cachedResponse : null,
    },
    new RangeRequestsPlugin(),
    new ExpirationPlugin({ maxEntries: 100, maxAgeSeconds: 30 * 24 * 60 * 60, purgeOnQuotaError: true }),
  ],
});
registerRoute(({ url }) => isPackAsset(url, scope), async context => {
  for (const name of await caches.keys()) {
    if (!name.startsWith(packPrefix(scope.href))) continue;
    const response = await caches.match(context.request, { cacheName: name });
    if (response) return context.request.headers.has('range') ? createPartialResponse(context.request, response) : response;
  }
  return runtime.handle(context);
});
