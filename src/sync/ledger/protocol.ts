import { z } from 'zod';
import { testTrips, type TestTrip } from '../demo';

export const ledgerPath = (trip: TestTrip) => '/v1/test-ledgers/' + trip + '/exchange';
export const ledgerTrip = (path: string) => testTrips.find(trip => ledgerPath(trip) === path);
export const ledgerWatchPath = (trip: TestTrip) => '/v1/test-ledgers/' + trip + '/notifications';
export const ledgerScope = (path: string) => ledgerTrip(path) ?? testTrips.find(trip => ledgerWatchPath(trip) === path);
const id = z.uuidv4();
const version = z.int().min(0).max(64);
const slot = z.enum(['meal', 'bus', 'hotel']);
export const sample = z.enum(['shared', 'corrected', 'fractional']);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const commandSchema = z.discriminatedUnion('kind', [
  z.strictObject({ id, kind: z.literal('create'), slot, sample, base: z.literal(0) }),
  z.strictObject({ id, kind: z.literal('edit'), slot, sample, base: version.positive() }),
  z.strictObject({ id, kind: z.literal('delete'), slot, base: version.positive() }),
  z.strictObject({ id, kind: z.literal('resolve'), conflictId: id, pick: z.enum(['candidate', 'current']), basis: version }),
  z.strictObject({ id, kind: z.literal('settle'), suggestionId: hash, basis: version }),
  z.strictObject({ id, kind: z.literal('undo'), suggestionId: hash, basis: version }),
]);
export type Command = z.infer<typeof commandSchema>;
export const ledgerRequest = (trip: TestTrip) => z.strictObject({
  protocol: z.literal(1), trip: z.literal(trip), command: commandSchema.optional(),
});

export type Slot = z.infer<typeof slot>;
export type Sample = z.infer<typeof sample>;
export const ledgerWatch = (trip: TestTrip) => ledgerRequest(trip).omit({ command: true });
const member = z.enum(['m_me', 'm_b', 'm_c']);
const fen = z.int().positive().max(55555);
const receipt = z.strictObject({ id, revision: version, outcome: z.enum(['applied', 'unchanged', 'review']) });
const transfer = { from: member, to: member, suggestionId: hash };
const book = z.strictObject({
  protocol: z.literal(1), environment: z.literal('test'), synthetic: z.literal(true), trip: z.enum(testTrips),
  revision: version, entries: z.array(z.strictObject({ slot, version: version.positive(), amountFen: fen })).max(3),
  deleted: z.array(z.union([slot, z.string().regex(/^s_[a-f0-9]{64}$/)])).max(64),
  balances: z.tuple([z.int(), z.int(), z.int()]),
  suggestions: z.array(z.strictObject({ ...transfer, amount: z.int().positive(), basisRevision: version })).max(2),
  settlements: z.array(z.strictObject({ ...transfer, amountFen: z.int().positive(), revoked: z.boolean() })).max(64),
  conflicts: z.array(z.strictObject({
    id, slot, baseFen: fen.nullable(), confirmedFen: fen.nullable(), candidateFen: fen.nullable(),
  })).max(64),
}).refine(b => b.balances.reduce((a, n) => a + n, 0) === 0 &&
  new Set(b.entries.map(e => e.slot)).size === b.entries.length &&
  b.entries.every(e => e.version <= b.revision && !b.deleted.includes(e.slot) &&
    [101, 303, b.trip === 'jeju' ? 5778 : 55555].includes(e.amountFen)) &&
  b.suggestions.every(s => s.basisRevision === b.revision && s.from !== s.to && !b.conflicts.length));
export const ledgerBook = (trip: TestTrip) => book.refine(b => b.trip === trip);
export const ledgerResponse = (trip: TestTrip) => z.strictObject({
  book: ledgerBook(trip), receipt: receipt.nullable(),
}).refine(data => !data.receipt || data.receipt.revision <= data.book.revision);
export type Snapshot = z.infer<typeof book>;
