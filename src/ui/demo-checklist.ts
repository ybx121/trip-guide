import { activity, announce, onReplicaChange, subscribe, sync } from '../sync/client';
import { desired, edit, pendingCount, replica } from '../sync/store';
import { itemIds, type ItemId } from '../sync/demo';
import { element } from './dom';
import { action, status, toggle } from './ledger-fields';

const labels = { hat: '遮阳帽', bottle: '水壶', coat: '雨衣', camera: '相机' };

export function checklistPanel(device: string, signal: AbortSignal) {
  const panel = element('section', 'demo-checklist');
  const feedback = status();
  const detail = element('p', 'ledger-muted');
  const error = status();
  const manual = action('立即同步', () => void sync());
  panel.append(element('h4', '', '海岛一日游 · 合成清单'),
    element('p', 'ledger-muted', '这四项使用独立的清单版本，与旅行页分开同步。'), feedback);
  let live = false;
  let reading = 0;
  const rows = itemIds.map(id => {
    const { wrapper, input } = toggle(labels[id], false);
    input.disabled = true;
    const review = element('div', 'demo-review');
    const row = element('div');
    row.append(wrapper, review);
    panel.append(row);
    let version = 0;
    let saving = false;
    input.addEventListener('change', () => void save(id, input.checked, false, version));
    async function save(key: ItemId, checked: boolean, resolve: boolean, base: number) {
      if (saving || signal.aborted) return;
      saving = true;
      feedback.textContent = '正在保存到本机…';
      input.disabled = true;
      error.textContent = '';
      try {
        await replica(device, state => edit(state, key, checked, resolve, base));
        announce();
        if (navigator.onLine) void sync(false);
      } catch {
        error.textContent = '本次修改未保存，请检查最新状态和存储空间后重试。';
      } finally { saving = false; void draw(); }
    }
    return { id, input, review, get saving() { return saving; }, show(revision: number, checked: boolean) {
      version = revision;
      if (review.dataset.version === String(version)) return;
      review.dataset.version = String(version);
      review.replaceChildren(element('p', '', '两台设备对「' + labels[id] + '」的操作不一致。云端当前为' +
        (checked ? '已勾选' : '未勾选') + '，请确认最终状态。'),
        action('确定勾选', () => void save(id, true, true, revision)),
        action('确定取消勾选', () => void save(id, false, true, revision)));
    }, setVersion(v: number) { version = v; } };
  });
  panel.append(detail, error, manual);
  async function draw() {
    const seq = ++reading;
    try {
      const state = await replica(device);
      if (signal.aborted || seq !== reading) return;
      const board = state.board;
      const pending = pendingCount(state);
      let conflicts = 0;
      for (const row of rows) {
        const item = board?.items[row.id];
        const queued = desired(state, row.id);
        if (item?.conflict) conflicts++;
        row.input.checked = queued?.checked ?? item?.checked ?? false;
        row.input.disabled = !item || item.conflict || row.saving;
        row.setVersion(item?.version ?? 0);
        row.review.hidden = !item?.conflict || !!queued;
        if (item?.conflict && !queued) row.show(item.version, !!item.checked);
      }
      manual.disabled = activity.busy || !navigator.onLine;
      const notes = [];
      if (!navigator.onLine) notes.push('离线');
      if (pending) notes.push('已保存到本机 · 待上传 ' + pending + ' 条');
      if (conflicts) notes.push('冲突待确认 ' + conflicts + ' 项');
      if (activity.issue) notes.push(activity.issue);
      if (activity.busy) notes.push('正在同步…');
      if (!board && !activity.busy) notes.push('请联网获取首份清单');
      feedback.textContent = rows.some(row => row.saving) ? '正在保存到本机…' : notes.join(' · ') || '已同步';
      detail.textContent = [board && '清单版本 ' + board.version, navigator.onLine &&
        (live ? '已连接实时通知' : '实时通知未连接，可点立即同步')].filter(Boolean).join(' · ');
    } catch {
      if (seq === reading) {
        feedback.textContent = '无法读取本机合成清单，已暂停编辑。';
        for (const row of rows) row.input.disabled = true;
      }
    }
  }
  onReplicaChange(() => void draw(), signal);
  window.addEventListener('offline', () => void draw(), { signal });
  window.addEventListener('online', () => void sync(), { signal });
  const foreground = () => { if (!document.hidden) void sync(); };
  document.addEventListener('visibilitychange', foreground, { signal });
  window.addEventListener('focus', foreground, { signal });
  subscribe(device, signal, connected => {
    live = connected;
    if (!signal.aborted) void draw();
  });
  void draw();
  void sync();
  return panel;
}
