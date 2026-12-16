import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { build } from 'vite';
import { validateAuthConfig } from '../src/auth/config';
import { testConfig, testOrigin } from '../src/auth/test-site';
import settings from '../cloudflare/pages-test/wrangler.json';

const args = process.argv.slice(2);
const login = args.length === 1 && args[0] === '--auth';
const candidate = args.length === 2 && args[0] === '--candidate-origin' ? args[1] : undefined;
assert(!args.length || login || candidate, '参数须为 --auth 或 --candidate-origin <HTTPS 来源>');
if (candidate) {
  const url = new URL(candidate);
  assert(url.protocol === 'https:' && url.origin === candidate && url.origin !== testOrigin &&
    url.origin !== 'https://ybx121.github.io', '候选站需提供独立 HTTPS 来源，不带路径、参数或末尾斜杠');
}
const mode = candidate ? 'web-test-candidate' : login ? 'web-test-auth' : 'web-test';
const workspace = resolve('.local-build');
const pages = !candidate;
const target = join(workspace, mode === 'web-test' ? 'pages-test' : mode);
const config = validateAuthConfig(testConfig, testOrigin);
assert.equal(config.appOrigin, `https://${settings.name}.pages.dev`);
assert.equal(config.apiOrigin, config.appOrigin);
const publish = resolve('cloudflare/pages-test', settings.pages_build_output_dir);
assert.equal(publish, join(workspace, 'web-test-auth'));
assert.equal(target === publish, login);
if (login) {
  assert.equal(settings.env.production.vars.AUTH_PROXY_ENABLED, 'true');
  assert.deepEqual(settings.env.production.services, [{ binding: 'AUTH_TEST', service: 'trip-guide-sync-test' }]);
}
await mkdir(workspace, { recursive: true });
assert.equal(await realpath(workspace), workspace);
const staging = await mkdtemp(join(workspace, 'staging-'));
const publicDir = join(staging, 'public');
const root = join(staging, 'assets-root');
const outDir = join(root, 'trip-guide');

const fonts = ['kai', 'song'].flatMap(font => ['-regular.woff2', '-bold.woff2', '-OFL.txt'].map(file => font + file));
const icons = { 'icon-192.png': 192, 'icon-512.png': 512, 'maskable-512.png': 512, 'apple-touch-icon.png': 180 };
const allowed = new Set([
  'index.html', 'manifest.webmanifest', 'offline-resources.json', 'sw.js',
  ...fonts.map(file => 'fonts/' + file), ...Object.keys(icons).map(file => 'icons/' + file),
]);

// Only project fonts and separate test installation icons go into publicDir.
// Never copy arbitrary files from public/, dist/ or a previous test build.
async function preparePublic() {
  await mkdir(join(publicDir, 'fonts'), { recursive: true });
  await mkdir(join(publicDir, 'icons'));
  for (const font of fonts) {
    const source = resolve('public/fonts', font);
    assert.equal(await realpath(source), source);
    await copyFile(source, join(publicDir, 'fonts', font));
  }
  const mark = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
    <rect width="512" height="512" fill="#153d45"/>
    <circle cx="256" cy="256" r="175" fill="none" stroke="#fec369" stroke-width="22"/>
    <path d="M149 164H363V218H287V364H225V218H149Z" fill="#fffcf5"/>
    <path d="M340 300L388 348L340 396L292 348Z" fill="#fec369"/>
  </svg>`);
  for (const [file, size] of Object.entries(icons)) {
    await sharp(mark).resize(size, size).png().toFile(join(publicDir, 'icons', file));
  }
}

const headers = `/*
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Content-Security-Policy: default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; frame-src 'self' blob:; worker-src 'self' blob:; connect-src 'self'
  Cache-Control: no-cache
/trip-guide/assets/*
  ! Cache-Control
  Cache-Control: public, max-age=31536000, immutable
`;

async function checkPackage() {
  const paths = (await readdir(outDir, { recursive: true })).map(path => path.replaceAll('\\', '/')).sort();
  const digest = createHash('sha256').update(headers);
  let total = 1;
  let hasTestLogin = false;
  if (pages) {
    for (const file of ['_routes.json', '404.html']) {
      digest.update(file).update(await readFile(join(root, file)));
      total++;
    }
  }
  for (const file of paths) {
    const path = join(outDir, file);
    const info = await lstat(path);
    if (info.isDirectory() && ['assets', 'icons', 'fonts'].includes(file)) continue;
    assert(info.isFile() && info.size > 0 && info.size <= 25 * 1024 ** 2, file);
    assert(allowed.delete(file) || /^assets\/[\w.-]+-[\w-]{8}\.(?:js|css|webp|png|jpe?g|svg|avif)$/i.test(file), file);
    const bytes = await readFile(path);
    digest.update(file).update('\0').update(createHash('sha256').update(bytes).digest());
    if (/\.(?:html|js|webmanifest|css)$/.test(file)) {
      const content = bytes.toString();
      if (login && file.endsWith('.js') && content.includes(config.clientId)) hasTestLogin = true;
      if (!login) assert(!/github\.com\/login\/oauth|trip-guide-auth-test|trip-guide-sync-test\./.test(content), file);
      assert(!/GITHUB_CLIENT_SECRET|SESSION_SECRET|Ov23lifx4rjET9lYROpS|trip-guide-sync\.ybx121\.workers\.dev|fixture-only|\/mock\/github\/|trip-guide-auth-mock|127\.0\.0\.1:5174|github_pat_|BEGIN [A-Z ]*PRIVATE KEY/.test(content), '检测到禁止打包的内容 ' + file);
    }
    total++;
  }
  assert.equal(hasTestLogin, login, '登录包必须包含测试客户端标识');
  assert.equal(allowed.size, 0, '测试站缺少文件');
  assert(total <= 20_000);
  const manifest = JSON.parse(await readFile(join(outDir, 'manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.name, '旅行指南测试版');
  for (const key of ['id', 'scope', 'start_url']) assert.equal(manifest[key], '/trip-guide/');
  console.log(`${mode} · ${total} 个文件 · SHA-256 ${digest.digest('hex')}`);
}

try {
  await preparePublic();
  await build({ mode, publicDir, build: { outDir }, logLevel: 'warn', define: candidate ? {
    __TRIP_GUIDE_CANDIDATE_ORIGIN__: JSON.stringify(candidate),
  } : undefined });
  await writeFile(join(root, '_headers'), headers);
  if (pages) {
    await copyFile('cloudflare/pages-test/_routes.json', join(root, '_routes.json'));
    await writeFile(join(root, '404.html'), '<!doctype html><meta charset="utf-8"><title>404</title><p>找不到文件</p>\n');
  }
  await checkPackage();
  await rm(target, { recursive: true, force: true });
  await rename(root, target);
} finally {
  await rm(staging, { recursive: true, force: true });
}
