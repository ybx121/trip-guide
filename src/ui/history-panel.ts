import { activity, historyEvents, historyState, queueHistory, syncHistory } from '../sync/ledger/history-client';
import { draft } from '../sync/ledger/history-plan';
import { element } from './dom';
import { action, status } from './ledger-fields';

const money = (fen: number) => '¥' + (fen / 100).toFixed(2);
const text = (value: string) => element('p', '', value);

export function historyPanel(device: string, signal: AbortSignal) {
  const panel = element('section', 'synthetic-history');
  const body = element('div');
  const feedback = status();
  const controls = element('div', 'sample-entry');
  const refresh = action('刷新历史副本', () => void syncHistory());
  const details = element('div');
  body.append(feedback, details, refresh, controls);
  body.hidden = true;
  let matched = false, saving = false, sequence = 0;
  let key = '';
  const toggle = action('打开合成历史账本', () => {
    body.hidden = !body.hidden;
    toggle.textContent = body.hidden ? '打开合成历史账本' : '收起合成历史账本';
    matched = false;
    key = '';
    if (!body.hidden) { void draw(); void syncHistory(); }
  });
  panel.append(toggle, element('p', 'ledger-muted', '仅用两份固定副本。不会读取旅行账本或导入文件。'), body);

  async function draw() {
    if (signal.aborted || body.hidden) return;
    const reading = ++sequence;
    try {
      const state = await historyState(device);
      if (signal.aborted || reading !== sequence || body.hidden) return;
      const { view, pending, receipt, stale } = state;
      const online = navigator.onLine;
      refresh.disabled = !online || activity.busy || saving;
      feedback.textContent = [!online ? '离线' : activity.issue || (activity.busy ? '正在核对' : '已联网'),
        pending ? '历史副本待上传 1 条' : view ? '无待上传' : '请联网获取版本'].join(' · ');
      const nextKey = JSON.stringify([state, matched, online]);
      if (!view || nextKey === key) return;
      const plan = draft(view);
      key = nextKey;
      details.replaceChildren(element('h4', '', '历史账本版本 ' + view.revision + ' · ' + view.expenses + ' 笔支出 · ' + money(view.fen)));
      if (view.revision) {
        details.append(text('历史结清 ' + view.settlements + ' 笔，单独保留'),
          text(view.balances.map((n, i) => '我乙丙'[i] + (n > 0 ? '应收 ' : '应付 ') + money(Math.abs(n))).join(' · ')));
      }
      controls.replaceChildren();
      if (stale) details.append(text('上次提交的版本已变化，未入账。请重新核对。'));
      if (pending) {
        controls.append(text(pending.basis === 2 ? '等待核对重复导入。' : pending.source === 'pc'
          ? '电脑副本已确认，联网后自动补传。' : '已确认乙为同一人，联网后自动补传 17 笔新增支出。'));
        return;
      }
      if (receipt?.outcome === 'unchanged') details.append(text('重复导入已核对，新增 0 笔。'));
      if (!plan) {
        controls.append(text(view.revision === 1 ? '电脑副本已导入。请在 iPad 上核对乙的身份。' : '两份副本已合并。'));
        return;
      }
      const { preview, command } = plan;
      if (view.revision === 0) {
        controls.append(element('strong', '', '第 1 步 · 电脑副本（格式 2）'),
          text('请先在电脑上操作。10 笔支出，1 笔历史结清。'));
      } else if (view.revision === 1) {
        controls.append(element('strong', '', '第 2 步 · iPad 副本（格式 1）'),
          text('20 笔支出，1 笔历史结清。两份副本中的乙同名，成员编号不同。丙保持归档。'));
        if (!matched) {
          controls.append(text('若无法确认乙的身份，请先收起面板。'),
            action('确认两边的乙是同一人', () => { matched = true; void draw(); }));
          return;
        }
        controls.append(text('已确认乙为同一人。3 笔相同支出和 1 笔相同结清只保留一次。'),
          action('重新核对成员', () => { matched = false; void draw(); }));
      } else {
        controls.append(element('strong', '', '第 3 步 · 核对重复导入'),
          text('再次提交本机的' + (view.role === 'pc' ? '电脑' : 'iPad') + '副本，金额和版本应保持不变。'));
      }
      const count = preview.totals.expenses - view.expenses;
      controls.append(text('预计新增 ' + count + ' 笔支出，合计 ' + preview.totals.expenses + ' 笔 · ' + money(preview.totals.fen)));
      if (preview.possibleDuplicates.length) controls.append(text('两笔 0.10 日元消费的编号不同，均保留。'));
      const label = view.revision === 0 ? '确认导入电脑副本' : view.revision === 1 ? '确认合并 iPad 副本' : '重复导入本机副本';
      controls.append(action(label, async () => {
        if (saving || signal.aborted || key !== nextKey) return;
        saving = true;
        controls.inert = true;
        try {
          await queueHistory(device, { ...command, id: crypto.randomUUID() });
          matched = false;
        } catch { feedback.textContent = '未能保存本次确认，请刷新历史副本再核对。'; }
        finally { saving = false; controls.inert = false; }
      }));
    } catch {
      controls.replaceChildren();
      feedback.textContent = '无法核对本机历史副本，请不要清除应用数据。';
    }
  }

  const refreshOpen = () => { if (!body.hidden && !document.hidden) void syncHistory(); };
  const timer = window.setInterval(() => {
    if (!body.hidden && !document.hidden && !activity.busy) void historyState(device).then(state => {
      if (!state.pending && state.view?.revision !== 2) refreshOpen();
    }).catch(() => void draw());
  }, 12000);
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  historyEvents.addEventListener('change', draw, { signal });
  window.addEventListener('offline', draw, { signal });
  window.addEventListener('online', refreshOpen, { signal });
  document.addEventListener('visibilitychange', refreshOpen, { signal });
  return panel;
}
