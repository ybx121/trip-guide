import { testSite } from '../auth/runtime';
import type { CompiledTrip } from '../content/types';
import { withTimeout } from './fetch';
import { parsePdfCatalog, type PdfManifest } from './pdf-catalog';
import { appController, appScope } from './platform';

export type { PdfManifest } from './pdf-catalog';
export type PdfListing = { catalog?: PdfManifest; live: boolean };
let catalog: Promise<PdfListing> | undefined;
let catalogController: ServiceWorker | null | undefined;

export function standardPdfCatalog(refresh = false): Promise<PdfListing> {
  if (testSite) return Promise.resolve({ live: false });
  const controller = appController();
  if (!refresh && catalog && catalogController === controller) return catalog;
  catalogController = controller;
  const request = withTimeout(6000, async signal => {
    const response = await fetch(new URL('pdf-manifest.json', appScope()), { signal, redirect: 'error' });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return { live: false };
    const catalog = parsePdfCatalog(await response.json());
    return { catalog, live: Boolean(catalog && !response.headers.has('X-Trip-Guide-Cached-Catalog')) };
  }).catch(() => ({ live: false })).then(result => {
    if (!result.live && catalog === request) catalog = undefined;
    return result;
  });
  catalog = request;
  return request;
}

export function tripPdfCatalog(trip: CompiledTrip, catalog?: PdfManifest) {
  const allowed = new Set(['all', ...trip.sections.map(section => section.meta.id)]);
  const files = catalog?.files.filter(file => file.trip === trip.meta.id && allowed.has(file.section)) ?? [];
  return catalog && files.length ? { ...catalog, files } : undefined;
}

export function pdfUrl(file: PdfManifest['files'][number], scope = appScope()) {
  return new URL(`pdf/${file.trip}/${file.section}.pdf?v=${file.revision}`, scope).href;
}

export async function standardPdfs(trip: CompiledTrip) {
  if (testSite) return { catalog: undefined, generatedAt: undefined, files: [], live: false };
  const listing = await standardPdfCatalog();
  const catalog = tripPdfCatalog(trip, listing.catalog);
  const files = new Map(catalog?.files.map(file => [file.section, {
    section: file.section, bytes: file.bytes, href: pdfUrl(file),
  }]));
  for (const href of trip.pdfs) {
    const section = decodeURIComponent(new URL(href, appScope()).pathname.split('/').at(-1) ?? '').replace(/\.pdf$/i, '');
    if (!files.has(section)) files.set(section, { section, bytes: 0, href });
  }
  return { ...listing, catalog, generatedAt: catalog?.generatedAt, files: [...files.values()] };
}
