import { paperCoordinates } from './anchor';
import { maxStrokePoints, type StrokePoint, type Tool } from './schema';

type Listener = {
  canDraw: () => boolean;
  tool: () => Tool;
  preview: (points: StrokePoint[], recent: StrokePoint[], tool: Tool) => void;
  finish: (points: StrokePoint[], tool: Tool) => void;
  cancel: () => void;
};

export function bindPencil(surface: HTMLElement, paper: HTMLElement, listener: Listener, signal: AbortSignal) {
  let stroke: { id: number; tool: Tool; points: StrokePoint[] } | undefined;
  let lastPen: { time: number; x: number; y: number } | undefined;
  let frame = 0;

  function onPaper(x: number, y: number) {
    const rect = paper.getBoundingClientRect();
    const area = surface.getBoundingClientRect();
    return y >= rect.top && y <= rect.bottom && x >= area.left && x <= area.right;
  }

  function addPoints(events: PointerEvent[], release = false) {
    if (!stroke || !events.length) return;
    const position = paperCoordinates(paper);
    const recent: StrokePoint[] = [];
    for (const event of events) {
      if (stroke.points.length >= maxStrokePoints) break;
      const previous = stroke.points.at(-1);
      const point: StrokePoint = [
        position.x(event.clientX), position.y(event.clientY),
        event.pressure || (release ? (previous?.[2] ?? .5) : .5),
      ];
      if (previous && point[0] === previous[0] && point[1] === previous[1]) continue;
      stroke.points.push(point);
      recent.push(point);
    }
    if (stroke.tool === 'eraser') {
      if (recent.length) listener.preview(stroke.points, recent, stroke.tool);
    } else if (!frame) {
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (stroke) listener.preview(stroke.points, recent, stroke.tool);
      });
    }
  }

  function reset() {
    cancelAnimationFrame(frame);
    frame = 0;
    const id = stroke?.id;
    stroke = undefined;
    if (id !== undefined && surface.hasPointerCapture(id)) surface.releasePointerCapture(id);
    listener.cancel();
  }

  function blockStylusScroll(event: TouchEvent) {
    if (!listener.canDraw() || !event.cancelable || !event.changedTouches.length) return;
    const penTouches = Array.from(event.changedTouches) as (Touch & { touchType?: string })[];
    if (penTouches.every(touch => touch.touchType === 'stylus' && (stroke || onPaper(touch.clientX, touch.clientY)))) {
      event.preventDefault();
    }
  }

  surface.addEventListener('touchstart', blockStylusScroll, { passive: false, signal });
  surface.addEventListener('touchmove', blockStylusScroll, { passive: false, signal });
  window.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'pen') lastPen = undefined;
  }, { capture: true, signal });
  surface.addEventListener('pointerdown', event => {
    if (!listener.canDraw() || event.defaultPrevented || event.pointerType !== 'pen' || event.button !== 0 || stroke ||
        !onPaper(event.clientX, event.clientY)) return;
    event.preventDefault();
    stroke = { id: event.pointerId, tool: listener.tool(), points: [] };
    try { surface.setPointerCapture(event.pointerId); } catch { /* Window listeners still handle the gesture. */ }
    addPoints([event]);
  }, { signal });
  window.addEventListener('pointermove', event => {
    if (!stroke || event.pointerId !== stroke.id) return;
    if (event.cancelable) event.preventDefault();
    const coalesced = event.getCoalescedEvents?.();
    addPoints(coalesced?.length ? coalesced : [event]);
  }, { capture: true, passive: false, signal });
  window.addEventListener('pointerup', event => {
    if (!stroke || event.pointerId !== stroke.id) return;
    lastPen = { time: performance.now(), x: event.clientX, y: event.clientY };
    addPoints([event], true);
    const { points, tool } = stroke;
    try { if (points.length) listener.finish(points, tool); }
    finally { reset(); }
  }, { capture: true, signal });
  const cancel = (event: PointerEvent) => {
    if (event.pointerId === stroke?.id) reset();
  };
  window.addEventListener('pointercancel', cancel, { signal });
  surface.addEventListener('lostpointercapture', cancel, { signal });
  document.addEventListener('visibilitychange', () => { if (document.hidden && stroke) reset(); }, { signal });
  surface.addEventListener('contextmenu', event => {
    if (stroke || (listener.canDraw() && event instanceof PointerEvent && event.pointerType === 'pen' && onPaper(event.clientX, event.clientY))) event.preventDefault();
  }, { signal });
  surface.addEventListener('click', event => {
    const stylusClick = event instanceof PointerEvent && event.pointerType === 'pen' &&
      listener.canDraw() && onPaper(event.clientX, event.clientY);
    // Some WebKit versions dispatch the compatibility click as a MouseEvent.
    const compatibilityClick = event.detail > 0 && lastPen && performance.now() - lastPen.time < 700 &&
      Math.hypot(event.clientX - lastPen.x, event.clientY - lastPen.y) < 24;
    if (stylusClick || compatibilityClick) {
      lastPen = undefined;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, { capture: true, signal });

  return { reset, isDrawing: () => stroke !== undefined };
}
