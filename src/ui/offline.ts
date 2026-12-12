import type { CompiledTrip } from '../content/types';
import {
  appController, offlineEvents, offlineRegistrationFailed, offlineSupported,
} from '../offline/platform';
import { downloadPack, packDownload, packState, removePack } from '../offline/packs';
import { standardPdfs } from '../offline/pdfs';
import { element } from './dom';

export function offlinePackControls(trip: CompiledTrip, signal: AbortSignal) {
  if (!offlineSupported() || (!trip.sections.length && !trip.cover && !trip.pdfs.length)) return undefined;
  const panel = element('div', 'offline-pack');
  const row = element('div', 'offline-pack-actions');
  const install = element('button', '', '下载离线包');
  install.type = 'button';
  const remove = element('button', '', '移除');
  remove.type = 'button';
  remove.setAttribute('aria-label', `移除${trip.meta.name}的离线包`);
  const note = element('span', 'offline-pack-status');
  note.setAttribute('role', 'status');
  const size = element('span', 'offline-pack-size');
  size.id = `offline-pack-size-${trip.meta.id}`;
  const sizeValue = element('span', 'offline-pack-size-value');
  size.append(element('span', '', '离线包'), sizeValue);
  const storage = element('div', 'offline-pack-storage');
  storage.hidden = true;
  storage.append(size, remove);
  row.append(install, note, storage);
  panel.append(row);
  const checkbox = element('input');
  checkbox.type = 'checkbox';
  const pdfOption = element('label', 'offline-pdf-option');
  pdfOption.hidden = !trip.pdfs.length;
  pdfOption.append(checkbox, '包含标准 PDF');
  panel.append(pdfOption);
  let pack = trip;
  let selection: boolean | undefined;
  let attempt = 0;
  const id = trip.meta.id;

  async function refresh() {
    const nonce = ++attempt;
    const job = packDownload(id);
    storage.hidden = true;
    checkbox.disabled = true;
    install.disabled = true;
    if (!appController()) {
      install.hidden = false;
      note.textContent = offlineRegistrationFailed() ? '离线功能暂未就绪，请刷新重试。' : '正在准备离线功能…';
      return;
    }
    if (job?.running) {
      install.hidden = true;
      note.textContent = job.total ? `正在下载 ${job.completed} / ${job.total}` : '正在准备离线包…';
      return;
    }
    try {
      const state = await packState(pack, selection);
      if (signal.aborted || nonce !== attempt) return;
      checkbox.checked = state.includePdfs;
      checkbox.disabled = !pack.pdfs.length;
      install.hidden = state.complete;
      install.disabled = !navigator.onLine;
      install.textContent = state.saved ? '更新离线包' : '下载离线包';
      storage.hidden = !state.stored && !job?.error;
      size.hidden = !state.stored;
      sizeValue.textContent = state.bytes === undefined ? '大小暂不可用' : `约 ${formatBytes(state.bytes)}`;
      if (state.stored) remove.setAttribute('aria-describedby', size.id);
      else remove.removeAttribute('aria-describedby');
      note.textContent = state.complete ? '✓ 已离线' : job?.error ?? (navigator.onLine ? '' : '联网后可下载');
    } catch {
      if (signal.aborted || nonce !== attempt) return;
      note.textContent = '暂时无法读取离线包';
    }
  }
  install.addEventListener('click', () => void downloadPack(pack, checkbox.checked), { signal });
  remove.addEventListener('click', () => void removePack(id), { signal });
  checkbox.addEventListener('change', () => {
    selection = checkbox.checked;
    void refresh();
  }, { signal });
  offlineEvents.addEventListener('change', event => {
    if (!(event instanceof CustomEvent) || event.detail === id) void refresh();
  }, { signal });
  async function loadPdfs() {
    const { files } = await standardPdfs(trip);
    if (signal.aborted || !files.length) return;
    pack = { ...trip, pdfs: files.map(file => file.href) };
    pdfOption.hidden = false;
    void refresh();
  }
  navigator.serviceWorker.addEventListener('controllerchange', () => void loadPdfs(), { signal });
  window.addEventListener('online', () => { void refresh(); void loadPdfs(); }, { signal });
  window.addEventListener('offline', () => void refresh(), { signal });
  void refresh();
  void loadPdfs();
  return panel;
}

function formatBytes(bytes: number) {
  const size = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
  if (bytes < 1024) return `${size.format(bytes)} B`;
  if (bytes < 1024 ** 2) return `${size.format(bytes / 1024)} KB`;
  return bytes < 1024 ** 3 ? `${size.format(bytes / 1024 ** 2)} MB` : `${size.format(bytes / 1024 ** 3)} GB`;
}

export function offlineSettings() {
  const section = element('section', 'offline-settings');
  const title = element('h3', '', '离线与存储');
  const help = element('p', '', offlineSupported()
    ? '在 iPad 或 iPhone 的 Safari 分享菜单选择「添加到主屏幕」。从主屏幕打开后，可在旅行卡片上下载离线包。'
    : '离线功能需要 HTTPS 或本机生产预览。');
  const usage = element('p', 'offline-storage', '正在读取浏览器用量…');
  section.append(title, help, usage);
  void (async () => {
    try {
      const estimate = await navigator.storage?.estimate?.();
      if (estimate?.usage === undefined) {
        usage.textContent = '此浏览器暂未提供存储用量。';
        return;
      }
      usage.textContent = `此网站已用约 ${formatBytes(estimate.usage)}${estimate.quota === undefined ? '' : ` / ${formatBytes(estimate.quota)}`}`;
    } catch {
      usage.textContent = '暂时无法读取存储用量。';
    }
  })();
  return section;
}
