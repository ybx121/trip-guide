import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { publishedInk } from '../src/content/published-ink';
import { makeBackup, newStrokeId, type Stroke } from '../src/ink/schema';
import { annotationViolations } from '../scripts/check-annotations';

function fixtureStroke(): Stroke {
  return {
    id: newStrokeId(), anchor: 'd1-notes', tool: 'pen', color: 'blue', size: 4, font: 'sans',
    pts: [500, 640, 50, 800, 670, 55], t: 1_800_000_000_000,
  };
}

function backupFixture() {
  return makeBackup('sample', { 'day-1': { strokes: [fixtureStroke()], deleted: [] } },
    new Date('2026-12-12T00:00:00Z'));
}

let root: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const head = () => git('rev-parse', 'HEAD');
function commit(title: string) {
  git('add', '--all');
  git('commit', '-m', title);
  return head();
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'trip-guide-git-'));
  git('init', '-b', 'main');
  git('config', 'user.name', 'Trip Guide Test');
  git('config', 'user.email', 'trip-guide-test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.hooksPath', '/dev/null');
  writeFileSync(join(root, 'README.md'), '测试\n');
  commit('docs: initialize fixture');
  mkdirSync(join(root, 'annotations', 'sample'), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('只输出匹配旅行且已提交的 ink.json，不把账本与未提交修改发布出去', () => {
  const source = backupFixture();
  const file = join(root, 'annotations', 'sample', 'ink.json');
  writeFileSync(file, JSON.stringify(source));
  expect(publishedInk(root, new Set(['sample'])).size).toBe(0);
  writeFileSync(join(root, 'annotations', 'sample', 'ledger.json'), '{"privateFixture":1234}');
  commit('ink: publish sample');
  writeFileSync(file, JSON.stringify({ ...source, sections: {} }));
  const assets = publishedInk(root, new Set(['sample', 'another']));
  expect([...assets.keys()]).toEqual(['sample']);
  expect(assets.get('sample')?.fileName).toMatch(/^assets\/ink-sample-[a-f0-9]{16}\.json$/);
  expect(JSON.parse(assets.get('sample')!.source)).toEqual(source);
  expect(assets.get('sample')?.source).not.toContain('privateFixture');
  expect(publishedInk(root, new Set(['another'])).size).toBe(0);
});

it('拒绝发布已提交的损坏文件', () => {
  writeFileSync(join(root, 'annotations', 'sample', 'ink.json'), 'invalid json');
  commit('ink: commit malformed fixture');
  expect(() => publishedInk(root, new Set(['sample']))).toThrow('无法发布');
});

it('检查整个提交区间，后续删除、修改标题外的路径均不会绕过规则', () => {
  const base = head();
  const file = join(root, 'annotations', 'sample', 'ink.json');
  writeFileSync(file, JSON.stringify(backupFixture()));
  const rejected = commit('feat: add sample');
  rmSync(file);
  commit('ink: remove sample');
  expect(annotationViolations(root, head(), base)).toEqual([{
    commit: rejected, subject: 'feat: add sample', files: ['annotations/sample/ink.json'],
  }]);
  expect(annotationViolations(root, head(), rejected)).toEqual([]);
  expect(annotationViolations(root, head())).toHaveLength(1);
});

it('允许普通合并引入已经用 ink 前缀提交的笔迹', () => {
  const base = head();
  git('switch', '-c', 'sample-ink');
  writeFileSync(join(root, 'annotations', 'sample', 'ink.json'), JSON.stringify(backupFixture()));
  commit('ink: publish sample');
  git('switch', 'main');
  writeFileSync(join(root, 'README.md'), '独立的内容修改\n');
  commit('docs: update fixture');
  git('merge', '--no-ff', '-m', 'Merge sample data', 'sample-ink');
  expect(annotationViolations(root, head(), base)).toEqual([]);
});
