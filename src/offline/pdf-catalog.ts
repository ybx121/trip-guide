export type StandardPdf = { trip: string; section: string; bytes: number; revision: string };
export type PdfManifest = { generatedAt: string; files: StandardPdf[] };
export const pdfCatalogCache = (scope: string) => `trip-guide-pdf-catalog-v1:${scope}`;

export function parsePdfCatalog(value?: unknown): PdfManifest | undefined {
  const data = value as PdfManifest | undefined;
  if (!data || typeof data.generatedAt !== 'string' || !Number.isFinite(Date.parse(data.generatedAt)) || !Array.isArray(data.files)) return;
  return { generatedAt: data.generatedAt, files: data.files.filter(file =>
    file && typeof file.trip === 'string' && /^[a-z][a-z0-9-]*$/.test(file.trip) &&
    typeof file.section === 'string' && /^[a-z][a-z0-9-]*$/.test(file.section) &&
    typeof file.revision === 'string' && /^[a-f0-9]{16}$/.test(file.revision) &&
    Number.isSafeInteger(file.bytes) && file.bytes > 0) };
}
