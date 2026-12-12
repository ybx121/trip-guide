import { decodePoints, type Stroke, type StrokePoint } from './schema';
import { strokeCenter } from './anchor';

type XY = [number, number];
const eraserRadius = 10;
const cross = (a: XY, b: XY, c: XY) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const xy = ([x, y]: StrokePoint): XY => [x, y];

function nearPoint(point: XY, a: XY, b: XY, radius: number) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const projection = ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / (dx * dx + dy * dy || 1);
  const t = Math.max(0, Math.min(1, projection));
  return (point[0] - a[0] - t * dx) ** 2 + (point[1] - a[1] - t * dy) ** 2 <= radius ** 2;
}

function segmentsNear(a: XY, b: XY, c: XY, d: XY, radius: number) {
  const crosses = cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0;
  return crosses || nearPoint(a, c, d, radius) || nearPoint(b, c, d, radius) ||
    nearPoint(c, a, b, radius) || nearPoint(d, a, b, radius);
}

export function eraserTarget(stroke: Stroke, top: number) {
  const points = decodePoints(stroke.pts, top);
  const center = strokeCenter(points);
  const radius = eraserRadius + stroke.size / 2;
  let dx = 0;
  let dy = 0;
  for (const [x, y] of points) {
    dx = Math.max(dx, Math.abs(x - center.x));
    dy = Math.max(dy, Math.abs(y - center.y));
  }
  const path = points.map(xy);
  return (a: XY, b: XY) => {
    if (Math.max(a[0], b[0]) + radius < center.x - dx || Math.min(a[0], b[0]) - radius > center.x + dx ||
        Math.max(a[1], b[1]) + radius < center.y - dy || Math.min(a[1], b[1]) - radius > center.y + dy) return false;
    return path.some((p, index) => segmentsNear(a, b, p, path[index + 1] ?? p, radius));
  };
}
