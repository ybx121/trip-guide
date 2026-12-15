export const packPrefix = (scope: string) => `trip-guide-pack-v1:${scope}:`;
export const packCache = (scope: string, trip: string) => packPrefix(scope) + trip;
export const markerUrl = (scope: URL) => new URL('__offline_pack__', scope).href;

export function isPackAsset(url: URL, scope: URL) {
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return false;
  const path = url.pathname.slice(scope.pathname.length);
  return /^assets\/.+\.(?:avif|gif|heif|jpe?g|png|svg|tiff?|webp)$/i.test(path) || /^pdf\/.+\.pdf$/i.test(path);
}

export function isMediaResponse(url: URL, response: Response) {
  const type = response.headers.get('content-type')?.toLowerCase() ?? '';
  return !response.redirected && (/\.pdf$/i.test(url.pathname) ? type.startsWith('application/pdf') : type.startsWith('image/'));
}
