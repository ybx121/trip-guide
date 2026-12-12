import { element } from './dom';
import { highlighterColors, highlighterWidths, penColors, penWidths, type Stroke, type Tool } from '../ink/schema';

const tools = {
  pen: ['✒️', '笔'],
  highlighter: ['🖍', '荧光笔'],
  eraser: ['🧽', '橡皮'],
} as const;
const colors = { black: '黑色', blue: '蓝色', red: '红色', green: '绿色', purple: '紫色', yellow: '黄色', pink: '粉色' };
export type InkTools = {
  tool: Tool;
  penColor: typeof penColors[number];
  markerColor: typeof highlighterColors[number];
  penSize: number;
  markerSize: number;
};

export function inkButton(label: string, text = label) {
  const button = element('button', '', text);
  button.type = 'button';
  if (label !== text) button.setAttribute('aria-label', label);
  return button;
}

type Actions = {
  tool: (tool: Tool) => void;
  color: (color: Stroke['color']) => void;
  size: (size: number) => void;
  undo: () => void;
  redo: () => void;
  more: () => void;
};

type Dock = 'top' | 'right' | 'bottom' | 'left';
let dock: Dock = 'bottom';

export function inkToolbar(actions: Actions, signal: AbortSignal) {
  const dockArea = element('div', 'ink-dock');
  dockArea.dataset.edge = dock;
  dockArea.hidden = true;
  const bar = element('div', 'ink-toolbar');
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', '手写工具');
  const grip = inkButton('移动工具栏', '⠿');
  grip.className = 'ink-grip';
  grip.title = '拖动至屏幕边缘，也可点击换边';
  const toolsGroup = element('div', 'ink-tools');
  const modes = new Map<Tool, HTMLButtonElement>();
  for (const mode of Object.keys(tools) as Tool[]) {
    const [icon, name] = tools[mode];
    const button = inkButton(name, icon);
    button.title = name;
    button.addEventListener('click', () => actions.tool(mode));
    toolsGroup.append(button);
    modes.set(mode, button);
  }
  const swatches = element('div', 'ink-swatches');
  swatches.setAttribute('role', 'group');
  swatches.setAttribute('aria-label', '颜色');
  const widths = element('div', 'ink-widths');
  widths.setAttribute('role', 'group');
  widths.setAttribute('aria-label', '线宽');
  const history = element('div', 'ink-history');
  const undo = inkButton('撤销', '↶');
  const redo = inkButton('重做', '↷');
  const menu = inkButton('手写菜单', '⋯');
  undo.addEventListener('click', actions.undo);
  redo.addEventListener('click', actions.redo);
  menu.addEventListener('click', actions.more);
  history.append(undo, redo, menu);
  bar.append(grip, toolsGroup, swatches, widths, history);
  dockArea.append(bar);

  let displayedTool: Tool | undefined;
  function update(state: InkTools, canUndo: boolean, canRedo: boolean) {
    for (const [mode, button] of modes) button.setAttribute('aria-pressed', String(mode === state.tool));
    undo.disabled = !canUndo;
    redo.disabled = !canRedo;
    const isPen = state.tool === 'pen';
    const drawing = state.tool !== 'eraser';
    swatches.hidden = !drawing;
    widths.hidden = !drawing;
    if (state.tool !== displayedTool && drawing) {
      swatches.replaceChildren(...(isPen ? penColors : highlighterColors).map(color => {
        const button = inkButton(colors[color]);
        button.textContent = '';
        button.setAttribute('aria-label', colors[color]);
        button.dataset.color = color;
        button.className = isPen ? 'ink-pen-color' : 'ink-marker-color';
        button.style.setProperty('--swatch', `var(--ink-${isPen ? 'pen' : 'marker'}-${color})`);
        button.addEventListener('click', () => actions.color(color));
        return button;
      }));
      widths.replaceChildren(...(isPen ? penWidths : highlighterWidths).map((size, index) => {
        const button = inkButton(`${['细', '中', '粗'][index]}线`, '');
        button.dataset.size = String(size);
        button.style.setProperty('--sample-width', `${2 + index * 2}px`);
        button.append(element('span', 'ink-width-sample'));
        button.addEventListener('click', () => actions.size(size));
        return button;
      }));
    }
    displayedTool = state.tool;
    for (const button of swatches.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.color === (isPen ? state.penColor : state.markerColor)));
    }
    for (const button of widths.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(Number(button.dataset.size) === (isPen ? state.penSize : state.markerSize)));
    }
  }

  const edges: Dock[] = ['bottom', 'right', 'top', 'left'];
  let drag: { id: number; x: number; y: number; left: number; top: number; moved: boolean } | undefined;
  let draggedAt = -Infinity;
  const setDock = (edge: Dock) => { dock = edge; dockArea.dataset.edge = edge; };
  grip.addEventListener('click', event => {
    if (event.detail && performance.now() - draggedAt < 400) return;
    setDock(edges[(edges.indexOf(dock) + 1) % edges.length]);
  }, { signal });
  grip.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag) return;
    const rect = bar.getBoundingClientRect();
    const bounds = dockArea.getBoundingClientRect();
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left - bounds.left, top: rect.top - bounds.top, moved: false };
    try { grip.setPointerCapture(event.pointerId); } catch { /* Window listeners handle uncaptured input. */ }
  }, { signal });
  window.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 6) return;
    drag.moved = true;
    dockArea.classList.add('ink-dragging');
    const x = Math.min(Math.max(0, drag.left + dx), Math.max(0, dockArea.clientWidth - bar.offsetWidth));
    const y = Math.min(Math.max(0, drag.top + dy), Math.max(0, dockArea.clientHeight - bar.offsetHeight));
    bar.style.setProperty('--drag-x', `${x}px`);
    bar.style.setProperty('--drag-y', `${y}px`);
  }, { signal });
  function endDrag(event: PointerEvent) {
    if (!drag || drag.id !== event.pointerId) return;
    if (drag.moved) {
      draggedAt = performance.now();
      if (event.type === 'pointerup') {
        const edgeDistances = [innerHeight - event.clientY, innerWidth - event.clientX, event.clientY, event.clientX];
        setDock(edges[edgeDistances.indexOf(Math.min(...edgeDistances))]);
      }
    }
    dockArea.classList.remove('ink-dragging');
    drag = undefined;
  }
  window.addEventListener('pointerup', endDrag, { signal });
  window.addEventListener('pointercancel', endDrag, { signal });
  return { dock: dockArea, update };
}
