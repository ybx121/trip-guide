import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';

const files = ['README.md', ...readdirSync('docs', { recursive: true, encoding: 'utf8' })
  .filter(name => name.endsWith('.md')).map(name => 'docs/' + name)];
const version = /\bv\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.[1-9]\d*)?(?![\w.-])/;
const application = /^https:\/\/(?:(?:[\w-]+\.)?trip-guide-test-ybx121\.pages\.dev|trip-guide-web-test\.ybx121\.workers\.dev|ybx121\.github\.io\/trip-guide)\//;
const source = /^https:\/\/github\.com\/ybx121\/trip-guide\/(?:tree|commit|pull)\//;

it('分支、部署和构建清单的链接文字包含完整版本，同一入口的当前版本一致', () => {
  const current = new Map<string, string>();
  for (const file of files) {
    const markdown = readFileSync(file, 'utf8');
    for (const [, label, href] of markdown.matchAll(/\[([^\]\n]+)\]\(([^)\s]+)\)/g)) {
      const branch = /^(?:main\b|codex\/)/.test(label);
      if (!branch && !application.test(href) && !source.test(href)) continue;
      const context = file + ' [' + label + '](' + href + ')';
      const tag = label.match(version)?.[0] ?? '';
      expect(tag, context).not.toBe('');
      if (branch && href.startsWith('docs/releases/')) {
        const release = href.match(/^docs\/releases\/(v\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?)-/);
        expect(release?.[1], context).toBe(tag);
      }
      // A fixed URL can refer to an earlier deployment in an acceptance record.
      if (!application.test(href) || label.includes('当时')) continue;
      const url = new URL(href);
      const key = url.origin + url.pathname;
      if (!current.has(key)) current.set(key, tag);
      expect(tag, context).toBe(current.get(key));
    }
  }
  expect(current.size).toBeGreaterThan(0);
});
