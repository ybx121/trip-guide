import { getStroke } from 'perfect-freehand';
import { paperCoordinates } from './anchor';
import { decodePoints, paperWidth, topAnchor, type InkSection, type Stroke, type StrokePoint } from './schema';

const svgNS = 'http://www.w3.org/2000/svg';
type Style = Pick<Stroke, 'tool' | 'color' | 'size'>;
const number = (value: number) => Number(value.toFixed(1));

function createSVG(kind: 'ink' | 'ink-live') {
  const svg = document.createElementNS(svgNS, 'svg');
  svg.classList.add(kind);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('width', String(paperWidth));
  svg.setAttribute('height', '1');
  return svg;
}

function paint(path: SVGPathElement, points: StrokePoint[], { color, size, tool }: Style, done: boolean) {
  if (!points.length) {
    path.removeAttribute('d');
    return;
  }
  path.dataset.tool = tool;
  path.dataset.color = color;
  if (tool === 'highlighter') {
    const [[x, y]] = points;
    const line = points.length === 1 ? [[x - size / 2, y], [x + size / 2, y]] : points;
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', `var(--ink-marker-${color}, var(--ink-marker-yellow))`);
    path.setAttribute('stroke-width', String(size));
    path.setAttribute('stroke-linecap', 'butt');
    path.setAttribute('stroke-linejoin', 'round');
    path.setAttribute('d', line.map(([x, y], index) => `${index ? 'L' : 'M'}${number(x)},${number(y)}`).join(' '));
    return;
  }
  path.removeAttribute('stroke');
  path.setAttribute('fill', `var(--ink-pen-${color}, var(--ink-pen-black))`);
  const outline = getStroke(points, { size, thinning: 0.6, smoothing: 0.55, streamline: 0.45, simulatePressure: false, last: done });
  path.setAttribute('d', outline.map(([x, y], index) => `${index ? 'L' : 'M'}${number(x)},${number(y)}`).join(' ') + 'Z');
}

export class InkLayer {
  private blocks = new Map<string, HTMLElement>();
  private layers = new Map<string, SVGSVGElement>();
  private paths = new Map<string, { path: SVGPathElement; stroke: Stroke }>();
  private live = createSVG('ink-live');
  private livePath = document.createElementNS(svgNS, 'path');
  private observer: ResizeObserver;
  private frame = 0;

  constructor(private paper: HTMLElement) {
    this.blocks.set(topAnchor, paper);
    for (const block of paper.querySelectorAll<HTMLElement>('[data-block][id]')) this.blocks.set(block.id, block);
    this.live.append(this.livePath);
    paper.append(this.live);
    this.observer = new ResizeObserver(() => this.schedulePosition());
    for (const block of this.blocks.values()) this.observer.observe(block);
  }

  private schedulePosition() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.position();
    });
  }

  render(ink: InkSection) {
    const attached = ink.strokes.filter(stroke => this.blocks.has(stroke.anchor));
    const keep = new Set(attached.map(stroke => stroke.id));
    for (const [id, record] of this.paths) {
      if (!keep.has(id)) {
        record.path.remove();
        this.paths.delete(id);
      }
    }
    for (const stroke of attached) {
      const previous = this.paths.get(stroke.id);
      // Merging IndexedDB preserves values but creates new object identities on every write.
      if (previous?.stroke === stroke) continue;
      if (previous && (previous.stroke.updatedAt ?? previous.stroke.t) === (stroke.updatedAt ?? stroke.t) &&
          previous.stroke.anchor === stroke.anchor && previous.stroke.pts.toString() === stroke.pts.toString()) continue;
      let layer = this.layers.get(stroke.anchor);
      if (!layer) {
        const block = this.blocks.get(stroke.anchor)!;
        layer = createSVG('ink');
        layer.dataset.anchor = stroke.anchor;
        block.append(layer);
        this.layers.set(stroke.anchor, layer);
      }
      const path = previous?.path ?? document.createElementNS(svgNS, 'path');
      path.dataset.strokeId = stroke.id;
      paint(path, decodePoints(stroke.pts), stroke, true);
      if (path.parentNode !== layer) layer.append(path);
      this.paths.set(stroke.id, { path, stroke });
    }
    for (const [id, layer] of this.layers) {
      if (!layer.childElementCount) {
        layer.remove();
        this.layers.delete(id);
      }
    }
    this.position();
  }

  position() {
    const coords = paperCoordinates(this.paper);
    for (const [id, layer] of this.layers) {
      const block = this.blocks.get(id)!;
      if (!block.getClientRects().length) continue;
      layer.style.left = `${-coords.x(block.getBoundingClientRect().left) - block.clientLeft}px`;
      layer.style.top = `${-block.clientTop}px`;
    }
    this.live.style.left = `${-this.paper.clientLeft}px`;
    this.live.style.top = `${-this.paper.clientTop}px`;
  }

  liveStroke(points: StrokePoint[], style: Style) {
    paint(this.livePath, points, style, false);
  }

  resetLive() { this.livePath.removeAttribute('d'); }
  fade(id: string) { this.paths.get(id)?.path.classList.add('ink-erasing'); }
  restore() { for (const { path } of this.paths.values()) path.classList.remove('ink-erasing'); }

  anchorTop(anchor: string) {
    const block = this.blocks.get(anchor);
    if (!block?.getClientRects().length || block.matches('details:not([open]), details:not([open]) *')) return undefined;
    return paperCoordinates(this.paper).y(block.getBoundingClientRect().top);
  }

  orphaned(ink: InkSection) { return ink.strokes.filter(stroke => !this.blocks.has(stroke.anchor)); }

  fitPrint(ink: InkSection) {
    let left = 0;
    let right = paperWidth;
    for (const stroke of ink.strokes) {
      if (this.anchorTop(stroke.anchor) === undefined) continue;
      for (let index = 0; index < stroke.pts.length; index += 3) {
        const x = stroke.pts[index] / 10;
        left = Math.min(left, x - stroke.size);
        right = Math.max(right, x + stroke.size);
      }
    }
    this.paper.style.setProperty('--print-ink-left', `${-left}px`);
    this.paper.style.setProperty('--print-zoom', String(Math.min(.878, 702 / (right - left))));
    this.position();
  }

  dispose() {
    this.observer.disconnect();
    cancelAnimationFrame(this.frame);
  }
}

export function strokePreview(stroke: Stroke) {
  const points = decodePoints(stroke.pts);
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const padding = stroke.size + 2;
  const width = Math.max(...xs) - Math.min(...xs) + padding * 2;
  const height = Math.max(...ys) - Math.min(...ys) + padding * 2;
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', `${Math.min(...xs) - padding} ${Math.min(...ys) - padding} ${width} ${height}`);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svgNS, 'path');
  paint(path, points, stroke, true);
  svg.append(path);
  return svg;
}
