import assert from 'node:assert/strict';
import type { Command, summary } from '../../server/synthetic-ledger';
import type { TestTrip } from '../../src/sync/demo';

export type Reply = {
  book: ReturnType<typeof summary>;
  receipt: { id: string; outcome: string; revision: number } | null;
};
export type Exchange = (trip: TestTrip, command?: Command, status?: number) => Promise<Reply>;

// Deterministic, idempotent sequence. Both trips deliberately reuse the
// operation ID and expense slot. Never reset a pre-existing ledger.
export async function exercise(exchange: Exchange) {
  const first = { id: 'da09a940-2445-4bb3-a745-8e090c998201', kind: 'create',
    slot: 'meal', base: 0, sample: 'shared' } as const;
  const second = { ...first, id: 'da09a940-2445-4bb3-a745-8e090c998202', slot: 'bus', sample: 'fractional' } as const;
  const foreign = { ...first, sample: 'fractional' } as const;
  const previous = (await exchange('japan')).book;
  const [one, retry] = await Promise.all([exchange('jeju', first), exchange('jeju', first)]);
  assert.deepEqual(retry, one);
  assert.deepEqual(one.receipt, { id: first.id, outcome: 'applied', revision: 1 });
  assert.equal(one.book.entries.find(e => e.slot === 'meal')?.amountFen, 101);
  assert.deepEqual((await exchange('japan')).book, previous);
  await exchange('jeju', foreign, 409);
  const japan = (await exchange('japan', foreign)).book;
  assert.deepEqual(japan.entries, [{ slot: 'meal', version: 1, amountFen: 55555 }]);
  assert.equal(japan.revision, 1);
  const jeju = (await exchange('jeju', second)).book;
  assert.deepEqual(jeju.entries, [{ slot: 'meal', version: 1, amountFen: 101 }, { slot: 'bus', version: 1, amountFen: 5778 }]);
  assert.equal(jeju.revision, 2);
  assert.deepEqual(jeju.balances, [5878, -2939, -2939]);
  const replay = await exchange('jeju', first);
  assert.deepEqual(replay.receipt, one.receipt);
  assert.deepEqual(replay.book, jeju);
  assert.deepEqual((await exchange('japan')).book, japan);
  return { jeju, japan };
}
