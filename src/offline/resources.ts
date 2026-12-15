export type ResourceKind = 'core' | 'font' | 'pdf-program' | 'install' | 'image' | 'pdf' | 'catalog';
export type CoreStep = 'page' | 'script' | 'style' | 'asset';
export const coreLabels: Record<CoreStep, string> = { page: '首页', script: '入口脚本或静态依赖', style: '核心样式', asset: '核心样式资源' };
export type Resource = { path: string; kind: ResourceKind; sha256?: string; bytes?: number };
export type ResourceManifest = {
  build: string;
  version: string;
  entry: string;
  standardPdf: boolean;
  resources: Resource[];
};

export const resourceLabels: Record<ResourceKind, string> = {
  core: '基础资源', font: '阅读字体', 'pdf-program': '本机 PDF 程序', install: '安装辅助资源',
  image: '旅行图片', pdf: '标准 PDF', catalog: '标准 PDF 目录',
};

export const downloadHeader = 'X-Trip-Guide-Download';
export const sharedCache = (scope: string) => `trip-guide-shared-v2:${scope}`;
export const corePrefix = (scope: string) => `trip-guide-core-v2:${scope}:`;
export const legacyCore = (scope: string) => `workbox-precache-v2-${scope}`;
export const manifestKey = (scope: URL) => new URL('__offline_resources__', scope).href;
export const isShared = ({ kind }: Resource) => kind === 'font' || kind === 'pdf-program' || kind === 'install';
export const installation = (manifest: ResourceManifest) => manifest.resources.filter(item => item.kind === 'install');
export const pdfProgram = (manifest: ResourceManifest) => manifest.resources.filter(item =>
  item.kind === 'font' || item.kind === 'pdf-program');

export function validType(url: URL, item: Resource, response: Response) {
  const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (item.kind === 'font') return ['font/woff2', 'application/font-woff2'].includes(type);
  if (item.kind === 'catalog') return type === 'application/json';
  if (item.kind === 'pdf') return type === 'application/pdf';
  if (item.kind === 'image' || /\.(?:avif|gif|jpe?g|png|svg|webp)$/i.test(url.pathname)) return type.startsWith('image/');
  if (url.pathname.endsWith('.js')) return /^(?:application|text)\/(?:x-)?(?:java|ecma)script$/.test(type);
  if (url.pathname.endsWith('.css')) return type === 'text/css';
  if (url.pathname.endsWith('.webmanifest')) return type === 'application/manifest+json' || type === 'application/json';
  return type === 'text/html' && item.path === 'index.html';
}
