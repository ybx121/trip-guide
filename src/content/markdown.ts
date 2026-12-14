import matter from 'gray-matter';
import MarkdownIt from 'markdown-it';
import attrs from 'markdown-it-attrs';
import spans from 'markdown-it-bracketed-spans';
import container from 'markdown-it-container';
import taskLists from 'markdown-it-task-lists';
import { parseFragment, serialize, type DefaultTreeAdapterTypes } from 'parse5';
import { parse } from 'yaml';
import { categories, idPattern, sectionSchema, type Budget, type Section, type Trip } from './schema';
import { componentAttributes, renderComponent, transitModeNames } from './components';

type Token = ReturnType<InstanceType<typeof MarkdownIt>['parse']>[number];
type Element = DefaultTreeAdapterTypes.Element;
type Parent = DefaultTreeAdapterTypes.ParentNode;
type Child = DefaultTreeAdapterTypes.ChildNode;
export type Issue = { level: 'error' | 'warning'; message: string; line?: number };
type Block = { id: string; line: number; kind: 'heading' | 'container' | 'checklist' };
type Reference = { kind: 'link' | 'image'; node: Element; value: string };
const open = 'container_trip_open';
const close = 'container_trip_close';
const md = new MarkdownIt({ html: true, linkify: true })
  .use(spans).use(attrs).use(container, 'trip', { validate: params => /^\s*[a-z][\w-]*(?=\s|$)/i.test(params) })
  .use(taskLists, { enabled: true, label: true });
const allowedAttrs = new Set(['id', 'class', 'lang', 'title', 'width', 'height', 'loading', 'target', 'rel']);
const stripComments = (value: string) => value.replace(/<!--[\s\S]*?-->/g, '');

export const getAttribute = (node: Element, name: string) => node.attrs.find(attr => attr.name === name)?.value;
export function setAttribute(node: Element, name: string, value: string) {
  const attr = node.attrs.find(attr => attr.name === name);
  if (attr) attr.value = value;
  else node.attrs.push({ name, value });
}
function isElement(node: Child): node is Element { return 'tagName' in node; }

export function elements(parent: Parent): Element[] {
  return parent.childNodes.flatMap(node => isElement(node) ? [node, ...elements(node)] : []);
}

function nodeText(node: Parent): string {
  return node.childNodes.map(child => 'value' in child ? child.value : isElement(child) ? nodeText(child) : '').join('');
}

function plain(value: string) {
  return md.utils.escapeHtml(value);
}

function formatPhrases(body: string, locale: string) {
  const fragment = parseFragment(body);
  for (const table of elements(fragment).filter(node => node.tagName === 'table')) {
    let filled = false;
    for (const tbody of table.childNodes.filter(node => isElement(node) && node.tagName === 'tbody') as Element[]) {
      tbody.childNodes = tbody.childNodes.filter(row => {
        if (!isElement(row) || row.tagName !== 'tr') return true;
        const [, local, pronunciation] = row.childNodes.filter(isElement);
        const text = local && nodeText(local).trim();
        if (!text) return false;
        filled = true;
        setAttribute(local, 'lang', locale);
        const display = parseFragment(`<button class="phrase-button" type="button" data-phrase="${plain(text)}" data-pronunciation="${plain(pronunciation ? nodeText(pronunciation).trim() : '')}">${serialize(local)}</button>`);
        local.childNodes = display.childNodes;
        return true;
      });
    }
    if (!filled && table.parentNode) table.parentNode.childNodes = table.parentNode.childNodes.filter(node => node !== table);
  }
  return serialize(fragment);
}

function readAttrs(info: string, original: NonNullable<Token['attrs']>, warn: (message: string) => void) {
  const parsed: Record<string, string> = Object.fromEntries(original.map(([key, value]) => [key, String(value)]));
  const name = info.trim().split(/[\s{]/)[0];
  const tail = info.trim().slice(name.length).trim();
  if (!tail) return { name, parsed };
  if (!tail.startsWith('{') || !tail.endsWith('}')) {
    warn(`容器 ${name} 的属性应放在花括号内`);
    return { name, parsed };
  }
  const matcher = /(?:([#.])([\w-]+)|([\w-]+)(?:=(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s"'{}]+)?))?)(?=\s|$)/gy;
  const source = tail.slice(1, -1).trim();
  let offset = 0;
  while (offset < source.length) {
    matcher.lastIndex = offset;
    const match = matcher.exec(source);
    if (!match) {
      warn(`无法解析容器 ${name} 的属性：${source.slice(offset)}`);
      break;
    }
    const [, prefix, short, key, double, single, bare] = match;
    if (prefix === '#') parsed.id = short;
    else if (prefix === '.') parsed.class = [parsed.class, short].filter(Boolean).join(' ');
    else parsed[key] = (double ?? single ?? bare ?? '').replace(/\\(["'\\])/g, '$1').trim();
    offset = matcher.lastIndex + (source.slice(matcher.lastIndex).match(/^\s+/)?.[0].length ?? 0);
  }
  return { name, parsed };
}

export function compileMarkdown(source: string, trip: Trip, budget?: Budget) {
  const file = matter(source, { engines: { yaml: parse } });
  const meta = sectionSchema.parse(file.data);
  const lines = file.content.split('\n');
  const offset = source.split('\n').length - lines.length;
  const issues: Issue[] = [];
  const blocks: Block[] = [];
  const tokens = md.parse(file.content, {});
  const containers = new Map<Token, ReturnType<typeof readAttrs>>();
  const report = (level: Issue['level'], message: string, line?: number) => issues.push({ level, message, line });
  const addBlock = (id: string, line: number, kind: Block['kind']) => {
    blocks.push({ id, line, kind });
    const label = kind === 'checklist' ? '清单事项 ID' : '块 ID';
    if (id && !idPattern.test(id)) report('error', `${label} 格式无效：${id}`, line + 1);
    if (!id) report('error', `缺少${label}`, line + 1);
  };

  for (const token of tokens) {
    const line = (token.map?.[0] ?? 0) + offset;
    const warn = (message: string) => report('warning', message, line + 1);
    if (token.type === open) {
      const { name, parsed } = readAttrs(token.info, token.attrs ?? [], warn);
      containers.set(token, { name, parsed });
      addBlock(parsed.id ?? '', line, 'container');
      const recognized = Object.hasOwn(componentAttributes, name);
      if (!recognized) warn(`未知容器：${name}`);
      const keys: readonly string[] = recognized ? componentAttributes[name as keyof typeof componentAttributes] : [];
      Object.keys(parsed).filter(key => !['id', 'class', 'lang', ...keys].includes(key))
        .forEach(key => warn(`未知属性：${name}.${key}`));
      if (name === 'transit' && parsed.mode && !transitModeNames.includes(parsed.mode)) warn(`未知交通方式：${parsed.mode}`);
      if (name === 'notes' && parsed.lines && (!/^\d+$/.test(parsed.lines) || +parsed.lines < 1 || +parsed.lines > 100)) warn('笔记行数须为 1–100');
      if (name === 'budget' && parsed.cat && !categories.some(cat => cat === parsed.cat)) warn(`未知预算分类：${parsed.cat}`);
    } else if (token.type === 'heading_open' && ['h2', 'h3'].includes(token.tag)) {
      // Setext headings use the heading text line for automatic repairs.
      addBlock(String(token.attrGet('id') ?? ''), line, 'heading');
      token.attrSet('data-block', '');
    }
    const inspect = (part: Token) => {
      for (const [key] of part.attrs ?? []) {
        if (!allowedAttrs.has(key) && !/^(aria-|data-)|^(src|alt|href|start)$/.test(key)) warn(`未知属性：${key}`);
      }
      for (const child of part.children ?? []) inspect(child);
    };
    if (token.type !== open) inspect(token);
  }

  const budgetDays = [...containers.values()].flatMap(({ name, parsed }) =>
    (name === 'budget' || name === 'summary') && parsed.day ? [parsed.day] : []);

  const filtered: Token[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.type === 'list_item_open' && token.map) {
      const item = lines.slice(...token.map).join('\n');
      if (/^\s*[-+*]\s+\[[ xX]\]\s+<!--/.test(item) && /^\s*[-+*]\s+\[[ xX]\]\s*$/.test(stripComments(item))) {
        while (index + 1 < tokens.length) {
          index++;
          if (tokens[index].type === 'list_item_close' && tokens[index].level === token.level) break;
        }
        continue;
      }
      if (String(token.attrGet('class')).split(' ').includes('task-list-item')) {
        const [start] = token.map;
        const markers = [...lines[start].matchAll(/<!--\s*check:([^<>]*?)\s*-->/g)];
        if (markers.length > 1) report('error', '每个清单事项只能有一个 ID', start + offset + 1);
        const id = markers[0]?.[1] ?? '';
        addBlock(id, start + offset, 'checklist');
        if (id) token.attrSet('data-check-id', id);
      }
    }
    if (token.type === 'html_block') {
      token.content = stripComments(token.content);
      if (!token.content.trim()) continue;
    }
    if (token.type === 'inline') {
      token.children = token.children?.filter(child => child.type !== 'html_inline' || !child.content.startsWith('<!--')) ?? null;
    }
    const previous = filtered.at(-1);
    if (token.nesting === -1 && previous?.level === token.level && previous.nesting === 1 &&
        ['bullet_list_close', 'ordered_list_close'].includes(token.type)) filtered.pop();
    else filtered.push(token);
  }

  const boundaries = new Map<Token, number>();
  const pending: Token[] = [];
  filtered.forEach((token, index) => {
    if (token.type === open) pending.push(token);
    if (token.type === close) {
      const opening = pending.pop();
      if (opening) boundaries.set(opening, index);
    }
  });
  const nextPlaces = new Map<Token, Record<string, string> | undefined>();
  let nextPlace: Record<string, string> | undefined;
  for (const token of [...filtered].reverse()) {
    const data = containers.get(token);
    if (data?.name === 'spot' && (data.parsed.local || data.parsed.addr)) nextPlace = data.parsed;
    if (data?.name === 'transit') nextPlaces.set(token, nextPlace);
  }

  function render(from: number, to: number): string {
    const output: Token[] = [];
    for (let index = from; index < to; index++) {
      const token = filtered[index];
      const data = containers.get(token);
      const end = boundaries.get(token);
      if (!data || end === undefined) {
        output.push(token);
        continue;
      }
      const { name, parsed } = data;
      let body = render(index + 1, end);
      if (name === 'phrases') body = formatPhrases(body, trip.locale);
      token.type = 'html_block';
      token.content = renderComponent(name, parsed, body, { trip, section: meta, budget, nextSpot: nextPlaces.get(token) });
      output.push(token);
      index = end;
    }
    return md.renderer.render(output, md.options, {});
  }

  const fragment = parseFragment(render(0, filtered.length));
  const blockIds: string[] = [];
  const checklistIds = blocks.filter(block => block.kind === 'checklist' && block.id).map(block => block.id);
  const references: Reference[] = [];
  for (const node of elements(fragment)) {
    const id = getAttribute(node, 'id');
    if (id) {
      if (blockIds.includes(id)) report('error', `重复块 ID：${id}`);
      if (!idPattern.test(id) && !blocks.some(block => block.id === id)) report('error', `块 ID 格式无效：${id}`);
      blockIds.push(id);
    }
    if (['h2', 'h3'].includes(node.tagName) && getAttribute(node, 'data-block') === undefined) {
      if (id) setAttribute(node, 'data-block', '');
      else report('error', 'HTML 标题缺少 id 属性');
    }
    if (node.tagName === 'img') references.push({ kind: 'image', node, value: getAttribute(node, 'src') ?? '' });
    if (node.tagName === 'a') {
      const href = getAttribute(node, 'href');
      if (href !== undefined) references.push({ kind: 'link', node, value: href });
    }
  }
  return { meta, fragment, blockIds, checklistIds, references, blocks, issues, budgetDays };
}

export type MarkdownSection = ReturnType<typeof compileMarkdown>;
export type { Section };
