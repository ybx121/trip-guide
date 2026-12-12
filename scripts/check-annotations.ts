import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const sha = /^[a-f0-9]{40}$|^[a-f0-9]{64}$/;
const git = (root: string, args: string[]) => execFileSync('git', args, {
  cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
});

export function annotationViolations(root: string, head: string, base?: string) {
  if (!sha.test(head) || (base && !sha.test(base))) throw new Error('提交范围须使用完整的 Git SHA');
  const range = base && !/^0+$/.test(base) ? base + '..' + head : head;
  // The combined diff on a merge only lists paths changed from every parent.
  // Parent commits are checked individually, so merging an ink commit is valid.
  return git(root, ['rev-list', range, '--']).trim().split('\n').filter(Boolean).flatMap(commit => {
    const subject = git(root, ['show', '--no-patch', '--format=%s', commit]).trimEnd();
    if (subject.startsWith('ink:')) return [];
    const files = git(root, [
      'diff-tree', '--root', '--cc', '--no-commit-id', '--name-only', '--no-renames', '-r', '-z',
      commit, '--', 'annotations/',
    ]).split('\0').filter(Boolean);
    return files.length ? [{ commit, subject, files }] : [];
  });
}

function eventRange() {
  const path = process.env.GITHUB_EVENT_PATH;
  const event = path ? JSON.parse(readFileSync(path, 'utf8')) : {};
  if (event.pull_request) return { head: event.pull_request.head.sha, base: event.pull_request.base.sha };
  const [base, head] = process.argv.slice(2);
  return { head: head ?? event.after ?? process.env.GITHUB_SHA ?? git(process.cwd(), ['rev-parse', 'HEAD']).trim(), base: base ?? event.before };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const root = process.cwd();
    const { head, base } = eventRange();
    if (process.env.GITHUB_ACTIONS === 'true' && base && sha.test(base) && !/^0+$/.test(base)) {
      try { git(root, ['cat-file', '-e', base + '^{commit}']); }
      catch { git(root, ['fetch', '--no-tags', 'origin', base]); }
    }
    const violations = annotationViolations(root, head, base);
    if (violations.length) {
      for (const { commit, subject, files } of violations) {
        console.error(`${commit.slice(0, 12)} ${subject} 修改了 ${files.join('、')}，提交标题必须以 ink: 开头。`);
      }
      process.exitCode = 1;
    } else console.log('annotations/ 提交检查通过');
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
