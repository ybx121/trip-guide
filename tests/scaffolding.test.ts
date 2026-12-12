import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { check } from '../scripts/check';
import { scaffold } from '../scripts/new';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'trip-guide-test-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

function makeTrip() {
  return scaffold(['trip', 'sample', '测试：行李 #2', '--days', '2', '--start', '2028-02-28', '--locale', 'ko', '--currency', 'KRW'], root);
}

it('从模板生成旅行、跨闰日追加日程并写入自定义章节', () => {
  const folder = makeTrip();
  expect(readdirSync(join(folder, 'sections'))).toEqual(['00-prep.md', '01-day1.md', '02-day2.md', '99-appendix.md']);
  const added = scaffold(['day', 'sample', '3'], root);
  expect(readFileSync(added, 'utf8')).toContain('date: 2028-03-01');
  const custom = scaffold(['section', 'sample', 'custom', '自定义: #章节'], root);
  expect(readFileSync(custom, 'utf8')).toContain('title: "自定义: #章节"');
  const { trips: [trip], issues } = check(root);
  expect(issues).toEqual([]);
  expect(trip.meta).toMatchObject({ name: '测试：行李 #2', maps: 'naver', dates: ['2028-02-28', '2028-03-01'] });
  expect(trip.sections.map(section => section.meta.id)).toEqual(['prep', 'day-1', 'day-2', 'day-3', 'custom', 'appendix']);
});

it('拒绝重复创建、路径穿越和非法天数，原文件保留', () => {
  const folder = makeTrip();
  const yaml = join(folder, 'trip.yaml');
  const prior = readFileSync(yaml, 'utf8');
  expect(makeTrip).toThrow('旅行目录已存在');
  expect(() => scaffold(['day', 'sample', '2'], root)).toThrow();
  expect(() => scaffold(['day', 'sample', '99'], root)).toThrow('天数');
  expect(() => scaffold(['section', '../sample', 'bad', '测试'], root)).toThrow('旅行标识');
  expect(readFileSync(yaml, 'utf8')).toBe(prior);
});
