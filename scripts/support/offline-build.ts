import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Manifest, Plugin, ResolvedConfig } from 'vite';
import type { ManifestTransform } from 'workbox-build';
import type { ResourceKind, ResourceManifest } from '../../src/offline/resources';
import project from '../../package.json';

const viteManifest = 'offline-vite-input.json';
const moduleId = 'virtual:offline-resources';
const fonts = ['kai-bold', 'kai-regular', 'song-bold', 'song-regular'].map(name => `fonts/${name}.woff2`);
const icons = ['icon-192', 'icon-512', 'maskable-512', 'apple-touch-icon'].map(name => `icons/${name}.png`);
const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

export function offlineBuild(standardPdf: boolean) {
  let config: ResolvedConfig;
  const buildPlugin: Plugin = {
    name: 'trip-guide-offline-build',
    enforce: 'pre',
    apply: 'build',
    configResolved(value) { config = value; },
    transform(source, id) {
      if (id !== resolve(config.root, 'theme/tokens.css')) return;
      return source.replace(/\/fonts\/[\w-]+\.woff2/g, path =>
        path + '?v=' + sha256(readFileSync(resolve(config.publicDir, '.' + path))).slice(0, 16));
    },
  };

  let manifest: ResourceManifest;
  const workerPlugin: Plugin = {
    name: 'trip-guide-offline-worker',
    resolveId(id) { if (id === moduleId) return '\0' + moduleId; },
    async load(id) {
      if (id !== '\0' + moduleId) return;
      const out = resolve(config.root, config.build.outDir);
      const input = resolve(out, viteManifest);
      const graph: Manifest = JSON.parse(await readFile(input, 'utf8'));
      const entry = graph['index.html'];
      if (!entry?.isEntry) throw new Error('找不到离线应用入口');
      const files = new Map<string, ResourceKind>();
      const core = new Set<string>();
      const shell = (key: string) => {
        if (core.has(key)) return;
        core.add(key);
        const node = graph[key];
        if (!node) throw new Error(`缺少基础依赖 ${key}`);
        files.set(node.file, 'core');
        node.css?.forEach(path => files.set(path, 'core'));
        node.imports?.forEach(shell);
      };
      files.set('index.html', 'core');
      shell('index.html');
      // Test login and its outbox must also start offline without a PDF pack.
      if (config.mode === 'web-test-auth') {
        for (const key of entry.dynamicImports ?? []) if (key !== 'src/pdf/create.ts') shell(key);
      }
      const pdf = Object.keys(graph).find(key => graph[key].isDynamicEntry && key === 'src/pdf/create.ts');
      if (!pdf || ![...core].some(key => graph[key].dynamicImports?.includes(pdf))) {
        throw new Error('找不到本机 PDF 生成入口');
      }
      const visited = new Set<string>();
      const visitPdf = (key: string) => {
        if (visited.has(key)) return;
        visited.add(key);
        const node = graph[key];
        if (!node) throw new Error(`缺少 PDF 依赖 ${key}`);
        for (const path of [node.file, ...(node.css ?? [])]) if (!files.has(path)) files.set(path, 'pdf-program');
        node.imports?.forEach(visitPdf);
        node.dynamicImports?.forEach(visitPdf);
      };
      visitPdf(pdf);
      for (const path of [...icons, 'manifest.webmanifest']) files.set(path, 'install');
      for (const path of fonts) files.set(path, 'font');
      for (const item of Object.values(graph)) {
        for (const path of [item.file, ...(item.assets ?? [])]) {
          if (/^assets\/.+\.(?:avif|gif|jpe?g|png|svg|webp)$/i.test(path) && !files.has(path)) files.set(path, 'image');
        }
      }
      const fontRefs = new Set<string>();
      const base = new URL(config.base, 'https://trip-guide.invalid');
      for (const [file, kind] of [...files]) {
        if (!file.endsWith('.css')) continue;
        const css = await readFile(resolve(out, file), 'utf8');
        for (const match of css.matchAll(/url\((?:"([^"]+)"|'([^']+)'|([^\s)]+))\)/g)) {
          const source = match[1] ?? match[2] ?? match[3];
          if (source.startsWith('data:') || source.startsWith('#')) continue;
          const url = new URL(source, new URL(file, base));
          if (!url.href.startsWith(base.href)) throw new Error(`离线样式包含站外依赖 ${source}`);
          const path = url.pathname.slice(base.pathname.length);
          if (path.endsWith('.woff2')) {
            fontRefs.add(path + url.search);
          } else if (files.get(path) !== 'core') files.set(path, kind);
        }
      }
      const resources = await Promise.all([...files].map(async ([file, kind]) => {
        const contents = await readFile(resolve(out, file));
        const digest = sha256(contents);
        return { path: kind === 'font' ? `${file}?v=${digest.slice(0, 16)}` : file,
          kind, sha256: digest, bytes: contents.length };
      }));
      if (fontRefs.size !== fonts.length || resources.some(item => item.kind === 'font' && !fontRefs.has(item.path))) {
        throw new Error('离线字体与核心样式引用不一致');
      }
      const identity = { version: project.version, entry: entry.file, standardPdf, resources };
      const workerFiles = ['sw', 'fetch', 'cache', 'pdf-catalog', 'resources'];
      const workerCode = await Promise.all(workerFiles.map(name => readFile(resolve(config.root, `src/offline/${name}.ts`))));
      const workerHash = sha256(Buffer.concat(workerCode));
      manifest = { build: sha256(JSON.stringify(identity) + workerHash).slice(0, 16), ...identity };
      await writeFile(resolve(out, 'offline-resources.json'), JSON.stringify(manifest, null, 2) + '\n');
      await rm(input);
      return 'export default ' + JSON.stringify(manifest);
    },
  };
  const coreOnly: ManifestTransform = () => ({ manifest: manifest.resources.filter(item => item.kind === 'core')
    .map(item => ({ url: item.path, revision: item.sha256!, size: item.bytes!,
      integrity: 'sha256-' + Buffer.from(item.sha256!, 'hex').toString('base64') })) });
  return { viteManifest, buildPlugin, workerPlugin, coreOnly };
}
