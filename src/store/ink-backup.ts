import { shareFile } from '../ui/share-file';
import type { InkBackup } from '../ink/schema';

const maxBackupBytes = 20 * 1024 * 1024;

export function readBackup(file: File) {
  if (file.size > maxBackupBytes) throw new Error('手写备份文件超过 20 MB');
  return file.text();
}

export async function exportBackup(backup: InkBackup) {
  return shareFile(new File([JSON.stringify(backup, null, 2)], `${backup.trip}.ink.json`, { type: 'application/json' }));
}
