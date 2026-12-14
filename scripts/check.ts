import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readRepository } from '../src/content/repository';

function idPrefix(section: string) {
  if (section === 'appendix') return 'ap';
  if (/^day-\d+$/.test(section)) return section.replace('day-', 'd');
  return section;
}

export function check(root: string, fix = false) {
  let result = readRepository(root, { scanInk: true, scanImages: true });
  let fixed = 0;
  if (fix) {
    for (const trip of result.trips) {
      const used = new Set([
        ...trip.sections.flatMap(section => [...section.blockIds, ...section.checklistIds]),
        ...Object.values(trip.checklistAliases),
      ]);
      for (const section of trip.sections) {
        const missing = section.blocks.filter(block => !block.id);
        if (!missing.length) continue;
        const lines = section.source.split(/\r?\n/);
        for (const block of missing) {
          let id: string;
          do { id = `${idPrefix(section.meta.id)}-x${randomBytes(6).toString('hex')}`; } while (used.has(id));
          const line = lines[block.line].trimEnd();
          if (block.kind === 'checklist') {
            lines[block.line] = `${line} <!-- check:${id} -->`;
            used.add(id);
            fixed++;
            continue;
          }
          const brace = line.match(/\{([^{}]*)\}(\s+#+)?$/);
          if (brace) {
            const tail = brace[2] ?? '';
            lines[block.line] = line.slice(0, brace.index) + `{#${id} ${brace[1].trim()}}${tail}`;
          } else {
            const atx = block.kind === 'heading' ? line.match(/\s+#+$/) : null;
            lines[block.line] = atx ? `${line.slice(0, atx.index)} {#${id}}${atx[0]}` : `${line} {#${id}}`;
          }
          used.add(id);
          fixed++;
        }
        writeFileSync(section.path, lines.join('\n'));
      }
    }
    if (fixed) result = readRepository(root, { scanInk: true, scanImages: true });
  }
  return { ...result, fixed };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const { trips, issues, fixed } = check(root, process.argv.includes('--fix'));
  for (const { file, line, message, level } of issues) {
    console.error(`${level === 'error' ? '错误' : '警告'} ${relative(root, file)}${line ? ':' + line : ''} ${message}`);
  }
  if (fixed) console.log(`补全 ${fixed} 个块或清单事项 ID`);
  const errors = issues.filter(issue => issue.level === 'error').length;
  console.log(`检查 ${trips.length} 个旅行、${trips.reduce((sum, trip) => sum + trip.sections.length, 0)} 个章节：${errors} 个错误，${issues.length - errors} 个警告`);
  if (errors) process.exitCode = 1;
}
