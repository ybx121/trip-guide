import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { check } from '../scripts/check';
import { scaffold } from '../scripts/new';

let root: string;
let trip: string;
let day: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'trip-guide-check-'));
  trip = scaffold(['trip', 'sample', '测试', '--days', '1', '--start', '2027-04-10', '--locale', 'ko', '--currency', 'KRW'], root);
  day = join(trip, 'sections', '01-day1.md');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('自动修复缺失的 ATX、Setext 标题和组件 ID，保持旧 ID 并且再次执行不写入', () => {
  appendFileSync(day, '\n## 新标题 ##\n\n新小节\n------\n\n::: note {.wide}\n内容\n:::\n');
  expect(check(root).issues.filter(issue => issue.message === '缺少块 ID')).toHaveLength(3);
  const fixed = check(root, true);
  expect(fixed.fixed).toBe(3);
  expect(fixed.issues).toEqual([]);
  const after = readFileSync(day, 'utf8');
  expect(after).toContain('#d1-am');
  expect(after).toMatch(/::: note \{#d1-x[a-f0-9]{12} \.wide\}/);
  expect(check(root, true).fixed).toBe(0);
  expect(readFileSync(day, 'utf8')).toBe(after);
});

it('报告跨章节重复 ID、缺失图片、无效内部链接和预算日期', () => {
  appendFileSync(day, '\n## 重复 ID {#prep-docs}\n\n![图片](../images/no.png)\n\n[链接](00-prep.md#nope)\n');
  writeFileSync(join(trip, 'budget.yaml'), 'currency: KRW\nitems:\n - { id: a, cat: food, label: a, amount: 20, day: day-3 }\n');
  const messages = check(root).issues.map(issue => issue.message).join('\n');
  expect(messages).toMatch(/重复块 ID[\s\S]*prep-docs/);
  expect(messages).toContain('../images/no.png');
  expect(messages).toContain('找不到内部锚点');
  expect(messages).toContain('预算引用了不存在的日程');
});

it('接受 Markdown 相对链接并改写为站内路由', () => {
  appendFileSync(day, '\n[准备](00-prep.md#prep-docs) · [上午](#d1-am)\n');
  const { trips: [trip], issues } = check(root);
  expect(issues).toEqual([]);
  const links = trip.sections[1].references.map(ref => ref.node.attrs.find(attr => attr.name === 'href')?.value);
  expect(links).toEqual(['#/sample/prep#prep-docs', '#/sample/day-1#d1-am']);
});

it('检查 YAML 和 frontmatter 的结构', () => {
  writeFileSync(day, '---\nid: 2\ntab: D1\n---\n');
  writeFileSync(join(trip, 'budget.yaml'), 'currency: krw\nitems: {}\n');
  expect(check(root).issues.filter(issue => issue.level === 'error')).toHaveLength(2);
});

it('提示大于 5 MiB 的原图、未引用图片和离线包无法保存的远程图片', () => {
  const big = join(trip, 'images', 'large.jpg');
  const unused = join(trip, 'images', 'unused.webp');
  writeFileSync(big, Buffer.alloc(5 * 1024 * 1024 + 1));
  writeFileSync(unused, '');
  appendFileSync(day, '\n![本地图片](../images/large.jpg)\n\n![远程图片](https://example.invalid/image.png)\n');
  const result = check(root);
  expect(result.issues.map(({ level, message }) => [level, message])).toEqual([
    ['warning', '远程图片不包含在离线包中：https://example.invalid/image.png'],
    ['warning', '原图大于 5 MiB'],
    ['warning', '当前旅行内容未引用此图片'],
  ]);
});

it('补齐清单事项 ID、忽略模板占位行，并阻止跨章节复用清单 ID', () => {
  appendFileSync(day, '\n- [ ] 一件物品\n- [x] 另一件物品 <!-- check:fixed-check -->\n- [ ] <!-- 占位 -->\n');
  expect(check(root).issues.map(issue => issue.message)).toEqual(['缺少清单事项 ID']);
  expect(check(root, true).fixed).toBe(1);
  const source = readFileSync(day, 'utf8');
  expect(source).toMatch(/一件物品 <!-- check:d1-x[a-f0-9]{12} -->/);
  expect(source).toContain('另一件物品 <!-- check:fixed-check -->');
  expect(source).toContain('- [ ] <!-- 占位 -->');
  expect(check(root, true).fixed).toBe(0);
  appendFileSync(join(trip, 'sections', '00-prep.md'), '\n- [ ] 改名后重用 <!-- check:fixed-check -->\n');
  expect(check(root).issues.map(issue => issue.message)).toContain('重复清单事项 ID：fixed-check');
});
