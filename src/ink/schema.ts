import * as z from 'zod/mini';
import { monotonicFactory } from 'ulid';

export const paperWidth = 800;
export const topAnchor = '__top';
export const maxStrokePoints = 20_000;
export const penColors = ['black', 'red', 'blue', 'green', 'purple'] as const;
export const highlighterColors = ['yellow', 'pink', 'green'] as const;
export const penWidths = [2, 4, 7] as const;
export const highlighterWidths = [10, 16, 24] as const;

const strokeId = z.string().check(z.regex(/^s_[0-7][0-9A-HJKMNP-TV-Z]{25}$/));
const blockId = z.string().check(z.regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/), z.maxLength(160));
const shortInteger = z.int().check(z.gte(-10_000_000), z.lte(10_000_000));
const font = z.enum(['sans', 'song', 'kai']);
export const strokeSchema = z.object({
  id: strokeId,
  anchor: z.union([blockId, z.literal(topAnchor)]),
  tool: z.enum(['pen', 'highlighter']),
  color: z.enum(['black', 'red', 'blue', 'green', 'purple', 'yellow', 'pink']),
  size: z.number().check(z.gt(0), z.lte(64)),
  font,
  pts: z.array(shortInteger).check(z.minLength(3), z.maxLength(maxStrokePoints * 3), z.refine(points =>
    points.length % 3 === 0 && points.every((value, index) => index % 3 !== 2 || (value >= 0 && value <= 100)))),
  t: z.int().check(z.gte(0)),
  updatedAt: z.optional(z.int().check(z.gte(0))),
});
const sectionSchema = z.object({
  strokes: z.array(strokeSchema),
  deleted: z.array(strokeId),
});
const backupSchema = z.object({
  schema: z.literal(1),
  trip: blockId,
  exportedAt: z.iso.datetime({ offset: true }),
  paperWidth: z.literal(paperWidth),
  sections: z.record(blockId, sectionSchema),
});

export type Stroke = z.infer<typeof strokeSchema>;
export type InkSection = z.infer<typeof sectionSchema>;
export type InkBackup = z.infer<typeof backupSchema>;
export type Tool = Stroke['tool'] | 'eraser';
export type StrokePoint = [x: number, y: number, pressure: number];

const ulid = monotonicFactory();
export const newStrokeId = () => 's_' + ulid();

export function makeBackup(trip: string, sections: InkBackup['sections'], now = new Date()): InkBackup {
  return { schema: 1, trip, exportedAt: now.toISOString(), paperWidth, sections };
}

export function parseBackup(text: string, trip: string): InkBackup {
  let data: unknown;
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch { throw new Error('无法读取手写备份 JSON'); }
  const result = backupSchema.safeParse(data);
  if (!result.success) throw new Error('备份格式或笔迹数据无效');
  if (result.data.trip !== trip) throw new Error('这个手写备份属于另一趟旅行');
  return result.data;
}

export function encodePoints(points: StrokePoint[]) {
  return points.flatMap(([x, y, pressure]) => [
    Math.round(x * 10), Math.round(y * 10), Math.round(Math.min(1, Math.max(0, pressure)) * 100),
  ]);
}

export function decodePoints(points: number[], yOffset = 0): StrokePoint[] {
  const result: StrokePoint[] = [];
  for (let index = 0; index < points.length; index += 3) {
    result.push([points[index] / 10, points[index + 1] / 10 + yOffset, points[index + 2] / 100]);
  }
  return result;
}
