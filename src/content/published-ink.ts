import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { parseBackup } from '../ink/schema';

const maximumBytes = 20 * 1024 * 1024;

export function publishedInk(root: string, trips: Set<string>) {
  const git = (args: string[]) => execFileSync('git', args, {
    cwd: root, encoding: 'utf8', maxBuffer: maximumBytes + 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  try { git(['rev-parse', '--verify', 'HEAD']); }
  catch { return new Map<string, { fileName: string; source: string }>(); }
  const tree = git(['ls-tree', '-r', '-z', 'HEAD', '--', 'annotations/']);
  const files = new Map<string, { fileName: string; source: string }>();
  for (const line of tree.split('\0')) {
    const entry = /^100(?:644|755) blob ([\da-f]+)\tannotations\/([a-z][a-z0-9-]*)\/ink\.json$/.exec(line);
    if (!entry || !trips.has(entry[2])) continue;
    const [, blob, trip] = entry;
    try {
      const raw = git(['cat-file', 'blob', blob]);
      const source = JSON.stringify(parseBackup(raw, trip));
      if (Buffer.byteLength(source, 'utf8') >= maximumBytes) throw new Error('笔迹文件必须小于 20 MiB');
      const hash = createHash('sha256').update(source).digest('hex').slice(0, 16);
      files.set(trip, { source, fileName: `assets/ink-${trip}-${hash}.json` });
    } catch (error) {
      throw new Error(`HEAD 中的 annotations/${trip}/ink.json 无法发布：${error instanceof Error ? error.message : error}`);
    }
  }
  return files;
}
