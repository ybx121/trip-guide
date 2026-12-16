import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ResourceManifest } from '../src/offline/resources';
import { testReturn } from '../src/auth/test-site';

const defaultSites = ['https://ybx121.github.io/trip-guide/', testReturn];
const args = process.argv.slice(2);
const makeProbe = args[0] === '--make-probe';
const urls = makeProbe ? [] : args.length ? args : defaultSites;
const tmp = mkdtempSync(join(tmpdir(), 'trip-guide-network-'));
const output = join(tmp, 'sample');
const format = '%{http_code}\t%{remote_ip}\t%{time_namelookup}\t%{time_connect}\t%{time_appconnect}\t%{time_starttransfer}\t%{time_total}\t%{size_download}\t%{content_type}';

function sample(url: URL) {
  rmSync(output, { force: true });
  let metrics = '';
  let detail = '';
  try {
    metrics = execFileSync('curl', ['-sS', '--connect-timeout', '10', '--max-time', '45', '--output', output,
      '--write-out', format, '--', url.href], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    const result = error as { status?: number; stdout?: string; stderr?: string };
    metrics = result.stdout ?? '';
    detail = `curl ${result.status ?? '未启动'} ${result.stderr?.trim().replace(/\s+/g, ' ') ?? ''}`;
  }
  let body: Buffer | undefined;
  try { body = readFileSync(output); } catch { /* DNS, connection or TLS failure. */ }
  console.log([url.href, metrics, body ? createHash('sha256').update(body).digest('hex').slice(0, 12) : '', detail].join('\t'));
  return { ok: metrics.startsWith('200\t'), body };
}

if (urls.length) console.log('URL\tHTTP\tIP\tDNS 秒\tTCP 秒\tTLS 秒\t首字节 秒\t总计 秒\t字节\t类型\t摘要前 12 位\t错误');
try {
  for (const value of urls) {
    const base = new URL(value);
    if (base.protocol !== 'https:' || base.pathname !== '/trip-guide/' || base.search || base.hash || base.username || base.password) {
      throw Error('站点须为 HTTPS 的 /trip-guide/ 入口');
    }
    const home = sample(base);
    sample(new URL('sw.js', base));
    const metadata = sample(new URL('offline-resources.json', base));
    const probe = home.body?.toString().includes('旅行指南访问测试');
    const paths = new Set(probe ? ['probe.js', 'cover.webp', 'kai-bold.woff2', 'kai-OFL.txt', 'absent.js'] :
      ['manifest.webmanifest', 'icons/icon-192.png', 'fonts/kai-bold.woff2']);
    let manifest: ResourceManifest | undefined;
    if (metadata.ok) {
      try { manifest = JSON.parse(metadata.body?.toString() ?? ''); } catch { /* HTML fallback. */ }
    }
    if (Array.isArray(manifest?.resources)) {
      for (const item of manifest.resources) if (item.kind === 'core' || item.kind === 'font' ||
          item.kind === 'pdf-program' || item.kind === 'install') paths.add(item.path);
      const cover = manifest.resources.find(item => item.kind === 'image');
      if (cover) paths.add(cover.path);
    } else if (home.ok) {
      for (const match of (home.body?.toString() ?? '').matchAll(/(?:href|src)="(\/trip-guide\/assets\/[\w.-]+\.(?:js|css))"/g)) paths.add(match[1]);
    }
    if (manifest?.standardPdf || base.hostname === 'ybx121.github.io') paths.add('pdf-manifest.json');
    for (const path of paths) {
      const url = new URL(path, base);
      if (url.href !== base.href && url.href.startsWith(base.href)) sample(url);
    }
  }
} finally { rmSync(tmp, { recursive: true, force: true }); }

// Build a byte-identical public comparison sample from the currently verified production artifacts.
if (makeProbe) {
  const dist = resolve('dist');
  const manifest: ResourceManifest = JSON.parse(readFileSync(join(dist, 'offline-resources.json'), 'utf8'));
  const target = resolve('.local-build/network-probe/trip-guide');
  mkdirSync(target, { recursive: true });
  const cover = manifest.resources.find(item => item.kind === 'image')?.path;
  if (!cover) throw Error('找不到发布清单中的公开封面');
  const font = 'fonts/kai-bold.woff2';
  for (const [source, file] of [[cover, 'cover.webp'], [font, 'kai-bold.woff2'], ['fonts/kai-OFL.txt', 'kai-OFL.txt']]) {
    writeFileSync(join(target, file), readFileSync(join(dist, source)));
  }
  writeFileSync(join(target, 'index.html'), `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>旅行指南访问测试</title><p>访问测试样本 ${manifest.build}</p><img width="240" src="cover.webp" alt="公开旅行封面"><script src="probe.js"></script></html>\n`);
  writeFileSync(join(target, 'probe.js'), 'document.documentElement.dataset.probe = "ready";\n');
  console.log(target);
}
