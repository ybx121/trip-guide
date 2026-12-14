import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parse } from 'yaml';
import { serialize } from 'parse5';
import { compileMarkdown, setAttribute, type Issue, type MarkdownSection } from './markdown';
import { legacyChecklistLabel } from './checklist';
import { budgetSchema, idPattern, tripSchema, type Budget, type Trip } from './schema';

export type FileIssue = Issue & { file: string };
type SectionFile = MarkdownSection & { path: string; source: string; coverPath?: string; imagePaths: string[] };
type TripDirectory = { meta: Trip; sections: SectionFile[]; coverPath?: string; budget?: Budget; checklistAliases: Record<string, string> };

const raster = /\.(?:jpg|jpeg|png|webp|avif|tiff?|gif|heif)$/i;
const supportedImage = new RegExp(raster.source + '|\\.svg$', 'i');
export const isRaster = (path: string) => raster.test(path);
const external = /^(?:[a-z][\w+.-]*:|\/\/)/i;
const sectionRoute = (trip: string, section: string, anchor = '') =>
  `#/${trip}/${section}${anchor ? '#' + anchor : ''}`;

export function readRepository(root: string, { scanInk = false, scanImages = false } = {}) {
  const issues: FileIssue[] = [];
  const trips: TripDirectory[] = [];
  const content = join(root, 'content');
  const canonicalContent = realpathSync(content);
  const usedImages = new Set<string>();
  const bySectionFile = new Map<string, { trip: string; section: SectionFile }>();
  const error = (file: string, message: string) => issues.push({ file, message, level: 'error' });
  const warn = (file: string, message: string) => issues.push({ file, message, level: 'warning' });
  const decode = (value: string) => {
    try { return decodeURIComponent(value); } catch { return value; }
  };

  function image(file: string, value: string, allowRemote: boolean) {
    if (allowRemote && /^(https?:)?\/\//i.test(value)) {
      warn(file, `远程图片不包含在离线包中：${value}`);
      return undefined;
    }
    const path = resolve(dirname(file), decode(value));
    const withinContent = (directory: string, candidate: string) => {
      const rel = relative(directory, candidate);
      return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
    };
    if (!value || external.test(value) || isAbsolute(value) || !withinContent(content, path) ||
        !supportedImage.test(path) || !existsSync(path) || !statSync(path).isFile() || !withinContent(canonicalContent, realpathSync(path))) {
      error(file, `无效或找不到图片：${value || '缺少路径'}`);
      return undefined;
    }
    usedImages.add(realpathSync(path));
    return path;
  }

  for (const item of readdirSync(content, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    if (!item.isDirectory() || item.name.startsWith('.')) continue;
    const folder = join(content, item.name);
    const tripFile = join(folder, 'trip.yaml');
    const budgetFile = join(folder, 'budget.yaml');
    const sectionsDir = join(folder, 'sections');
    const sections: SectionFile[] = [];
    const blocks = new Map<string, string>();
    const checklistIds = new Set<string>();
    const checklistAliases: Record<string, string> = {};
    try {
      const meta = tripSchema.parse(parse(readFileSync(tripFile, 'utf8')));
      if (meta.id !== item.name) error(tripFile, '旅行 id 必须与目录名一致');
      const coverPath = meta.cover ? image(tripFile, meta.cover, false) : undefined;
      let budget: Budget | undefined;
      if (existsSync(budgetFile)) {
        try { budget = budgetSchema.parse(parse(readFileSync(budgetFile, 'utf8'))); }
        catch (cause) { error(budgetFile, String(cause)); }
      }

      trips.push({ meta, sections, coverPath, budget, checklistAliases });
      const ids = new Set<string>();
      if (existsSync(sectionsDir)) {
        for (const name of readdirSync(sectionsDir).filter(name => name.endsWith('.md')).sort()) {
          const path = join(sectionsDir, name);
          try {
            const source = readFileSync(path, 'utf8');
            const compiled = compileMarkdown(source, meta, budget);
            const id = compiled.meta.id;
            if (['ledger', 'print', 'all'].includes(id)) error(path, '这个章节 ID 保留给应用功能');
            if (ids.has(id)) error(path, `重复章节 ID：${id}`);
            ids.add(id);
            const section: SectionFile = { ...compiled, path, source, imagePaths: [] };
            for (const issue of compiled.issues) issues.push({ ...issue, file: path });
            for (const id of new Set(compiled.blockIds)) {
              const existing = blocks.get(id);
              if (existing) error(path, `重复块 ID：${id} 已在 ${relative(root, existing)} 使用`);
              blocks.set(id, path);
            }
            for (const id of compiled.checklistIds) {
              if (checklistIds.has(id)) error(path, `重复清单事项 ID：${id}`);
              checklistIds.add(id);
            }
            if (section.meta.cover) section.coverPath = image(path, section.meta.cover, false);
            sections.push(section);
            bySectionFile.set(path, { trip: meta.id, section });
          } catch (cause) { error(path, String(cause)); }
        }
      }

      const aliasesFile = join(folder, 'checklist-aliases.json');
      if (existsSync(aliasesFile)) {
        try {
          const entries: unknown = JSON.parse(readFileSync(aliasesFile, 'utf8'));
          if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw new Error('旧清单映射须为对象');
          for (const [key, id] of Object.entries(entries)) {
            if (legacyChecklistLabel(key) === undefined || typeof id !== 'string' || !idPattern.test(id)) {
              throw new Error(`旧清单映射无效：${key}`);
            }
            // A retired item's ID remains reserved for its historical key.
            checklistAliases[key] = id;
          }
        } catch (cause) { error(aliasesFile, String(cause)); }
      }
      for (const id of checklistIds) {
        if (blocks.has(id)) error(blocks.get(id)!, `清单事项 ID 与块 ID 重复：${id}`);
      }

      if (meta.sections) {
        const order = meta.sections;
        if (new Set(order).size !== order.length) error(tripFile, '章节顺序含有重复 ID');
        for (const id of order) {
          if (!ids.has(id)) error(tripFile, `章节顺序引用了不存在的章节：${id}`);
        }
        const position = (id: string) => order.includes(id) ? order.indexOf(id) : order.length;
        sections.sort((a, b) => position(a.meta.id) - position(b.meta.id));
      }

      const dayExists = (day: string) => /^day-[1-9]\d*$/.test(day) && ids.has(day);
      const budgetIds = new Set<string>();
      for (const item of budget?.items ?? []) {
        if (budgetIds.has(item.id)) error(budgetFile, `重复预算 ID：${item.id}`);
        budgetIds.add(item.id);
        if (item.day && !dayExists(item.day)) error(budgetFile, `预算引用了不存在的日程：${item.day}`);
      }
      for (const section of sections) {
        for (const day of section.budgetDays) {
          if (!dayExists(day)) error(section.path, `预算组件引用了不存在的日程：${day}`);
        }
      }
      if (scanInk) {
        const ink = join(root, 'annotations', item.name, 'ink.json');
        if (existsSync(ink)) {
          try {
            const sectionsById = new Map(sections.map(section => [section.meta.id, section]));
            const data = JSON.parse(readFileSync(ink, 'utf8'));
            for (const [id, entry] of Object.entries(data.sections ?? {})) {
              const { strokes = [], deleted = [] } = entry as { strokes?: { id: string; anchor: string }[]; deleted?: string[] };
              const anchors = sectionsById.get(id)?.blockIds;
              const orphaned = strokes.filter(stroke => !deleted.includes(stroke.id) &&
                (!anchors || (stroke.anchor !== '__top' && !anchors.includes(stroke.anchor))));
              if (orphaned.length) warn(ink, `${id} 有 ${orphaned.length} 笔找不到原来的内容块`);
            }
          } catch { warn(ink, '无法读取手写备份以检查块 ID'); }
        }
      }
    } catch (cause) { error(tripFile, String(cause)); }
  }

  for (const trip of trips) {
    for (const section of trip.sections) {
      for (const reference of section.references) {
        const href = reference.value;
        if (reference.kind === 'image') {
          const path = image(section.path, href, true);
          if (path) {
            if (!section.imagePaths.includes(path)) section.imagePaths.push(path);
            setAttribute(reference.node, 'data-trip-image', String(section.imagePaths.indexOf(path)));
          }
          if (path || /^(https?:)?\/\//i.test(href)) setAttribute(reference.node, 'loading', 'lazy');
          continue;
        }
        if (external.test(href) || ['#', '#/', ''].includes(href)) continue;
        let target = { trip: trip.meta.id, section };
        let fragment = '';
        if (href.startsWith('#/')) {
          const [route, rawAnchor] = href.slice(2).split('#', 2);
          const [slug, id, extra] = route.split('/').map(decode);
          const destination = trips.find(entry => entry.meta.id === slug);
          const page = destination?.sections.find(entry => entry.meta.id === id);
          if (extra !== undefined || !destination || (id !== undefined && !page) || (rawAnchor && !page)) {
            error(section.path, `找不到内部章节：${href}`);
            continue;
          }
          if (!page) continue;
          target = { trip: slug, section: page };
          fragment = decode(rawAnchor ?? '');
        } else {
          const [path, rawAnchor] = href.split('#', 2);
          fragment = decode(rawAnchor ?? '');
          if (path) {
            const lookup = bySectionFile.get(resolve(dirname(section.path), decode(path)));
            if (!lookup) {
              error(section.path, `找不到内部章节：${href}`);
              continue;
            }
            target = lookup;
          }
        }
        if (fragment && (!idPattern.test(fragment) || !target.section.blockIds.includes(fragment))) {
          error(section.path, `找不到内部锚点：${href}`);
          continue;
        }
        setAttribute(reference.node, 'href', sectionRoute(target.trip, target.section.meta.id, fragment));
      }
    }
  }
  function checkImages(directory: string) {
    if (!existsSync(directory)) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        checkImages(path);
      } else if (entry.isFile() && supportedImage.test(path)) {
        if (statSync(path).size > 5 * 1024 * 1024) warn(path, '原图大于 5 MiB');
        if (!usedImages.has(realpathSync(path))) warn(path, '当前旅行内容未引用此图片');
      }
    }
  }
  if (scanImages) {
    for (const trip of trips) checkImages(join(content, trip.meta.id, 'images'));
  }
  return { trips, issues };
}

export const sectionHtml = (section: SectionFile) => serialize(section.fragment);
