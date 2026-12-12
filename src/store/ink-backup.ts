import type { InkBackup } from '../ink/schema';

const maxBackupBytes = 20 * 1024 * 1024;

export function readBackup(file: File) {
  if (file.size > maxBackupBytes) throw new Error('手写备份文件超过 20 MB');
  return file.text();
}

export async function exportBackup(backup: InkBackup) {
  return shareFile(new File([JSON.stringify(backup, null, 2)], `${backup.trip}.ink.json`, { type: 'application/json' }));
}

export async function shareFile(file: File) {
  if (navigator.share && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return true;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return false;
    }
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return true;
}
