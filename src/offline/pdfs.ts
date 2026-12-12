import type { CompiledTrip } from '../content/types';
import { appController, appScope } from './platform';

export type StandardPdf = { trip: string; section: string; bytes: number; revision: string };
export type PdfManifest = { generatedAt: string; files: StandardPdf[] };
let catalog: Promise<PdfManifest | undefined> | undefined;
let catalogController: ServiceWorker | null | undefined;

export function standardPdfCatalog() {
  const controller = appController();
  if (catalog && catalogController === controller) return catalog;
  catalogController = controller;
  const request = fetch(new URL('pdf-manifest.json', appScope()), { signal: AbortSignal.timeout?.(6000) })
    .then(async response => {
      if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return undefined;
      const data = await response.json() as PdfManifest;
      if (!data || !Number.isFinite(Date.parse(data.generatedAt)) || !Array.isArray(data.files)) return undefined;
      return { generatedAt: data.generatedAt, files: data.files.filter(file =>
        file && /^[a-z][a-z0-9-]*$/.test(file.trip) && /^[a-z][a-z0-9-]*$/.test(file.section) &&
        /^[a-f0-9]{16}$/.test(file.revision) && Number.isSafeInteger(file.bytes) && file.bytes > 0) };
    }).catch(() => undefined).then(result => {
      if (!result && catalog === request) catalog = undefined;
      return result;
    });
  catalog = request;
  return request;
}

export async function standardPdfs(trip: CompiledTrip) {
  const manifest = await standardPdfCatalog();
  const allowed = new Set(['all', ...trip.sections.map(section => section.meta.id)]);
  const generated = manifest?.files.filter(file => file.trip === trip.meta.id && allowed.has(file.section)) ?? [];
  const files = new Map(generated.map(file => [file.section, {
    section: file.section, bytes: file.bytes,
    href: new URL(`pdf/${file.trip}/${file.section}.pdf?v=${file.revision}`, appScope()).href,
  }]));
  for (const href of trip.pdfs) {
    const section = decodeURIComponent(new URL(href, appScope()).pathname.split('/').at(-1) ?? '').replace(/\.pdf$/i, '');
    if (!files.has(section)) files.set(section, { section, bytes: 0, href });
  }
  return { generatedAt: generated.length ? manifest?.generatedAt : undefined, files: [...files.values()] };
}
