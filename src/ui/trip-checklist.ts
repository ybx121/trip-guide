import { localIdentity } from '../auth/client';
import type { CompiledTrip } from '../content/types';
import { localEvents, readLocalTrip } from '../store/local';
import { tripSync } from '../sync/client';
import { lists, type TestTrip } from '../sync/demo';
import { edit, pendingCount } from '../sync/store';
import { enableTrip, tripReplica } from '../sync/trip-store';
import { connectChecklist } from '../views/section';
import { element } from './dom';
import { action, status } from './ledger-fields';

// Japan has no authored sections. Exercise the same controls and storage with
// two identical IDs on the existing planning screen in the test build only.
function addIsolationItems(paper: HTMLElement) {
  paper.append(element('h2', '', '行前清单 · 隔离测试'));
  const list = element('ul', 'contains-task-list');
  for (const [id, text] of [['prep-check-adapter', '转换插头'], ['prep-check-charger', '充电器']]) {
    const li = element('li', 'task-list-item');
    li.dataset.checkId = id;
    const label = element('label');
    const box = element('input', 'task-list-item-checkbox');
    box.type = 'checkbox';
    box.disabled = true;
    box.setAttribute('aria-label', text);
    label.append(box, element('span', 'print-check', '☐'), text);
    li.append(label);
    list.append(li);
  }
  paper.append(list);
}

export function connectTripChecklist(paper: HTMLElement, trip: CompiledTrip, scope: TestTrip, signal: AbortSignal) {
  const client = localIdentity();
  if (signal.aborted || !client?.checklist || trip.meta.id !== scope) return;
  const api = client.checklist;
  if (scope === 'japan') addIsolationItems(paper);
  // The authenticated sandbox permits the synthetic checkboxes in Safari as
  // well as the installed app. No other local write permission is changed.
  connectChecklist(paper, trip, signal, true);
  const boxes = new Map([...paper.querySelectorAll<HTMLInputElement>('[data-check-id] input.task-list-item-checkbox')]
    .map(box => [box.closest<HTMLElement>('[data-check-id]')!.dataset.checkId!, box] as const));
  const engine = tripSync[scope];
  const panel = element('aside', 'demo-checklist trip-checklist');
  panel.setAttribute('aria-label', '本次旅行清单同步');
  const feedback = status(), error = status();
  const info = element('p', 'ledger-muted');
  const controls = element('div');
  const conflicts = element('div');
  panel.append(element('strong', '', trip.meta.name + ' · 测试清单同步'), feedback, info, controls, conflicts, error);
  (paper.querySelector('.section-heading') ?? paper.querySelector('h1'))?.after(panel);
  if (boxes.size !== lists[scope].length || lists[scope].some(id => !boxes.has(id))) {
    feedback.textContent = '清单事项与测试范围不一致，已暂停接入。';
    return;
  }
  let live = false, seq = 0;
  let watching: { controller: AbortController; device: string } | undefined;
  const stop = () => {
    const old = watching;
    watching = undefined;
    old?.controller.abort();
    live = false;
  };
  signal.addEventListener('abort', stop, { once: true });
  const manual = action('立即同步', () => void engine.sync());
  const run = async (task: () => Promise<void>) => {
    error.textContent = '';
    controls.inert = conflicts.inert = true;
    try {
      await task();
      engine.announce();
      void engine.sync();
    } catch { error.textContent = '请检查本机资料和登录状态，核对清单后重试。'; }
    finally { controls.inert = conflicts.inert = false; void draw(); }
  };
  async function draw() {
    const turn = ++seq;
    try {
      const device = await api.current();
      const state = device && await tripReplica(scope, device);
      const local = await readLocalTrip(trip.meta);
      if (signal.aborted || turn !== seq) return;
      if (watching && (!state || watching.device !== device)) stop();
      controls.replaceChildren();
      conflicts.replaceChildren();
      const notes: string[] = [];
      if (!navigator.onLine) notes.push('离线');
      const unresolved = local.reviews.filter(r => r.kind === 'checklist').length;
      const skipped = Object.keys(local.checklist).filter(id => !boxes.has(id)).length;
      const reviewNote = unresolved || skipped ? ' · 仅留本机 · 待核对 ' + unresolved + ' 项，范围外 ' + skipped + ' 项' : '';
      for (const [id, box] of boxes) {
        const row = state ? state.board.items[id] : undefined;
        if (row?.conflict) {
          const review = element('div', 'demo-review');
          const label = box.getAttribute('aria-label') ?? id;
          const resolve = (checked: boolean) => void run(async () => {
            await tripReplica(scope, device!, draft => edit(draft, id, checked, true, row.version));
          });
          review.append(element('p', '', label + ' · 云端' + (row.checked ? '已勾选' : '未勾选') + '，请确认最终状态。'),
            action('确定勾选', () => resolve(true)), action('确定取消勾选', () => resolve(false)));
          conflicts.append(review);
        }
        box.closest('li')!.inert = !!row?.conflict;
      }
      if (local.migrationError) {
        feedback.textContent = '旧清单读取失败，请先重新读取本机清单。';
        info.textContent = '';
        return;
      }
      if (!state || !device) {
        const count = lists[scope].filter(id => Object.hasOwn(local.checklist, id)).length;
        notes.push('仅本机 · 已操作 ' + count + ' 项');
        feedback.textContent = notes.join(' · ') + reviewNote;
        info.textContent = device ? '开启后合并本机已有的测试勾选和取消状态，并同步后续修改。仅限本次旅行，账本不上传。' :
          '如需同步，请从首页设置登录测试账号。';
        if (device) {
          const enable = action('开启本次旅行清单同步', () => void run(() => enableTrip(scope, device, local.revision)));
          enable.disabled = !navigator.onLine;
          controls.append(enable);
        }
        return;
      }
      if (!watching) {
        const controller = new AbortController();
        watching = { controller, device };
        engine.subscribe(device, controller.signal, connected => {
          if (controller.signal.aborted || live === connected) return;
          live = connected;
          void draw();
        });
        void engine.sync();
      }
      const pending = pendingCount(state);
      if (pending) notes.push('已保存到本机 · 待上传 ' + pending + ' 条');
      if (conflicts.childElementCount) notes.push('冲突待确认 ' + conflicts.childElementCount + ' 项');
      if (engine.activity.issue) notes.push(engine.activity.issue);
      if (engine.activity.busy) notes.push('正在同步…');
      if (!state.contacted && !engine.activity.busy) notes.push('等待首次同步');
      feedback.textContent = notes.join(' · ') || '已同步';
      info.textContent = '清单版本 ' + state.board.version + (!navigator.onLine ? '' :
        live ? ' · 已连接实时通知' : ' · 实时通知未连接') + reviewNote;
      manual.disabled = !navigator.onLine || engine.activity.busy;
      controls.append(manual);
    } catch {
      if (turn === seq && !signal.aborted) {
        error.textContent = '本机清单读取失败，请保留资料并重试。';
        controls.replaceChildren(action('重试读取', () => void draw()));
      }
    }
  }
  const refresh = () => void draw();
  engine.onReplicaChange(refresh, signal);
  client.events.addEventListener('change', refresh, { signal });
  localEvents.addEventListener('change', e => {
    if ((e as CustomEvent).detail === scope) refresh();
  }, { signal });
  window.addEventListener('offline', refresh, { signal });
  window.addEventListener('online', () => { refresh(); void engine.sync(); }, { signal });
  window.addEventListener('focus', () => { refresh(); void engine.sync(); }, { signal });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void engine.sync(); }, { signal });
  refresh();
}
