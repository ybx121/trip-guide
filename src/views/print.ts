import { budgetHtml } from '../content/components/budget';
import type { CompiledTrip } from '../content/types';
import { InkLayer } from '../ink/render';
import { readPublishedInk, loadPublishedInk } from '../ink/published';
import { appleStandalone } from '../offline/platform';
import type { PrintRoute } from '../router';
import { tripRoute } from '../router';
import { applePencilEnabled } from '../settings';
import { inkKey, inkStore } from '../store/ink';
import { readLedger } from '../store/ledger';
import { anchor, element, setImage } from '../ui/dom';
import { action, formError, status } from '../ui/ledger-fields';
import { pdfDownload } from '../ui/pdf-download';
import { ledgerOverview, settlementReport } from './ledger-panels';
import { sectionView } from './section';

export function renderPrint(trip: CompiledTrip, options: PrintRoute, signal: AbortSignal) {
  const { meta } = trip;
  const all = options.sections === 'all';
  const ids = all ? trip.sections.map(section => section.meta.id) : options.sections as string[];
  const sections = trip.sections.filter(section => ids.includes(section.meta.id));
  const hasCover = all && options.cover;
  const ink = options.ink && (options.standard || applePencilEnabled());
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
  let layers: InkLayer[] = [];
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

  const papers = sections.map(section => {
    const paper = sectionView(trip, section, options.standard ? 'standard-print' : 'private-print');
    paper.classList.add('print-sheet', 'print-chapter');
    for (const detail of paper.querySelectorAll('details')) {
      detail.open = true;
      detail.querySelector('summary')?.addEventListener('click', event => event.preventDefault());
    }
    documentBody.append(paper);
    return { paper, section };
  });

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
    for (const layer of layers) layer.position();
  };
  window.addEventListener('resize', fit, { signal });
  window.addEventListener('beforeprint', () => { for (const layer of layers) layer.position(); }, { signal });
  signal.addEventListener('abort', () => {
    for (const layer of layers) layer.dispose();
    layers = [];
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
    } catch {
      if (signal.aborted) return;
      feedback.textContent = 'PDF 生成失败，请重试，或返回攻略下载标准版 PDF。';
      print.disabled = false;
    }
  }

  async function prepare() {
    if (!all && sections.length !== ids.length) throw new Error('所选章节已变动，请返回重新选择。');
    fit();
    const personal = !options.standard && (options.budget || options.split) ? await readLedger(meta) : undefined;
    if (signal.aborted) return;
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
    const [, , baseline] = await Promise.all([
      document.fonts.ready, Promise.all([...documentBody.querySelectorAll('img')].map(image => image.decode())),
      !ink ? undefined : options.standard ? readPublishedInk(trip) : loadPublishedInk(trip),
    ]);
    if (signal.aborted) return;
    if (ink) {
      const keys = papers.map(({ section }) => inkKey(meta.id, section.meta.id));
      if (!options.standard) await Promise.all(keys.map(key => inkStore.load(key)));
      if (signal.aborted) return;
      if (!options.standard && keys.some(key => inkStore.failed(key))) throw new Error('部分本机笔迹无法读取，请重试。');
      papers.forEach(({ paper, section }, index) => {
        const data = options.standard
          ? baseline?.sections[section.meta.id] : inkStore.current(keys[index]);
        if (!data?.strokes.length) return;
        const strokeData = { ...data, strokes: data.strokes.filter(stroke => !data.deleted.includes(stroke.id)) };
        const layer = new InkLayer(paper);
        layers.push(layer);
        layer.render(strokeData);
        layer.fitPrint(strokeData);
      });
    }
    page.dataset.printReady = 'true';
    feedback.textContent = '';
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
