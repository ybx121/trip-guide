import { z } from 'zod';

export const historyPath = '/v1/test-history/exchange';
const revision = z.union([z.literal(0), z.literal(1), z.literal(2)]);
const source = z.enum(['pc', 'pad']);
const checksum = z.string().regex(/^[a-f0-9]{64}$/);
export const historyCommand = z.strictObject({
  id: z.uuidv4(), basis: revision, source, member: z.enum(['original', 'same-b']), result: checksum,
}).refine(c => c.source === 'pc' ? c.member === 'original' && c.basis !== 1 : c.member === 'same-b' && c.basis !== 0);
export const historyRequest = z.strictObject({ protocol: z.literal(1), command: historyCommand.optional() });
export const historyView = z.strictObject({
  protocol: z.literal(1), environment: z.literal('test'), synthetic: z.literal(true),
  revision, role: source.nullable(), result: checksum,
  expenses: z.int().min(0).max(27), settlements: z.union([z.literal(0), z.literal(1)]),
  fen: z.int().min(0).max(89864), balances: z.tuple([z.int(), z.int(), z.int()]),
}).refine(v => v.balances.reduce((a, b) => a + b, 0) === 0 && (v.role !== 'pad' || v.revision === 2) &&
  (v.revision !== 0 || v.role === null) && v.expenses === [0, 10, 27][v.revision] && v.settlements === Math.min(v.revision, 1));
export const historyReceipt = z.strictObject({
  id: z.uuidv4(), source, revision: z.union([z.literal(1), z.literal(2)]), outcome: z.enum(['applied', 'unchanged']),
});
export const historyResponse = z.strictObject({ view: historyView, receipt: historyReceipt.nullable() })
  .refine(r => !r.receipt || (r.receipt.revision <= r.view.revision && r.receipt.source === r.view.role));
export type HistoryCommand = z.infer<typeof historyCommand>;
export type HistoryView = z.infer<typeof historyView>;
export type HistoryReceipt = z.infer<typeof historyReceipt>;
