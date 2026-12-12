import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse, parseDocument } from 'yaml';
import matter from 'gray-matter';
import { date, idPattern, locales, tripSchema } from '../src/content/schema';

const project = fileURLToPath(new URL('..', import.meta.url));
const regions = {
  ko: { timezone: 'Asia/Seoul', maps: 'naver' },
  ja: { timezone: 'Asia/Tokyo', maps: 'google' },
  es: { timezone: 'Europe/Madrid', maps: 'google' },
  en: { timezone: 'Europe/London', maps: 'google' },
};

function template(name: string, values: Record<string, string>) {
  return readFileSync(join(project, 'templates', name), 'utf8').replace(/{{(\w+)}}/g, (_match, key: string) => {
    if (!(key in values)) throw new Error(`模板参数缺失：${key}`);
    return values[key];
  });
}

function dayCount(value: string | undefined) {
  if (!value || !/^[1-9]\d?$/.test(value) || Number(value) > 98) throw new Error('天数须为 1–98 的整数');
  return Number(value);
}

function shiftDay(start: string, offset: number) {
  const next = new Date(start + 'T00:00:00Z');
  next.setUTCDate(next.getUTCDate() + offset);
  return date.parse(next.toISOString().slice(0, 10));
}

function createDay(folder: string, day: number, start: string) {
  const file = join(folder, `${String(day).padStart(2, '0')}-day${day}.md`);
  writeFileSync(file, template('sections/day.md', { n: String(day), date: shiftDay(start, day - 1) }), { flag: 'wx' });
  return file;
}

export function scaffold(args: string[], root = project) {
  const [command, slug, ...rest] = args;
  if (!slug || !idPattern.test(slug)) throw new Error('旅行标识须为小写字母开头的短标识');
  const content = join(root, 'content');
  const trip = join(content, slug);
  const metaFile = join(trip, 'trip.yaml');
  const sections = join(trip, 'sections');

  if (command === 'trip') {
    const [name, ...pairs] = rest;
    if (!name?.trim() || pairs.length !== 8) throw new Error('请提供名称和 --days、--start、--locale、--currency');
    const options = new Map<string, string>();
    for (let i = 0; i < pairs.length; i += 2) {
      const [flag, value] = pairs.slice(i, i + 2);
      if (!['--days', '--start', '--locale', '--currency'].includes(flag) || options.has(flag)) {
        throw new Error(`未知或重复选项：${flag}`);
      }
      options.set(flag, value);
    }
    const days = dayCount(options.get('--days'));
    const start = date.parse(options.get('--start'));
    const end = shiftDay(start, days - 1);
    const locale = locales.find(value => value === options.get('--locale'));
    if (!locale) throw new Error('locale 须为 ko、ja、es 或 en');
    const currency = options.get('--currency') ?? '';
    if (!/^[A-Z]{3}$/.test(currency)) throw new Error('currency 须为三个大写字母');
    const yaml = template('trip/trip.yaml', { slug, name: JSON.stringify(name.trim()), start, end, locale, currency, ...regions[locale] });
    tripSchema.parse(parse(yaml));
    if (existsSync(trip)) throw new Error(`旅行目录已存在：${slug}`);
    mkdirSync(content, { recursive: true });
    const staging = mkdtempSync(join(content, '.new-'));
    try {
      const folder = join(staging, 'sections');
      mkdirSync(folder);
      mkdirSync(join(staging, 'images'));
      writeFileSync(join(staging, 'images', '.gitkeep'), '');
      writeFileSync(join(staging, 'trip.yaml'), yaml);
      writeFileSync(join(staging, 'budget.yaml'), template('trip/budget.yaml', { currency }));
      writeFileSync(join(folder, '00-prep.md'), template('sections/prep.md', {}));
      for (let day = 1; day <= days; day++) createDay(folder, day, start);
      writeFileSync(join(folder, '99-appendix.md'), template('sections/appendix.md', {}));
      renameSync(staging, trip);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
    return trip;
  }

  if (command === 'day' && rest.length === 1) {
    const day = dayCount(rest[0]);
    if (!existsSync(metaFile)) throw new Error(`旅行不存在：${slug}`);
    return appendDay(trip, sections, metaFile, day);
  }
  if (command === 'section' && rest.length === 2) {
    if (!existsSync(metaFile)) throw new Error(`旅行不存在：${slug}`);
    const [id, title] = rest;
    if (!idPattern.test(id) || /^(prep|appendix|day-\d+)$/.test(id)) throw new Error('无效或保留的章节标识');
    if (!title.trim()) throw new Error('请提供章节标题');
    assertNewSectionId(sections, id);
    const file = join(sections, `98-section-${id}.md`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, template('sections/blank.md', { id, title: JSON.stringify(title.trim()) }), { flag: 'wx' });
    return file;
  }
  throw new Error('用法：new trip <slug> <name> --days <n> --start <日期> --locale <语言> --currency <货币>，或 new day <slug> <n>，或 new section <slug> <id> <title>');
}

function appendDay(trip: string, sections: string, metaFile: string, day: number) {
  // Serialize date changes when two scaffold commands run against the same trip.
  const lock = join(trip, '.new-day');
  try { mkdirSync(lock); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('此旅行正在添加日程，请稍后重试');
    throw error;
  }
  try {
    const raw = readFileSync(metaFile, 'utf8');
    const meta = tripSchema.parse(parse(raw));
    if (!meta.dates) throw new Error('请先在 trip.yaml 中设定旅行日期');
    const [start, end] = meta.dates;
    const nextDate = shiftDay(start, day - 1);
    assertNewSectionId(sections, `day-${day}`);
    mkdirSync(sections, { recursive: true });
    const file = createDay(sections, day, start);
    if (nextDate > end) {
      try {
        const document = parseDocument(raw);
        document.set('dates', document.createNode([start, nextDate], { flow: true }));
        const staged = join(lock, 'trip.yaml');
        writeFileSync(staged, document.toString());
        renameSync(staged, metaFile);
      } catch (error) {
        rmSync(file);
        throw error;
      }
    }
    return file;
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

function assertNewSectionId(folder: string, id: string) {
  if (!existsSync(folder)) return;
  for (const file of readdirSync(folder).filter(name => name.endsWith('.md'))) {
    if (matter(readFileSync(join(folder, file), 'utf8'), { engines: { yaml: parse } }).data.id === id) {
      throw new Error(`章节已存在：${id}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(`已创建 ${scaffold(process.argv.slice(2))}`); }
  catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
}
