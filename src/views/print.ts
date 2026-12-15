import { budgetHtml } from '../content/components/budget';
import type { CompiledTrip } from '../content/types';
import { appleStandalone } from '../offline/platform';
import { prepareLocalPdf } from '../offline/packs';
import { failureLabels, OfflineFailure } from '../offline/fetch';
import type { PrintRoute } from '../router';
import { tripRoute } from '../router';
import { readLocalTrip } from '../store/local';
import { anchor, element, setImage } from '../ui/dom';
import { action, formError, status } from '../ui/ledger-fields';
import { pdfDownload } from '../ui/pdf-download';
import { ledgerOverview, settlementReport } from './ledger-panels';
import { applyChecklist, sectionView } from './section';

export function renderPrint(trip: CompiledTrip, options: PrintRoute, signal: AbortSignal) {
  const { meta } = trip;
  const all = options.sections === 'all';
  const ids = all ? trip.sections.map(section => section.meta.id) : options.sections as string[];
  const sections = trip.sections.filter(section => ids.includes(section.meta.id));
  const hasCover = all && options.cover;
  const name = `${meta.name}-${all ? '完整攻略' : sections.map(section => section.meta.tab).join('、')}`;
  const page = element('div', 'print-view');
  const documentBody = element('main', 'print-document');
  if (meta.theme) {
    page.style.setProperty('--accent', meta.theme.accent);
    page.style.setProperty('--accent-2', meta.theme.accent2);
  }
  const toolbar = element('div', 'print-toolbar');
  const feedback = status();
  feedback.textContent = '正在准备打印内容…';
  const localPdf = !options.standard && appleStandalone();
  const print = action(localPdf ? '生成 PDF' : '打印 / 存为 PDF',
    localPdf ? () => void prepareDownload() : openPrint, 'action ledger-primary');
  print.disabled = true;
  toolbar.append(anchor(tripRoute(meta.id, sections.length === 1 ? sections[0].meta.id : undefined), '‹ 返回攻略'), print, feedback);
  if (!options.standard) page.append(toolbar);
  page.append(documentBody);
  let isPrinting = false;
  let downloadUrl: string | undefined;

  if (hasCover || (!sections.length && all)) documentBody.append(cover(trip));
  if (hasCover && sections.length) {
    const contents = element('section', 'paper print-sheet print-contents');
    contents.append(element('h1', '', '目录'));
    const list = element('ol');
    for (const section of sections) {
      const row = element('li');
      row.append(element('span', '', [...new Set([section.meta.tab, section.meta.title].filter(Boolean))].join(' · ')));
      const number = element('span', 'print-toc-number');
      number.dataset.printToc = section.meta.id;
      row.append(number);
      list.append(row);
    }
    contents.append(list);
    documentBody.append(contents);
  }

  for (const section of sections) {
    const paper = sectionView(trip, section, options.standard ? 'standard-print' : 'private-print');
    paper.classList.add('print-sheet', 'print-chapter');
    for (const detail of paper.querySelectorAll('details')) {
      detail.open = true;
      detail.querySelector('summary')?.addEventListener('click', event => event.preventDefault());
    }
    documentBody.append(paper);
  }

  if ((options.standard && all) || options.budget) {
    const publicBudget = budgetHtml(meta, trip.budget, '', '', value => {
      const escape = element('span', '', value);
      return escape.innerHTML;
    });
    if (publicBudget) {
      const plan = appendix('计划预算');
      const table = element('div');
      table.innerHTML = publicBudget;
      plan.append(table);
      documentBody.append(plan);
    }
  }

  const fit = () => {
    page.style.setProperty('--preview-zoom', String(Math.min(1, page.clientWidth / 800 || 1)));
  };
  window.addEventListener('resize', fit, { signal });
  signal.addEventListener('abort', () => {
    window.removeEventListener('afterprint', restoreTitle);
    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
  }, { once: true });

  function restoreTitle() {
    if (page.isConnected && document.title === name) document.title = `${meta.name} · PDF 预览`;
    isPrinting = false;
    print.disabled = false;
  }

  function openPrint() {
    if (isPrinting || print.disabled) return;
    isPrinting = true;
    print.disabled = true;
    document.title = name;
    window.addEventListener('afterprint', restoreTitle, { once: true });
    try { window.print(); }
    catch (error) {
      window.removeEventListener('afterprint', restoreTitle);
      restoreTitle();
      feedback.textContent = formError(error);
    }
  }

  async function prepareDownload() {
    if (print.disabled) return;
    print.disabled = true;
    feedback.textContent = '正在本机生成 PDF…';
    try {
      await prepareLocalPdf();
      if (signal.aborted) return;
      const { createPdf } = await import('../pdf/create');
      const file = await createPdf(documentBody, name, signal);
      if (signal.aborted) return;
      downloadUrl = URL.createObjectURL(file);
      const download = pdfDownload(page, downloadUrl, '下载 PDF', file.name, 'action ledger-primary');
      print.replaceWith(download);
      download.focus({ preventScroll: true });
      const sharing = { files: [file] };
      if (navigator.canShare?.(sharing)) {
        const share = action('分享 / 打印', () => {
          share.disabled = true;
          void navigator.share(sharing).then(() => {
            feedback.textContent = '已交给系统处理 PDF。';
          }).catch(error => {
            if (error?.name !== 'AbortError') feedback.textContent = '无法打开分享菜单，可直接下载 PDF。';
          }).finally(() => { share.disabled = false; });
        });
        download.after(share);
      }
      feedback.textContent = 'PDF 已生成，可以下载到本机。';
    } catch (error) {
      if (signal.aborted) return;
      feedback.textContent = error instanceof OfflineFailure
        ? `本机 PDF 资源未就绪 · ${failureLabels[error.reason]}。联网后重试，或返回首页补充离线包。`
        : 'PDF 生成失败。可检查离线包，重新打开预览后重试。';
      print.disabled = false;
    }
  }

  async function prepare() {
    if (!all && sections.length !== ids.length) throw new Error('所选章节已变动，请返回重新选择。');
    fit();
    const needsChecklist = !!documentBody.querySelector('[data-check-id]');
    const local = !options.standard && (needsChecklist || options.budget || options.split) ? await readLocalTrip(meta) : undefined;
    if (signal.aborted) return;
    if (local) applyChecklist(documentBody, local.checklist);
    const personal = local?.ledger;
    if (personal && options.budget) {
      const panel = appendix('预算与实际支出');
      panel.append(ledgerOverview(trip, personal, false));
      documentBody.append(panel);
    }
    if (personal?.settings.split && options.split) {
      const panel = appendix('AA 结算');
      const { content, transfers, transferLabel } = settlementReport(personal);
      content.append(element('h3', '', '建议转账'));
      for (const transfer of transfers) content.append(element('p', '', transferLabel(transfer)));
      if (!transfers.length) content.append(element('p', '', '当前已平账。'));
      panel.append(content);
      documentBody.append(panel);
    }
    for (const image of documentBody.querySelectorAll('img')) image.loading = 'eager';
    await Promise.all([
      document.fonts.ready, Promise.all([...documentBody.querySelectorAll('img')].map(image => image.decode())),
    ]);
    if (signal.aborted) return;
    page.dataset.printReady = 'true';
    feedback.textContent = local?.migrationError ? '无法复查旧资料，预览使用上次保存的本机资料。' : '';
    print.disabled = false;
  }
  requestAnimationFrame(() => {
    if (signal.aborted) return;
    void prepare().catch(error => {
      if (signal.aborted) return;
      const message = formError(error);
      page.dataset.printError = message;
      feedback.textContent = message + ' 可返回检查离线资源后重试。';
    });
  });
  return page;
}

function cover(trip: CompiledTrip) {
  const { meta } = trip;
  const paper = element('section', 'paper print-sheet print-cover');
  if (trip.cover) {
    const photo = element('img');
    photo.alt = '';
    setImage(photo, trip.cover, '704px');
    paper.append(photo);
  }
  paper.append(element('h1', '', meta.name));
  if (meta.title && meta.title !== meta.name) paper.append(element('p', '', meta.title));
  const date = meta.dates?.join(' 至 ') ?? (meta.plannedMonth ? meta.plannedMonth.replace('-', '/') + ' · 计划中' : '计划中');
  paper.append(element('p', 'section-kicker', date));
  const days = trip.sections.filter(section => /^day-\d+$/.test(section.meta.id));
  if (days.length) {
    const summary = element('ul', 'print-route-summary');
    for (const { meta: section } of days) {
      summary.append(element('li', '', [...new Set([section.tab, section.title, section.city].filter(Boolean))].join(' · ')));
    }
    paper.append(summary);
  }
  if (meta.coverCredit && trip.cover) paper.append(element('p', 'print-credit',
    `封面照片 ${meta.coverCredit.title} · ${meta.coverCredit.author} · ${meta.coverCredit.license}`));
  return paper;
}

function appendix(name: string) {
  const paper = element('section', 'paper print-sheet print-appendix');
  paper.append(element('h1', '', name));
  return paper;
}
