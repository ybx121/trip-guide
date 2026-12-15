import { expect, it, vi } from 'vitest';
import type { CompiledTrip, ImageSource } from '../src/content/types';
import { isMediaResponse, isPackAsset, packCache } from '../src/offline/cache';
import { packAssets, packState } from '../src/offline/packs';
import { appScope } from '../src/offline/platform';
import { tripSchema } from '../src/content/schema';
import { fetchResource } from '../src/offline/fetch';

const scope = new URL('https://site.example/trip-guide/');
function image(name: string): ImageSource {
  const src = `/trip-guide/assets/${name}-800.webp`;
  return { src, srcset: '', width: 800, height: 500, variants: [src, `/trip-guide/assets/${name}-1600.webp`] };
}

it('离线包包含封面、章节和图片的全部尺寸，按需加入 PDF，并去除重复 URL', () => {
  const trip: CompiledTrip = {
    meta: tripSchema.parse({ id: 'sample', name: '测试旅行', locale: 'ko', currency: 'KRW' }),
    cover: image('cover'),
    pdfs: ['/trip-guide/pdf/sample/guide.pdf?v=01234'],
    sections: [{
      meta: { id: 'day-1', tab: 'D1' }, html: '', blockIds: [],
      cover: image('day cover'), images: [image('cover'), image('gallery')],
    }],
  };
  const photos = packAssets(trip, scope, false);
  expect(photos).toHaveLength(6);
  expect(photos).toContain(scope.origin + '/trip-guide/assets/day%20cover-1600.webp');
  expect(packAssets(trip, scope, true)).toHaveLength(7);
  expect(packAssets(trip, scope, true)).toContain(scope.origin + '/trip-guide/pdf/sample/guide.pdf?v=01234');
});

it('工作线程仅匹配应用自己的同源媒体，离线包缓存按作用域与旅行隔离', () => {
  for (const path of ['https://external.example/trip-guide/assets/a.webp', '/other/assets/a.webp',
    '/trip-guide/annotations/sample/ledger.json', '/trip-guide/assets/index.js', '/trip-guide/']) {
    expect(isPackAsset(new URL(path, scope), scope)).toBe(false);
  }
  expect(isPackAsset(new URL('assets/photo.png', scope), scope)).toBe(true);
  expect(isPackAsset(new URL('pdf/sample/guide.pdf?v=abcd', scope), scope)).toBe(true);
  expect(packCache(scope.href, 'sample')).not.toBe(packCache(scope.href, 'another'));
  expect(packCache(scope.href, 'sample')).not.toBe(packCache(scope.origin + '/other/', 'sample'));
});

it('禁止将静态站点返回的 HTML 回退页作为 200 图片或 PDF 缓存', () => {
  const html = new Response('<!doctype html>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
  const pdf = new Response('%PDF-1.4', { headers: { 'content-type': 'application/pdf' } });
  const webp = new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/webp' } });
  expect(isMediaResponse(new URL('assets/photo.webp', scope), html)).toBe(false);
  expect(isMediaResponse(new URL('pdf/sample/guide.pdf', scope), html)).toBe(false);
  expect(isMediaResponse(new URL('assets/photo.webp', scope), webp)).toBe(true);
  expect(isMediaResponse(new URL('pdf/sample/guide.pdf', scope), pdf)).toBe(true);
});

it('按实际离线缓存计入新旧资源，兼容旧离线包，清空后隐藏大小', async () => {
  const trip: CompiledTrip = {
    meta: tripSchema.parse({ id: 'sample', name: '测试旅行', locale: 'ko', currency: 'KRW' }),
    pdfs: [],
    sections: [],
  };
  vi.stubGlobal('window', { location: { origin: scope.origin } });
  try {
    const app = appScope();
    const first = new URL('assets/cover-800.webp', app).href;
    const second = new URL('assets/cover-1600.webp', app).href;
    trip.cover = { src: first, srcset: '', width: 800, height: 500, variants: [first, second] };
    const marker = new URL('__offline_pack__', app).href;
    const name = packCache(app.href, trip.meta.id);
    const files = new Map<string, Response>();
    vi.stubGlobal('caches', {
      has: async (cache: string) => cache === name && files.size > 0,
      open: async () => ({
        keys: async () => [...files.keys()].map(url => new Request(url)),
        match: async (request: Request | string) => files.get(typeof request === 'string' ? request : request.url)?.clone(),
      }),
    });

    expect(await packState(trip)).toMatchObject({ stored: false, bytes: undefined });
    files.set(marker, new Response(JSON.stringify({ includePdfs: false, files: [first, second].sort() })));
    files.set(first, new Response(new Uint8Array(1500), { headers: { 'content-type': 'image/webp' } }));
    files.set(second, new Response(new Uint8Array(2500), { headers: { 'content-type': 'image/webp', 'content-length': '2500' } }));
    const legacy = new URL('assets/previous-cover.webp', app).href;
    files.set(legacy, new Response(new Uint8Array(700), {
      headers: { 'content-length': '36', 'content-encoding': 'gzip' },
    }));
    expect(await packState(trip)).toMatchObject({ complete: true, stored: true, bytes: 4700 });
    files.delete(marker);
    files.delete(second);
    expect(await packState(trip)).toMatchObject({ complete: false, saved: false, stored: true, bytes: 2200 });
    files.clear();
    files.set(marker, new Response(JSON.stringify({ includePdfs: false, files: [] })));
    expect(await packState(trip)).toMatchObject({ stored: true, bytes: 0 });
    files.clear();
    expect(await packState(trip)).toMatchObject({ stored: false, bytes: undefined });
  } finally {
    vi.unstubAllGlobals();
  }
});

it('临时错误最多重试三次，404、HTML 回退及版本不符均立即停止', async () => {
  const url = new URL('fonts/kai-bold.woff2', scope);
  const item = { path: url.href, kind: 'font' as const, bytes: 5 };
  const reply = (status: number, type: string) => {
    const response = new Response('test', { status, headers: { 'content-type': type } });
    Object.defineProperty(response, 'url', { value: url.href });
    return response;
  };
  vi.useFakeTimers();
  vi.stubGlobal('navigator', { onLine: true });
  const fetch = vi.fn(async () => reply(503, 'text/plain'));
  vi.stubGlobal('fetch', fetch);
  const progress = vi.fn();
  try {
    const result = expect(fetchResource(url, item, progress)).rejects.toMatchObject({ reason: 'temporary' });
    await vi.runAllTimersAsync();
    await result;
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(progress.mock.calls.map(call => call[0])).toEqual([1, 2, 3]);
    fetch.mockClear().mockImplementationOnce(async () => reply(404, 'text/html'))
      .mockImplementationOnce(async () => reply(200, 'text/html'))
      .mockImplementationOnce(async () => reply(200, 'font/woff2'));
    await expect(fetchResource(url, item)).rejects.toMatchObject({ reason: 'version' });
    await expect(fetchResource(url, item)).rejects.toMatchObject({ reason: 'type' });
    await expect(fetchResource(url, item)).rejects.toMatchObject({ reason: 'version' });
    expect(fetch).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
