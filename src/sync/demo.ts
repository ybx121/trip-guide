import { z } from 'zod';

export const demoPath = '/v1/trips/demo-island/operations';
export const watchPath = '/v1/trips/demo-island/notifications';
export const itemIds = ['hat', 'bottle', 'coat', 'camera'] as const;
export type ItemId = typeof itemIds[number];
const version = z.int().nonnegative();
const item = z.strictObject({ version, checked: z.boolean().nullable(), conflict: z.boolean() });
export const op = z.strictObject({
  id: z.uuidv4(), item: z.enum(itemIds), base: version,
  action: z.enum(['edit', 'resolve']), checked: z.boolean(),
});
export const demoRequest = z.strictObject({ protocol: z.literal(1), operation: op.optional() });
export const demoBoard = z.strictObject({
  protocol: z.literal(1), environment: z.literal('test'), trip: z.literal('demo-island'), version,
  items: z.record(z.enum(itemIds), item),
}).refine(b => itemIds.every(key => {
  const row = b.items[key];
  return row.version <= b.version && (row.checked === null) === (row.version === 0) && !(row.conflict && !row.version);
}));
export const receipt = z.strictObject({
  id: z.uuidv4(), outcome: z.enum(['applied', 'unchanged', 'conflict', 'stale']), version,
});
export const demoResponse = z.strictObject({ board: demoBoard, receipt: receipt.nullable() });
export type DemoBoard = z.infer<typeof demoBoard>;
export type Operation = z.infer<typeof op>;
export type DemoResponse = z.infer<typeof demoResponse>;

export function emptyBoard(): DemoBoard {
  const blank = () => ({ version: 0, checked: null, conflict: false });
  return { protocol: 1, environment: 'test', trip: 'demo-island', version: 0,
    items: { hat: blank(), bottle: blank(), coat: blank(), camera: blank() } };
}
