import { authSandbox, testLogin } from '../auth/runtime';
import { legacyChecklistLabel } from '../content/checklist';
import type { CompiledTrip } from '../content/types';
import { exportCsv, exportLedger, exportTripBackup, previewTripFile } from '../store/ledger-backup';
import { localEvents, readLocalTrip, resolveChecklistReview } from '../store/local';
import { showDialog } from '../ui/dialogs';
import { element } from '../ui/dom';
import { action, choices, field, formError, status } from '../ui/ledger-fields';

export function connectTripSettings(trip: CompiledTrip, main: HTMLElement, signal: AbortSignal, writable: boolean) {
  const { meta } = trip;
  const paper = element('section', 'paper ledger-paper');
  paper.id = 'current-section';
  paper.setAttribute('role', 'tabpanel');
  paper.setAttribute('aria-labelledby', 'trip-settings-tab');
  const counts = element('p', 'ledger-muted', '正在读取本机资料…');
  const reviews = element('div', 'ledger-details');
  const controls = element('div', 'ledger-filters');
  const feedback = status();
  const file = element('input');
  file.type = 'file';
  file.accept = '.json,application/json';
  file.hidden = true;
  let view: Awaited<ReturnType<typeof readLocalTrip>> | undefined;
  let busy = false;
  let reading = 0;
  const buttons = authSandbox ? [] : [
    action('导出账本 JSON', () => void perform(async () => exportLedger((await readLocalTrip(meta)).ledger), '已导出账本 JSON')),
    action('导出账本 CSV', () => void perform(async () => exportCsv((await readLocalTrip(meta)).ledger), '已导出账本 CSV')),
    action('全部备份', () => void perform(() => exportTripBackup(meta), '已导出旅行备份')),
  ];
  if (writable && !authSandbox) buttons.push(action('导入并合并', () => file.click()));
  for (const button of buttons) button.disabled = true;
  const retry = action('重新读取本机资料', () => void backgroundRefresh());
  retry.hidden = true;
  controls.append(file, ...buttons);
  paper.append(
    element('h1', '', '设置'),
    element('h2', '', '本机资料'), counts, retry, reviews,
    element('h2', '', '备份与导出'),
    element('p', 'ledger-muted', authSandbox ? '测试环境仅使用合成资料。' : '全部备份包含账本、清单和待核对资料。'),
  );
  if (!writable && !authSandbox) paper.append(element('p', 'ledger-muted', '从 iPad 或 iPhone 的主屏幕打开旅行指南，即可导入备份。'));
  paper.append(controls, feedback);
  main.append(paper);

  function drawReviews(data: NonNullable<typeof view>) {
    reviews.replaceChildren();
    if (!data.reviews.length) return;
    const options = new Map<string, string>();
    const template = element('template');
    for (const section of trip.sections) {
      template.innerHTML = section.html;
      for (const item of template.content.querySelectorAll<HTMLElement>('li[data-check-id]')) {
        options.set(item.dataset.checkId!, `${section.meta.tab} · ${item.textContent?.trim()}`);
      }
    }
    reviews.append(element('h3', '', '待核对资料'));
    for (const review of data.reviews) {
      const row = element('div', 'ledger-row');
      if (review.kind === 'ledger') {
        row.append(element('span', '', `账本候选 · ${review.reason}`));
        if (!authSandbox) row.append(action('导出候选账本', () => void perform(() => exportLedger(review.ledger), '已导出候选账本')));
      } else {
        const label = legacyChecklistLabel(review.key) ?? options.get(review.id ?? '') ?? review.key;
        const incoming = review.checked ? '已勾选' : '未勾选';
        row.append(element('span', '', `${label} · 旧状态：${incoming}`));
        if (writable) {
          const match = choices([['', '请选择清单事项'], ...options], review.id && options.has(review.id) ? review.id : '');
          const savedState = element('span', 'ledger-muted');
          const apply = action('采用旧状态', () => {
            if (!options.has(match.value)) return;
            const original = Object.hasOwn(data.checklist, match.value) ? data.checklist[match.value] : undefined;
            void perform(async () => {
              await resolveChecklistReview(meta, review, { id: match.value, original });
              await refresh();
            }, '已处理清单状态');
          });
          const updateChoice = () => {
            apply.disabled = !options.has(match.value);
            savedState.textContent = apply.disabled ? '' : Object.hasOwn(data.checklist, match.value)
              ? data.checklist[match.value] ? '本机已勾选' : '本机明确取消' : '本机无手动状态';
          };
          updateChoice();
          match.addEventListener('change', updateChoice);
          row.append(field('匹配到', match), savedState, apply, action('保留本机状态', () => void perform(async () => {
            await resolveChecklistReview(meta, review);
            await refresh();
          }, '已保留本机状态')));
        }
      }
      reviews.append(row);
    }
  }

  async function refresh() {
    const attempt = ++reading;
    try {
      const data = await readLocalTrip(meta);
      if (signal.aborted || attempt !== reading) return;
      view = data;
      const expenses = data.ledger.entries.filter(entry => entry.type === 'expense').length;
      const checked = Object.values(data.checklist).filter(Boolean).length;
      const logLabel = testLogin ? '本机操作记录' : '待上传';
      counts.textContent = `消费 ${expenses} 笔 · 清单明确状态 ${Object.keys(data.checklist).length} 项（勾选 ${checked} 项） · ${logLabel} ${data.pendingCount} 条 · 待核对 ${data.reviews.length} 项`;
      counts.textContent += testLogin ? '。操作记录保留在本机，账本不上传。清单同步状态请查看对应旅行页面。' :
        '。自动同步尚未开放。';
      drawReviews(data);
      retry.hidden = !data.migrationError;
      if (data.migrationError) counts.append(' ' + formError(data.migrationError) + '。当前显示上次保存的资料。');
      for (const button of buttons) button.disabled = busy;
    } catch (error) {
      if (signal.aborted || attempt !== reading) return;
      retry.hidden = false;
      throw error;
    }
  }

  async function backgroundRefresh() {
    try { await refresh(); }
    catch (error) { counts.textContent = formError(error); }
  }

  async function perform(task: () => Promise<unknown>, message = '') {
    if (busy || signal.aborted) return;
    busy = true;
    for (const button of buttons) button.disabled = true;
    feedback.textContent = '处理中…';
    try {
      const result = await task();
      if (!signal.aborted) feedback.textContent = result === false ? '' : message;
    } catch (error) {
      if (!signal.aborted) feedback.textContent = formError(error);
    } finally {
      busy = false;
      for (const button of buttons) button.disabled = !view;
    }
  }

  file.addEventListener('change', () => {
    const selected = file.files?.[0];
    file.value = '';
    if (!selected) return;
    void perform(async () => {
      const preview = await previewTripFile(meta, selected);
      if (signal.aborted) return;
      const panel = element('div', 'ledger-dialog-body');
      const title = element('h2', '', '核对备份变更');
      title.id = 'dialog-title';
      const message = status();
      const dialog = showDialog(panel, 'ledger-dialog');
      const confirm = action('确认合并', () => {
        confirm.disabled = true;
        void preview.commit().then(() => {
          dialog.close();
          return perform(refresh, '备份已合并');
        }, (error: unknown) => {
          message.textContent = formError(error);
          confirm.disabled = false;
        });
      }, 'action ledger-primary');
      panel.append(title, element('p', '',
        `账本记录新增 ${preview.added} 笔、移除 ${preview.removed} 笔，成员新增或更新 ${preview.members} 位，清单写入 ${preview.checks} 项，新增待核对 ${preview.reviews} 项。`),
        element('p', '', preview.settingsChanged ? '账本设置有变更。' : '账本设置无变更。'));
      if (preview.skippedInk) panel.append(element('p', '', '已跳过旧文件中的笔迹，请保留原备份。'));
      panel.append(confirm, message);
    });
  }, { signal });
  localEvents.addEventListener('change', event => {
    if ((event as CustomEvent).detail === meta.id) void backgroundRefresh();
  }, { signal });
  window.addEventListener('focus', () => void backgroundRefresh(), { signal });
  void backgroundRefresh();
}
