import { decodePoints, encodePoints, topAnchor, type Stroke, type StrokePoint } from './schema';

export type BlockBounds = { id: string; top: number; bottom: number; left: number; right: number; depth: number };
export type InkOrigin = { id: string; top: number };

function includesX(block: BlockBounds, x: number) {
  return x >= block.left && x <= block.right;
}

export function chooseAnchor(x: number, y: number, blocks: BlockBounds[]): InkOrigin {
  const containing = blocks.filter(block => y >= block.top && y < block.bottom);
  containing.sort((a, b) => b.depth - a.depth || Number(includesX(b, x)) - Number(includesX(a, x)) || b.top - a.top);
  const preceding = () => blocks.filter(block => block.bottom <= y)
    .sort((a, b) => b.bottom - a.bottom || b.depth - a.depth || Number(includesX(b, x)) - Number(includesX(a, x)))[0];
  return containing[0] ?? preceding() ?? { id: topAnchor, top: 0 };
}

export function strokeCenter(points: StrokePoint[]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
}

export function moveStroke(stroke: Stroke, anchor: InkOrigin, x: number, y: number): Stroke {
  const points = decodePoints(stroke.pts);
  const center = strokeCenter(points);
  return {
    ...stroke, anchor: anchor.id,
    pts: encodePoints(points.map(([px, py, pressure]) => [px + x - center.x, py + y - center.y - anchor.top, pressure])),
  };
}

export function paperCoordinates(paper: HTMLElement) {
  const rect = paper.getBoundingClientRect();
  const scale = rect.width / paper.offsetWidth || 1;
  return {
    rect, scale,
    x: (clientX: number) => (clientX - rect.left) / scale,
    y: (clientY: number) => (clientY - rect.top) / scale,
  };
}

export function blockBounds(paper: HTMLElement) {
  const origin = paperCoordinates(paper);
  const results: BlockBounds[] = [];
  for (const block of paper.querySelectorAll<HTMLElement>('[data-block][id]')) {
    const rect = block.getBoundingClientRect();
    if (!rect.height || !block.getClientRects().length || block.matches('details:not([open]), details:not([open]) *')) continue;
    let depth = 0;
    for (let parent = block.parentElement; parent && parent !== paper; parent = parent.parentElement) depth++;
    results.push({
      id: block.id, depth, top: origin.y(rect.top), bottom: origin.y(rect.bottom),
      left: origin.x(rect.left), right: origin.x(rect.right),
    });
  }
  return results;
}
