import { z } from 'zod';
import aliases from '../../content/jeju/checklist-aliases.json';

export const itemIds = ['hat', 'bottle', 'coat', 'camera'] as const;
export const testTrips = ['jeju', 'japan'] as const;
export type TestTrip = typeof testTrips[number];
export type Scope = 'demo-island' | TestTrip;
export const lists: Record<Scope, readonly string[]> = {
  'demo-island': itemIds,
  jeju: [...new Set(Object.values(aliases))],
  japan: ['prep-check-adapter', 'prep-check-charger'],
};
export const operationsPath = (trip: Scope) => '/v1/trips/' + trip + '/operations';
export const notificationsPath = (trip: Scope) => '/v1/trips/' + trip + '/notifications';
export const demoPath = operationsPath('demo-island');
export const watchPath = notificationsPath('demo-island');
export const scopeFor = (path: string) => (['demo-island', ...testTrips] as const)
  .find(trip => path === operationsPath(trip) || path === notificationsPath(trip));

const version = z.int().nonnegative();
const item = z.strictObject({ version, checked: z.boolean().nullable(), conflict: z.boolean() });
export const receipt = z.strictObject({
  id: z.uuidv4(), outcome: z.enum(['applied', 'unchanged', 'conflict', 'stale']), version,
});

function protocol(trip: Scope) {
  const ids = lists[trip];
  const operation = z.strictObject({
    id: z.uuidv4(), item: z.string().refine(key => ids.includes(key)), base: version,
    action: z.enum(['edit', 'resolve']), checked: z.boolean(),
  });
  const board = z.strictObject({
    protocol: z.literal(1), environment: z.literal('test'), trip: z.literal(trip), version,
    items: z.record(z.string(), item),
  }).refine(b => Object.keys(b.items).length === ids.length && ids.every(key => {
    const row = b.items[key];
    return !!row && row.version <= b.version && (row.checked === null) === (row.version === 0) &&
      !(row.conflict && !row.version);
  }));
  // Keep the beta.6 wire format. New requests must also name the trip in the body.
  const watch = trip === 'demo-island' ? z.strictObject({ protocol: z.literal(1) }) :
    z.strictObject({ protocol: z.literal(1), trip: z.literal(trip) });
  const request = watch.extend({ operation: operation.optional() });
  const response = z.strictObject({ board, receipt: receipt.nullable() });
  return { board, operation, request, response, watch };
}

export const protocols = { 'demo-island': protocol('demo-island'), jeju: protocol('jeju'), japan: protocol('japan') };
export const { operation: op, request: demoRequest, board: demoBoard, response: demoResponse } = protocols['demo-island'];
export type ItemId = string;
export type DemoBoard = z.infer<typeof demoBoard>;
export type Operation = z.infer<typeof op>;
export type DemoResponse = z.infer<typeof demoResponse>;

export function emptyBoard(trip: Scope = 'demo-island'): DemoBoard {
  return { protocol: 1, environment: 'test', trip, version: 0,
    items: Object.fromEntries(lists[trip].map(key => [key, { checked: null, version: 0, conflict: false }])) };
}
