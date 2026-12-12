import { installRequiredForLocalWrites } from '../offline/platform';
import type { CompiledSection, CompiledTrip } from '../content/types';
import { fontLabels, getPreference, pencilAlways, savePreference, setReadingBodyFont } from '../settings';
import { exportBackup, readBackup } from '../store/ink-backup';
import { inkKey, inkStore } from '../store/ink';
import { showDialog } from '../ui/dialogs';
import { element } from '../ui/dom';
import { orphanTray } from '../ui/ink-orphans';
import { inkButton, inkToolbar, type InkTools } from '../ui/ink-toolbar';
import { blockBounds, chooseAnchor, moveStroke, paperCoordinates, strokeCenter } from './anchor';
import { eraserTarget } from './eraser';
import { InkHistory } from './history';
import { bindPencil } from './input';
import { backupStamp, countPending, mergeInk } from './merge';
import { InkLayer } from './render';
import { loadPublishedInk } from './published';
import {
  encodePoints, makeBackup, newStrokeId, paperWidth, parseBackup, type InkSection, type Stroke, type StrokePoint, type Tool,
} from './schema';

type Surface = { page: HTMLElement; paper: HTMLElement; main: HTMLElement; ink: HTMLButtonElement; more: HTMLButtonElement };
const histories = new Map<string, InkHistory>();
const toolState: InkTools = { tool: 'pen', penColor: 'black', penSize: 2, markerColor: 'yellow', markerSize: 16 };
let writingTrip: string | undefined;
const supportedPaper = '(min-width: 800px)';
const shortTouchScreen = '(pointer: coarse) and (max-height: 500px)';

export function connectInk({ page, paper, main, ink, more }: Surface, trip: CompiledTrip, section: CompiledSection, exportSection?: () => void) {
  const { id: tripId } = trip.meta;
  const key = inkKey(tripId, section.meta.id);
  const history = histories.get(key) ?? new InkHistory();
  histories.set(key, history);
  const abort = new AbortController();
  const { signal } = abort;
  const layer = new InkLayer(paper);
  const wide = matchMedia(supportedPaper);
  const shortTouch = matchMedia(shortTouchScreen);
  const canUsePaper = () => wide.matches && !shortTouch.matches;
  const alwaysWrite = pencilAlways();
  const installRequired = installRequiredForLocalWrites();
  let viewingPublished = false;
  const visibilityKey = `trip-guide/ink-hidden/${tripId}`;
  let visible = getPreference(visibilityKey) !== '1';
  let ready = false;
  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  let erased = new Map<string, Stroke>();
  let eraserTargets: { stroke: Stroke; hit: ReturnType<typeof eraserTarget> }[] | undefined;
  let previousPoint: [number, number] | undefined;
  const status = element('div', 'ink-status');
  status.setAttribute('role', 'status');
  status.hidden = true;
  const storageError = element('p', 'ink-storage-error', '笔迹暂时无法保存到此浏览器。可先导出手写备份。');
  storageError.setAttribute('role', 'status');
  storageError.hidden = true;
  const fontHint = inkButton('', '');
  fontHint.className = 'ink-font-hint';
  fontHint.hidden = true;
  const publishedToggle = inkButton('查看公开笔迹');
  publishedToggle.className = 'published-ink-toggle';
  publishedToggle.hidden = true;
  const installNote = element('p', 'ink-install-note', '从 Safari 分享菜单选择「添加到主屏幕」，再从主屏幕打开即可手写。');
  installNote.hidden = true;
  paper.before(fontHint, storageError, installNote, publishedToggle);

  const data = () => inkStore.current(key);
  const manual = () => writingTrip === tripId;
  const displayedInk = () => viewingPublished ? inkStore.published(key) : data();
  const canDraw = () => ready && visible && !installRequired && canUsePaper() && (manual() || alwaysWrite) && !tray.selected();
  const commit = (patch: InkSection) => {
    inkStore.edit(key, patch);
    updateControls();
  };

  function tell(message: string) {
    if (signal.aborted) return;
    clearTimeout(statusTimer);
    status.textContent = message;
    status.hidden = false;
    statusTimer = setTimeout(() => { status.hidden = true; }, 4200);
  }

  function showInk(value: boolean) {
    visible = value;
    savePreference(visibilityKey, value ? '0' : '1');
    updateControls();
  }

  function style(tool: Stroke['tool']) {
    return tool === 'pen'
      ? { tool, color: toolState.penColor, size: toolState.penSize }
      : { tool, color: toolState.markerColor, size: toolState.markerSize };
  }

  const toolbar = inkToolbar({
    tool: tool => { resetGesture(); toolState.tool = tool; updateControls(); },
    color: color => {
      resetGesture();
      if (toolState.tool === 'pen' && color !== 'yellow' && color !== 'pink') toolState.penColor = color;
      if (toolState.tool === 'highlighter' && (color === 'yellow' || color === 'green' || color === 'pink')) toolState.markerColor = color;
      updateControls();
    },
    size: size => {
      resetGesture();
      if (toolState.tool === 'pen') toolState.penSize = size;
      else if (toolState.tool === 'highlighter') toolState.markerSize = size;
      updateControls();
    },
    undo: () => { resetGesture(); commit(history.undo(data())); },
    redo: () => { resetGesture(); commit(history.redo(data())); },
    more: openMenu,
  }, signal);

  function reattach(stroke: Stroke, clientX: number, clientY: number) {
    if (!canUsePaper()) return;
    const coords = paperCoordinates(paper);
    const surface = main.getBoundingClientRect();
    if (clientX < surface.left || clientX > surface.right || clientY < coords.rect.top || clientY > coords.rect.bottom) {
      tell('把笔迹放在纸张或同一高度的页边。');
      return;
    }
    const current = layer.orphaned(data()).find(item => item.id === stroke.id);
    if (!current) return;
    const x = coords.x(clientX), y = coords.y(clientY);
    const anchor = chooseAnchor(x, y, blockBounds(paper));
    commit(history.record([{ before: current, after: moveStroke(current, anchor, x, y) }], data()));
    tray.deselect();
    tell('笔迹已归位');
  }

  const tray = orphanTray({
    select: () => { resetGesture(); },
    drop: reattach,
    remove: stroke => { commit(history.record([{ before: stroke }], data())); tell('已删除笔迹，可撤销'); },
  }, signal);

  page.append(toolbar.dock, tray.panel, status);

  let placed: { time: number; x: number; y: number } | undefined;
  main.addEventListener('pointerdown', event => {
    placed = undefined;
    const orphan = tray.selected();
    if (!orphan || event.button !== 0 || !canUsePaper()) return;
    const rect = paper.getBoundingClientRect();
    if (event.clientY < rect.top || event.clientY > rect.bottom) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    reattach(orphan, event.clientX, event.clientY);
    placed = { time: performance.now(), x: event.clientX, y: event.clientY };
  }, { capture: true, signal });
  main.addEventListener('click', event => {
    if (!placed || !event.detail || performance.now() - placed.time > 700 ||
        Math.hypot(event.clientX - placed.x, event.clientY - placed.y) > 24) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    placed = undefined;
  }, { capture: true, signal });

  const { reset: resetGesture, isDrawing } = bindPencil(main, paper, {
    canDraw,
    tool: () => toolState.tool,
    preview(points, recent, tool) {
      if (tool !== 'eraser') {
        layer.liveStroke(points, style(tool));
        return;
      }
      eraserTargets ??= data().strokes.flatMap(stroke => {
        const top = layer.anchorTop(stroke.anchor);
        return top === undefined ? [] : [{ stroke, hit: eraserTarget(stroke, top) }];
      });
      for (const [x, y] of recent) {
        const point: [number, number] = [x, y];
        for (const { stroke, hit } of eraserTargets) {
          if (!erased.has(stroke.id) && hit(previousPoint ?? point, point)) {
            erased.set(stroke.id, stroke);
            layer.fade(stroke.id);
          }
        }
        previousPoint = point;
      }
    },
    finish(points, tool) {
      if (tool === 'eraser') {
        commit(history.record([...erased.values()].map(stroke => ({ before: stroke })), data()));
        return;
      }
      const center = strokeCenter(points);
      const anchor = chooseAnchor(center.x, center.y, blockBounds(paper));
      const stroke: Stroke = {
        id: newStrokeId(), anchor: anchor.id, ...style(tool), font: currentFont(), t: Date.now(),
        pts: encodePoints(points.map(([x, y, pressure]): StrokePoint => [x, y - anchor.top, pressure])),
      };
      commit(history.record([{ after: stroke }], data()));
    },
    cancel() {
      layer.resetLive();
      layer.restore();
      erased = new Map();
      eraserTargets = undefined;
      previousPoint = undefined;
    },
  }, signal);

  function currentFont(): Stroke['font'] {
    const font = document.documentElement.dataset.fontBody;
    return font === 'song' || font === 'kai' ? font : 'sans';
  }

  let targetFont: Stroke['font'] | undefined;
  fontHint.addEventListener('click', () => {
    if (!targetFont) return;
    setReadingBodyFont(targetFont, trip);
    updateControls();
    void document.fonts.ready.then(() => { if (!signal.aborted) layer.position(); });
  }, { signal });

  function updateControls() {
    ink.disabled = !ready || !canUsePaper() || installRequired;
    installNote.hidden = !installRequired || !canUsePaper();
    publishedToggle.hidden = canUsePaper() || !visible || !inkStore.published(key).strokes.length;
    publishedToggle.textContent = viewingPublished ? '返回流式阅读' : '查看公开笔迹';
    publishedToggle.setAttribute('aria-pressed', String(viewingPublished));
    ink.setAttribute('aria-pressed', String(manual() && canUsePaper()));
    ink.title = canUsePaper() ? '切换手写模式' : '请在宽版纸张上手写';
    more.disabled = !ready;
    page.classList.toggle('ink-hidden', !visible);
    paper.classList.toggle('ink-writing', canDraw());
    storageError.hidden = !inkStore.failed(key);
    toolbar.dock.hidden = !manual() || !canUsePaper() || installRequired;
    toolbar.update(toolState, history.canUndo, history.canRedo);
    const orphans = new Set(layer.orphaned(data()).map(stroke => stroke.id));
    const strokes = data().strokes.filter(stroke => !orphans.has(stroke.id));
    const counts = { sans: 0, song: 0, kai: 0 };
    for (const stroke of strokes) counts[stroke.font]++;
    targetFont = (Object.keys(counts) as Stroke['font'][]).find(font => font !== currentFont() && counts[font] > strokes.length / 2);
    fontHint.hidden = !targetFont || !visible || !canUsePaper();
    if (targetFont) fontHint.textContent = `笔记写于「${fontLabels[targetFont]}」排版 · 切换回去`;
  }

  async function importFile(file: File) {
    try {
      const backup = parseBackup(await readBackup(file), tripId);
      const records = Object.entries(backup.sections);
      await Promise.all(records.map(([section]) => inkStore.load(inkKey(tripId, section))));
      const changed: string[] = [];
      for (const [id, incoming] of records) {
        const destination = inkKey(tripId, id);
        const previous = inkStore.current(destination);
        const merged = mergeInk(previous, incoming);
        if (JSON.stringify(previous) === JSON.stringify(merged)) continue;
        histories.get(destination)?.clear();
        inkStore.edit(destination, incoming);
        changed.push(destination);
      }
      await Promise.all(changed.map(destination => inkStore.flush(destination)));
      tell(changed.length
        ? (changed.some(destination => inkStore.failed(destination)) ? '已读取备份，部分笔迹暂未写入本机。' : '已合并手写备份')
        : '本机已有这份备份中的笔迹');
    } catch (error) {
      tell(error instanceof Error ? error.message : '无法导入手写备份');
    }
  }

  function openMenu() {
    const panel = element('div', 'ink-menu');
    const title = element('h2', '', '手写笔记');
    title.id = 'dialog-title';
    const count = element('p', 'ink-menu-meta', '正在读取手写备份状态…');
    const actions = element('div', 'ink-menu-actions');
    const exportButton = inkButton('导出手写');
    const importButton = inkButton('导入手写');
    const show = inkButton(visible ? '隐藏笔迹' : '显示笔迹');
    const orphans = layer.orphaned(data()).length;
    const orphanButton = inkButton(orphans ? `未归位的笔记（${orphans}）` : '未归位的笔记');
    const clear = inkButton('清空本章');
    clear.className = 'ink-danger';
    importButton.disabled = installRequired;
    clear.disabled = installRequired || !data().strokes.length;
    orphanButton.disabled = installRequired || !canUsePaper();
    exportButton.disabled = true;
    const input = element('input');
    input.type = 'file';
    input.accept = 'application/json,.json';
    input.hidden = true;
    const storageNote = element('p', 'ink-menu-meta', installRequired
      ? '从主屏幕打开应用后，可导入或修改笔迹。'
      : '笔记保存在当前浏览器。浏览器与主屏幕应用可能各自保有笔记，可用备份在设备间转移。');
    actions.append(exportButton, importButton, show, orphanButton, clear);
    panel.append(title, count, actions, input, storageNote);
    const dialog = showDialog(panel);
    if (exportSection) {
      const pdf = inkButton('导出本页 PDF');
      actions.prepend(pdf);
      pdf.addEventListener('click', () => { dialog.close(); exportSection(); });
    }
    const snapshot = inkStore.trip(tripId);
    void Promise.all([snapshot, inkStore.lastBackup(tripId)]).then(([backup, last]) => {
      if (!dialog.open) return;
      const pending = countPending(backupStamp(backup.localSections), last);
      count.textContent = backup.complete
        ? (pending ? `已有 ${pending} 笔改动未导出` : '当前没有待备份的笔迹改动')
        : '部分本地笔迹暂时无法读取，可导出当前可读取的笔迹。';
      exportButton.disabled = false;
      exportButton.addEventListener('click', () => {
        const stamp = backupStamp(backup.localSections);
        void exportBackup(makeBackup(tripId, backup.sections)).then(async exported => {
          if (!exported) return;
          if (backup.complete) await inkStore.markBackup(tripId, stamp);
          dialog.close();
          tell('已导出手写备份');
        }).catch(() => tell('无法记录备份状态，请保留已导出的文件。'));
      });
    });
    importButton.addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (file) { dialog.close(); void importFile(file); }
    });
    show.addEventListener('click', () => { dialog.close(); resetGesture(); showInk(!visible); });
    orphanButton.addEventListener('click', () => {
      dialog.close();
      tray.panel.hidden = false;
      tray.update(layer.orphaned(data()));
      tray.panel.querySelector('button')?.focus();
    });
    clear.addEventListener('click', () => {
      if (!window.confirm('清空本章所有笔迹？这次操作可以撤销。')) return;
      dialog.close();
      commit(history.record(data().strokes.map(stroke => ({ before: stroke })), data()));
      tell('已清空本章，可撤销');
    });
  }

  function refresh(strokes: InkSection) {
    if (ready) layer.render(displayedInk());
    tray.update(layer.orphaned(strokes));
    updateControls();
  }

  function changeViewport() {
    resetGesture();
    if (!canUsePaper()) { tray.panel.hidden = true; tray.deselect(); }
    if (canUsePaper() && viewingPublished) setPublishedView(false);
    resizePublishedPage();
    updateControls();
    layer.position();
  }

  function resizePublishedPage() {
    if (viewingPublished) paper.style.setProperty('--published-paper-zoom', String(Math.min(main.clientWidth / paperWidth, 1)));
  }

  function setPublishedView(open: boolean) {
    viewingPublished = open;
    page.dataset.publishedPaper = String(open);
    resizePublishedPage();
    layer.render(displayedInk());
    updateControls();
  }

  const unsubscribe = inkStore.subscribe(key, refresh);
  publishedToggle.addEventListener('click', () => setPublishedView(!viewingPublished), { signal });
  ink.addEventListener('click', () => {
    resetGesture();
    writingTrip = manual() ? undefined : tripId;
    if (manual()) showInk(true);
    else updateControls();
  }, { signal });
  more.addEventListener('click', openMenu, { signal });
  wide.addEventListener('change', changeViewport, { signal });
  shortTouch.addEventListener('change', changeViewport, { signal });
  window.addEventListener('resize', () => {
    resizePublishedPage();
    layer.position();
  }, { signal });
  window.addEventListener('beforeprint', () => layer.position(), { signal });
  paper.addEventListener('toggle', () => layer.position(), { capture: true, signal });
  updateControls();

  const baseline = loadPublishedInk(trip).catch(() => tell('暂时无法读取公开笔迹，联网后可重试。'));
  void Promise.all([inkStore.load(key), document.fonts.ready, baseline]).then(() => {
    if (signal.aborted) return;
    ready = true;
    refresh(data());
    const day = new Intl.DateTimeFormat('sv-SE', { timeZone: trip.meta.timezone }).format(new Date());
    const reminder = `trip-guide/ink-reminder/${tripId}`;
    if (getPreference(reminder) === day) return;
    void Promise.all([inkStore.trip(tripId), inkStore.lastBackup(tripId)]).then(([tripInk, backup]) => {
      if (signal.aborted || !tripInk.complete || !countPending(backupStamp(tripInk.localSections), backup)) return;
      savePreference(reminder, day);
      tell('手写笔记有新改动，可在「更多操作」中备份。');
    });
  });

  return {
    isWriting: () => (manual() && canUsePaper() && !installRequired) || isDrawing(),
    dispose() {
      abort.abort();
      resetGesture();
      unsubscribe();
      layer.dispose();
      clearTimeout(statusTimer);
      void inkStore.flush(key);
    },
  };
}
