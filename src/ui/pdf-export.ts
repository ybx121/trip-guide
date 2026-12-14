import type { CompiledSection, CompiledTrip } from '../content/types';
import { standardPdfs } from '../offline/pdfs';
import { appleStandalone } from '../offline/platform';
import { printRoute } from '../router';
import { applePencilEnabled } from '../settings';
import { readLedger } from '../store/ledger';
import { showDialog } from './dialogs';
import { element } from './dom';
import { toggle } from './ledger-fields';
import { pdfDownload } from './pdf-download';

export function pdfExport(trip: CompiledTrip, current?: CompiledSection, currentOnly = false) {
  const form = element('form', 'pdf-export');
  const title = element('h2', '', '导出 PDF');
  title.id = 'dialog-title';
  const scope = element('fieldset');
  scope.append(element('legend', '', '范围'));
  const radio = (text: string, value: string, checked: boolean) => {
    const control = element('input');
    control.type = 'radio';
    control.name = 'pdf-scope';
    control.value = value;
    control.checked = checked;
    const row = element('label', 'ledger-toggle');
    row.append(control, text);
    scope.append(row);
    return control;
  };
  const full = radio('完整攻略（全部章节）', 'all', !currentOnly || !current);
  const single = current ? radio(`当前章节 · ${current.meta.tab}`, 'current', currentOnly) : undefined;
  const select = trip.sections.length ? radio('选择章节', 'selected', false) : undefined;
  const selection = element('div', 'pdf-select');
  const checks = trip.sections.map(section => {
    const option = toggle(section.meta.tab, section === current);
    selection.append(option.wrapper);
    return { id: section.meta.id, input: option.input };
  });
  scope.append(selection);

  const extras = element('fieldset');
  extras.append(element('legend', '', '内容'));
  const canInk = applePencilEnabled();
  const ink = toggle('包含手写笔记', canInk);
  ink.input.disabled = !canInk;
  ink.wrapper.hidden = !canInk;
  const cover = toggle('封面与目录', true);
  const budget = toggle('预算与实际支出', false);
  const split = toggle('AA 结算', false);
  split.wrapper.hidden = true;
  extras.append(ink.wrapper, cover.wrapper, budget.wrapper, split.wrapper);
  const generate = element('button', 'action ledger-primary', appleStandalone() ? '预览 PDF' : '生成并打印 / 存为 PDF');
  const refresh = () => {
    selection.hidden = !select?.checked;
    cover.input.disabled = !full.checked;
    generate.disabled = !!select?.checked && !checks.some(check => check.input.checked);
  };
  scope.addEventListener('change', refresh);
  refresh();
  const downloads = element('div', 'pdf-standards');
  downloads.append(element('h3', '', '标准版 PDF'));
  const notice = element('p', 'ledger-muted', '正在查询可下载文件…');
  const links = element('div', 'ledger-filters');
  downloads.append(notice, links);
  form.append(title, scope, extras, element('p', 'ledger-muted', 'A4 · 跟随当前阅读字体'), generate, downloads);
  const dialog = showDialog(form, 'ledger-dialog');
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (generate.disabled) return;
    const sections = full.checked ? 'all' : single?.checked && current
      ? [current.meta.id] : checks.filter(check => check.input.checked).map(check => check.id);
    location.hash = printRoute(trip.meta.id, {
      sections, ink: canInk && ink.input.checked, cover: full.checked && cover.input.checked,
      budget: budget.input.checked, split: !split.wrapper.hidden && split.input.checked, standard: false,
    });
    dialog.close();
  });
  void readLedger(trip.meta).then(data => { if (dialog.open) split.wrapper.hidden = !data.settings.split; }, () => {});
  void standardPdfs(trip).then(({ generatedAt, files }) => {
    if (!dialog.open) return;
    links.replaceChildren();
    notice.textContent = files.length ? (generatedAt
      ? `包含已发布笔记 · 构建于 ${new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeZone: 'Asia/Shanghai' }).format(new Date(generatedAt))}`
      : '可下载随站点发布的文件。') : '当前站点暂无标准版 PDF。';
    const order = ['all', ...trip.sections.map(section => section.meta.id)];
    for (const file of [...files].sort((a, b) => (order.indexOf(a.section) + 1 || Infinity) - (order.indexOf(b.section) + 1 || Infinity))) {
      const tab = trip.sections.find(section => section.meta.id === file.section)?.meta.tab;
      const label = tab ?? (file.section === 'all' ? '完整攻略' : file.section);
      links.append(pdfDownload(dialog, file.href, `↓ ${label}`, `${trip.meta.name}-${label}.pdf`));
    }
  });
}
