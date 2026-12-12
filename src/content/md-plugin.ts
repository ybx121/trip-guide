import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { normalizePath, type Plugin } from 'vite';
import { readRepository, isRaster, sectionHtml } from './repository';
import { publishedInk } from './published-ink';

const moduleId = 'virtual:trip-guide';
const resolvedId = '\0' + moduleId;

export function tripContent(): Plugin {
  let root: string;
  let publicDir: string;
  let base: string;
  let isBuild: boolean;
  return {
    name: 'trip-guide-content',
    configResolved(config) {
      root = config.root;
      publicDir = config.publicDir;
      base = config.base;
      isBuild = config.command === 'build';
    },
    resolveId(id) { if (id === moduleId) return resolvedId; },
    configureServer(server) {
      const content = normalizePath(resolve(root, 'content'));
      server.watcher.add(content);
      // New and removed files are dependencies of the collection, too.
      const refresh = (file: string) => {
        if (!normalizePath(file).startsWith(content + '/')) return;
        const module = server.moduleGraph.getModuleById(resolvedId);
        if (module) server.moduleGraph.invalidateModule(module);
        server.ws.send({ type: 'full-reload', path: '*' });
      };
      server.watcher.on('add', refresh).on('unlink', refresh);
    },
    handleHotUpdate({ file, server }) {
      if (!normalizePath(file).startsWith(normalizePath(resolve(root, 'content')) + '/')) return;
      const module = server.moduleGraph.getModuleById(resolvedId);
      if (module) server.moduleGraph.invalidateModule(module);
      server.ws.send({ type: 'full-reload', path: '*' });
      return [];
    },
    load(id) {
      if (id !== resolvedId) return;
      const { trips, issues } = readRepository(root);
      const describe = ({ file, line, message }: typeof issues[number]) =>
        `${relative(root, file)}${line ? ':' + line : ''} ${message}`;
      const errors = issues.filter(issue => issue.level === 'error');
      for (const issue of issues.filter(issue => issue.level === 'warning')) this.warn(describe(issue));
      if (errors.length) this.error(errors.map(describe).join('\n'));

      const imports = new Map<string, string>();
      const image = (path?: string) => {
        if (!path) return 'undefined';
        const existing = imports.get(path);
        if (existing) return existing;
        const name = 'asset' + imports.size;
        imports.set(path, name);
        return name;
      };
      const baselines: ReturnType<typeof publishedInk> = isBuild
        ? publishedInk(root, new Set(trips.map(trip => trip.meta.id))) : new Map();
      for (const { fileName, source } of baselines.values()) this.emitFile({ type: 'asset', fileName, source });
      const pdfs = (trip: string) => {
        const directory = resolve(publicDir, 'pdf', trip);
        if (!publicDir || !existsSync(directory)) return [];
        return readdirSync(directory, { withFileTypes: true }).flatMap(file => {
          if (!file.isFile() || !/\.pdf$/i.test(file.name)) return [];
          const revision = createHash('sha256').update(readFileSync(resolve(directory, file.name))).digest('hex').slice(0, 16);
          return [`${base}pdf/${trip}/${encodeURIComponent(file.name)}?v=${revision}`];
        }).sort();
      };
      const payload = trips.map(trip => {
        const baseline = baselines.get(trip.meta.id);
        const info = { publishedInk: baseline && base + baseline.fileName, pdfs: pdfs(trip.meta.id), meta: trip.meta, budget: trip.budget };
        const sections = trip.sections.map(section => `{meta:${JSON.stringify(section.meta)},cover:${image(section.coverPath)},html:${JSON.stringify(sectionHtml(section))},blockIds:${JSON.stringify(section.blockIds)},images:[${section.imagePaths.map(image).join(',')}]}`);
        return `{...${JSON.stringify(info)},cover:${image(trip.coverPath)},sections:[${sections.join(',')}]}`;
      });
      const modules = [...imports].map(([path, name]) => {
        this.addWatchFile(path);
        const url = '/' + normalizePath(relative(root, path));
        return isRaster(path)
          ? `import ${name}Raw from ${JSON.stringify(url + '?w=800;1600&format=webp&as=metadata')};\nconst ${name} = responsive(${name}Raw);`
          : `import ${name}Raw from ${JSON.stringify(url + '?url')};\nconst ${name} = {src:${name}Raw,srcset:'',variants:[${name}Raw],width:0,height:0};`;
      });
      for (const trip of trips) {
        this.addWatchFile(resolve(root, 'content', trip.meta.id, 'trip.yaml'));
        const budget = resolve(root, 'content', trip.meta.id, 'budget.yaml');
        if (existsSync(budget)) this.addWatchFile(budget);
        for (const section of trip.sections) this.addWatchFile(section.path);
      }
      return `function responsive(value) {
        const variants = (Array.isArray(value) ? value : [value]).sort((a, b) => a.width - b.width);
        const { src, width, height } = variants[0];
        return { src, width, height, variants: variants.map(item => item.src), srcset: variants.map(item => item.src + ' ' + item.width + 'w').join(', ') };
      }\n${modules.join('\n')}\nexport default [${payload.join(',')}];`;
    },
  };
}
