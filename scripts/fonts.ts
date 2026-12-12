import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import subsetFont from 'subset-font';
import { licenses, sources } from '../theme/fonts.config';

const root = fileURLToPath(new URL('..', import.meta.url));
const cache = join(root, '.font-cache');
const output = join(root, 'public/fonts');
const toolDir = join(cache, 'tools');
const python = join(toolDir, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

function readText(dir: string): string {
  return readdirSync(dir, { withFileTypes: true }).map(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return readText(path);
    return /\.(md|yaml|ts|css)$/.test(path) ? readFileSync(path, 'utf8') : '';
  }).join('\n');
}

function writeAtomic(path: string, data: Buffer | string) {
  const temp = path + '.' + process.pid + '.tmp';
  writeFileSync(temp, data);
  renameSync(temp, path);
}

async function getAsset(url: string) {
  const path = join(cache, sha(url).slice(0, 10) + '-' + basename(url));
  if (!existsSync(path)) {
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error(`下载失败 (${response.status}) ${url}`);
    writeAtomic(path, Buffer.from(await response.arrayBuffer()));
  }
  return path;
}

function prepareSong(source: string, chars: string) {
  const script = join(root, 'scripts/prepare-song.py');
  const outputPath = source + '.' + sha(chars + sha(readFileSync(script))).slice(0, 12) + '.otf';
  if (existsSync(outputPath)) return outputPath;
  if (!existsSync(python)) {
    execFileSync('python3', ['-m', 'venv', toolDir], { stdio: 'inherit' });
  }
  try { execFileSync(python, ['-c', 'import fontTools'], { stdio: 'ignore' }); }
  catch {
    execFileSync(python, ['-m', 'pip', 'install', '--disable-pip-version-check', 'fonttools==4.61.1'], { stdio: 'inherit' });
  }
  const temp = outputPath + '.' + process.pid + '.tmp';
  const text = outputPath + '.txt';
  writeAtomic(text, chars);
  execFileSync(python, [script, source, temp, text], { stdio: 'inherit' });
  renameSync(temp, outputPath);
  return outputPath;
}

async function main() {
  mkdirSync(cache, { recursive: true });
  mkdirSync(output, { recursive: true });
  const common = readFileSync(join(root, 'theme/common-han-3500.txt'), 'utf8').replace(/\s/g, '');
  if (new Set(common).size !== 3500) throw new Error('常用字表必须包含 3500 个不同的汉字');
  const ascii = Array.from({ length: 95 }, (_, index) => String.fromCharCode(32 + index)).join('');
  const text = ['content', 'templates', 'src', 'theme'].map(name => readText(join(root, name))).join('');
  const punctuation = '，。？！、；：“”‘’（）《》〈〉【】「」『』〔〕—…·～￥₩¥$€£→←‹›✓';
  const chars = [...new Set(ascii + punctuation + common + text.replace(/[\p{Control}]/gu, ''))].sort().join('');
  const files = await Promise.all(sources.map(source => getAsset(source.url)));
  for (const [index, input] of files.entries()) {
    const source = sources[index];
    const path = join(output, source.name + '.woff2');
    const key = sha(chars + source.url + sha(readFileSync(fileURLToPath(import.meta.url))) +
      sha(readFileSync(join(root, 'scripts/prepare-song.py'))));
    const stamp = join(cache, source.name + '.sha256');
    if (!existsSync(path) || !existsSync(stamp) || readFileSync(stamp, 'utf8') !== key) {
      const font = readFileSync(source.rename ? prepareSong(input, chars) : input);
      const result = await subsetFont(font, chars, { targetFormat: 'woff2' });
      writeAtomic(path, result);
      writeAtomic(stamp, key);
    }
    console.log(`${source.name}.woff2`);
  }
  await Promise.all(Object.entries(licenses).map(async ([name, url]) =>
    writeAtomic(join(output, name), readFileSync(await getAsset(url)))));
}
main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
