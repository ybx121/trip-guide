import { environmentLabel, testSite } from '../auth/runtime';
import type { CompiledTrip } from '../content/types';
import { failureLabels } from '../offline/fetch';
import { appController, currentResourceManifest, installedApp, offlineEvents, offlineStatus, offlineSupported,
  offlineUnsupportedReason, requestOfflineAction, type OfflineStatus } from '../offline/platform';
import { downloadPack, listenForPacks, packDownload, packState, removePack } from '../offline/packs';
import { standardPdfs } from '../offline/pdfs';
import { coreLabels, resourceLabels, type ResourceKind } from '../offline/resources';
import { element } from './dom';

const labels: Record<OfflineStatus['phase'], string> = {
  registering: '正在注册离线服务', installing: '正在准备基础资源', activating: '正在激活离线服务',
  waiting: '等待启用离线服务', unclaimed: '离线服务已激活，当前页等待接管', failed: '离线服务还未准备好',
  previous: '新版本已接管，请安全重开', ready: '基础阅读已就绪',
};
const summaries = new Map<string, string>();
const button = (label: string, action: () => void) => {
  const item = element('button', '', label);
  item.type = 'button';
  item.addEventListener('click', action);
  return item;
};

function basicLabel(value: OfflineStatus) {
  if (value.phase === 'ready') {
    if (!value.worker) return value.elapsed >= 30 ? '离线服务已接管，暂时无法核对基础资源' : '正在核对基础资源';
    if (value.worker.unavailable) return '暂时无法读取离线缓存';
    if (value.worker.missing) return `基础阅读需补充 ${value.worker.missing} 项`;
    return labels.ready;
  }
  if (value.elapsed >= 30 && !value.reopen) return '离线服务还未准备好';
  return labels[value.phase];
}

export function offlineHomeStatus(openSettings: () => void, signal: AbortSignal) {
  const panel = element('div', 'offline-home');
  const note = element('p');
  note.setAttribute('role', 'status');
  const details = button('查看详情', openSettings);
  const check = button('重新检查', () => requestOfflineAction('check'));
  const retry = button('重试', () => requestOfflineAction('retry'));
  const reopen = button('安全重开', () => requestOfflineAction('reopen'));
  panel.append(note, details, check, retry, reopen);
  const refresh = () => {
    const value = offlineStatus();
    const supported = offlineSupported();
    const ready = !!value.worker && !value.worker.unavailable && !value.worker.missing && value.phase === 'ready';
    const delayed = !ready && value.elapsed >= 15;
    const progress = value.progress ?? value.worker;
    const info = delayed ? [`${labels[value.phase]} · 前台等待 ${value.elapsed} 秒`,
      progress?.total ? `基础资源 ${progress.completed}/${progress.total}${progress.recent ? ` · ${coreLabels[progress.recent]}` : ''}` : ''] : [];
    const reason = !ready && value.failure ? failureLabels[value.failure] : '';
    const message = supported ? [basicLabel(value), ...info.filter(part => !part.startsWith(basicLabel(value))), reason].filter(Boolean).join(' · ')
      : offlineUnsupportedReason();
    if (note.textContent !== message) note.textContent = message;
    details.hidden = supported && !ready && !delayed && !value.failure;
    check.hidden = !supported || (!delayed && !value.failure && !value.worker?.missing);
    retry.hidden = !supported || value.reopen || !(value.failure || value.worker?.missing || value.worker?.unavailable || (!ready && value.elapsed >= 30));
    reopen.hidden = !supported || !value.reopen;
  };
  offlineEvents.addEventListener('service', refresh, { signal });
  refresh();
  return panel;
}

export function offlinePackControls(trip: CompiledTrip, signal: AbortSignal) {
  if (!offlineSupported() || (!trip.sections.length && !trip.cover && !trip.pdfs.length)) return undefined;
  const panel = element('div', 'offline-pack');
  const row = element('div', 'offline-pack-actions');
  let listing: Awaited<ReturnType<typeof standardPdfs>> | undefined;
  let selection: boolean | undefined;
  let attempt = 0;
  let allowResume = true;
  const id = trip.meta.id;
  listenForPacks();
  const install = button('下载离线包', () => void downloadPack(trip, checkbox.checked, listing ?? { live: false }));
  const remove = button('移除', () => void removePack(id));
  remove.setAttribute('aria-label', `移除${trip.meta.name}的离线包`);
  const note = element('span', 'offline-pack-status');
  note.setAttribute('role', 'status');
  const size = element('span', 'offline-pack-size');
  size.id = `offline-pack-size-${id}`;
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
  pdfOption.append(checkbox, '包含标准 PDF');
  const resources = element('p', 'offline-storage offline-pack-detail');
  if (!testSite) panel.append(pdfOption);
  panel.append(resources);

  async function refresh() {
    const nonce = ++attempt;
    const job = packDownload(id);
    storage.hidden = true;
    checkbox.disabled = true;
    install.disabled = true;
    if (!appController() || !currentResourceManifest()) {
      install.hidden = false;
      note.textContent = '';
      return;
    }
    if (job?.running) {
      install.hidden = true;
      resources.textContent = job.error ?? '';
      note.textContent = job.total ? `正在下载 ${job.completed} / ${job.total} · ${resourceLabels[job.recent ?? 'image']}` : '正在准备离线包…';
      summaries.set(id, [note.textContent, resources.textContent].filter(Boolean).join(' · '));
      offlineEvents.dispatchEvent(new Event('diagnostics'));
      return;
    }
    try {
      const state = await packState(trip, selection, listing);
      if (signal.aborted || nonce !== attempt) return;
      checkbox.checked = state.includePdfs;
      checkbox.disabled = !listing?.catalog && !state.includePdfs;
      install.hidden = state.complete && !state.candidate;
      install.disabled = !navigator.onLine || Boolean(state.includePdfs && !listing?.catalog && !state.standardAvailable);
      install.textContent = state.stored ? '重试缺失项' : '下载离线包';
      storage.hidden = !state.stored;
      sizeValue.textContent = state.bytes === undefined ? '大小暂不可用' : `约 ${formatBytes(state.bytes)}`;
      remove.setAttribute('aria-describedby', size.id);
      note.textContent = state.complete ? '✓ 已离线' : job?.error ?? (state.stored ? '需补充资源' : '');
      if (!navigator.onLine && !state.complete) note.textContent += (note.textContent ? ' · ' : '') + '等待联网';
      const missing = groupMissing(state.missing);
      resources.textContent = [state.pdfReady ? '本机 PDF 已就绪' : '本机 PDF 待准备',
        !testSite && (state.standardReady ? '标准 PDF 已离线' : !listing ? '正在查询标准 PDF 目录' :
          listing.catalog ? '标准 PDF 可选' : '标准 PDF 目录暂不可用'),
        state.stored && !state.complete && missing ? `缺少 ${missing}` : ''].filter(Boolean).join(' · ');
      summaries.set(id, [job?.error, state.stored && !state.complete ? missing : '',
        state.lastSuccess ? `上次完成 ${state.lastSuccess}` : ''].filter(Boolean).join(' · '));
      offlineEvents.dispatchEvent(new Event('diagnostics'));
      if (allowResume && state.candidate && !state.candidate.blocked && navigator.onLine && !job?.running &&
          (!state.candidate.includePdfs || state.standardAvailable)) {
        allowResume = false;
        void downloadPack(trip, state.candidate.includePdfs, listing ?? { live: false });
      }
    } catch {
      if (signal.aborted || nonce !== attempt) return;
      note.textContent = '暂时无法读取离线包';
    }
  }
  checkbox.addEventListener('change', () => {
    selection = checkbox.checked;
    allowResume = false;
    void refresh();
  }, { signal });
  offlineEvents.addEventListener('pack', event => {
    if (event instanceof CustomEvent && event.detail === id) {
      if (packDownload(id)?.running) allowResume = false;
      void refresh();
    }
  }, { signal });
  offlineEvents.addEventListener('service', () => void refresh(), { signal });
  async function loadPdfs() {
    if (testSite) return;
    const next = await standardPdfs(trip);
    if (signal.aborted) return;
    if (!listing?.catalog || next.catalog) listing = next;
    void refresh();
  }
  navigator.serviceWorker.addEventListener('controllerchange', () => void loadPdfs(), { signal });
  window.addEventListener('online', () => { allowResume = true; void refresh(); void loadPdfs(); }, { signal });
  window.addEventListener('offline', () => void refresh(), { signal });
  window.addEventListener('pageshow', () => void refresh(), { signal });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); }, { signal });
  offlineEvents.addEventListener('retry', () => {
    const job = packDownload(id);
    if (job?.running) return;
    void packState(trip, selection, listing).then(state => {
      if (state.stored && !state.complete && currentResourceManifest() && (!state.includePdfs || state.standardAvailable)) {
        void downloadPack(trip, state.includePdfs, listing ?? { live: false });
      }
    }).catch(() => {});
  }, { signal });
  void refresh();
  void loadPdfs();
  return panel;
}

function groupMissing(kinds: ResourceKind[]) {
  return [...new Set(kinds)].map(kind => `${resourceLabels[kind]} ${kinds.filter(item => item === kind).length} 项`).join('、');
}

function formatBytes(bytes: number) {
  const size = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
  if (bytes < 1024) return `${size.format(bytes)} B`;
  if (bytes < 1024 ** 2) return `${size.format(bytes / 1024)} KB`;
  return bytes < 1024 ** 3 ? `${size.format(bytes / 1024 ** 2)} MB` : `${size.format(bytes / 1024 ** 3)} GB`;
}

export function offlineSettings(signal: AbortSignal) {
  const section = element('section', 'offline-settings');
  const title = element('h3', '', '离线与存储');
  const usage = element('p', 'offline-storage', '正在读取浏览器用量…');
  const technical = element('div', 'offline-diagnostics');
  const actions = element('div', 'offline-pack-actions');
  const copied = element('p');
  copied.setAttribute('role', 'status');
  let diagnostic: string[] = [];
  actions.append(button('重新检查', () => requestOfflineAction('check')),
    button('重试缺失项', () => requestOfflineAction('retry')),
    button('复制诊断信息', () => {
      void navigator.clipboard?.writeText([...diagnostic, usage.textContent].join('\n')).then(
        () => { copied.textContent = '已复制诊断信息。'; }, () => { copied.textContent = '无法自动复制，可选中诊断文字复制。'; });
      if (!navigator.clipboard) copied.textContent = '可选中诊断文字复制。';
    }));
  section.append(title, element('p', '', 'iPad 或 iPhone 可在 Safari 分享菜单选择「添加到主屏幕」。'),
    technical, usage, actions, copied);
  const render = () => {
    const state = offlineStatus();
    const progress = state.progress ?? state.worker;
    const timeline = Object.entries(state.stages).map(([phase, seconds]) => `${labels[phase as OfflineStatus['phase']]} ${seconds} 秒`).join('、');
    const registration = state.registration;
    diagnostic = [
      `${testSite ? environmentLabel : '正式环境'} · ${installedApp() ? '主屏幕模式' : '浏览器标签页'} · 构建 ${state.build ?? '待确认'}`,
      offlineSupported() ? `${basicLabel(state)} · 前台 ${state.elapsed} 秒` : offlineUnsupportedReason(),
      registration ? ['已注册', registration.installing && '正在安装', registration.waiting && '有更新等待确认',
        registration.active && (registration.active === 'activated' ? '已激活' : '正在激活'),
        registration.controlled ? '已接管当前页' : '等待接管当前页'].filter(Boolean).join(' · ') : '',
      timeline,
      progress?.total ? `基础资源 ${progress.completed}/${progress.total}${progress.recent ? ` · ${coreLabels[progress.recent]}` : ''}` : '',
      state.failure ? failureLabels[state.failure] : '',
      state.worker && !state.worker.unavailable ? state.worker.extras ? `安装辅助资源缺 ${state.worker.extras} 项` +
        (state.worker.extrasFailure ? ` · ${failureLabels[state.worker.extrasFailure]}` : '') : '安装辅助资源已就绪' : '',
      ...summaries.values(),
    ].filter(Boolean);
    technical.replaceChildren(...diagnostic.map(line => element('p', '', line)));
  };
  async function measure() {
    try {
      const estimate = await navigator.storage?.estimate?.();
      usage.textContent = estimate?.usage === undefined ? '此浏览器暂未提供存储用量。'
        : `此网站已用约 ${formatBytes(estimate.usage)}${estimate.quota === undefined ? '' : ` / ${formatBytes(estimate.quota)}`}`;
    } catch { usage.textContent = '暂时无法读取存储用量。'; }
  }
  offlineEvents.addEventListener('service', render, { signal });
  offlineEvents.addEventListener('diagnostics', render, { signal });
  offlineEvents.addEventListener('check', () => void measure(), { signal });
  render();
  void measure();
  return section;
}
