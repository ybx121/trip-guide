import { element } from './dom';
import { inkButton } from './ink-toolbar';
import { strokePreview } from '../ink/render';
import type { Stroke } from '../ink/schema';

export function orphanTray(actions: {
  select: (stroke: Stroke) => void;
  drop: (stroke: Stroke, x: number, y: number) => void;
  remove: (stroke: Stroke) => void;
}, signal: AbortSignal) {
  const panel = element('aside', 'ink-orphans');
  panel.hidden = true;
  panel.setAttribute('aria-label', '未归位的笔记');
  const header = element('header');
  const close = inkButton('关闭未归位的笔记', '×');
  const title = element('h2', '', '未归位的笔记');
  header.append(title, close);
  const instruction = element('p', 'ink-orphan-hint', '把笔迹拖到纸上，也可先选笔迹，再点目标位置。');
  const list = element('ul');
  panel.append(header, instruction, list);
  let selected: Stroke | undefined;
  let drag: { x: number; y: number; id: number; stroke: Stroke; ghost?: HTMLElement } | undefined;
  let droppedAt = -Infinity;
  let previous = '';

  function setSelected(stroke?: Stroke) {
    selected = stroke;
    for (const button of list.querySelectorAll<HTMLButtonElement>('button[data-orphan]')) {
      button.setAttribute('aria-pressed', String(button.dataset.orphan === stroke?.id));
    }
    instruction.textContent = stroke ? '已选中笔迹。在纸上点按目标位置。' : '把笔迹拖到纸上，也可先选笔迹，再点目标位置。';
  }

  close.addEventListener('click', () => {
    panel.hidden = true;
    setSelected();
  }, { signal });

  window.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.id) return;
    if (!drag.ghost && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) >= 6) {
      drag.ghost = element('div', 'ink-drag-preview');
      drag.ghost.append(strokePreview(drag.stroke));
      panel.append(drag.ghost);
    }
    if (drag.ghost) {
      drag.ghost.style.left = `${event.clientX}px`;
      drag.ghost.style.top = `${event.clientY}px`;
    }
  }, { signal });
  function end(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.id) return;
    if (drag.ghost) {
      drag.ghost.remove();
      droppedAt = performance.now();
      if (event.type === 'pointerup') actions.drop(drag.stroke, event.clientX, event.clientY);
    }
    drag = undefined;
  }
  window.addEventListener('pointerup', end, { signal });
  window.addEventListener('pointercancel', end, { signal });

  function update(strokes: Stroke[]) {
    const signature = strokes.map(stroke => `${stroke.id}:${stroke.updatedAt ?? stroke.t}`).join(',');
    if (signature === previous && list.childElementCount) return;
    previous = signature;
    list.replaceChildren();
    if (!strokes.some(stroke => stroke.id === selected?.id)) setSelected();
    if (!strokes.length) list.append(element('li', 'ink-orphan-empty', '这一章的笔迹都已归位。'));
    for (const stroke of strokes) {
      const row = element('li');
      const choose = inkButton(`放置笔迹（原块 ${stroke.anchor}）`, '');
      choose.dataset.orphan = stroke.id;
      choose.setAttribute('aria-pressed', String(selected?.id === stroke.id));
      choose.append(strokePreview(stroke), element('span', '', stroke.anchor));
      choose.addEventListener('pointerdown', event => {
        if (event.button !== 0 || drag) return;
        drag = { x: event.clientX, y: event.clientY, id: event.pointerId, stroke };
        try { choose.setPointerCapture(event.pointerId); } catch { /* Window listeners handle uncaptured input. */ }
      });
      choose.addEventListener('click', event => {
        if (event.detail && performance.now() - droppedAt < 400) return;
        setSelected(stroke);
        actions.select(stroke);
      });
      const remove = inkButton(`删除笔迹（原块 ${stroke.anchor}）`, '删除');
      remove.addEventListener('click', () => actions.remove(stroke));
      row.append(choose, remove);
      list.append(row);
    }
  }

  return { panel, update, selected: () => selected, deselect: () => setSelected() };
}
