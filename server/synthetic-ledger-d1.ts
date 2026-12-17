import type { D1Database } from '@cloudflare/workers-types';
import { testConfig } from '../src/auth/test-site';
import { canonical } from '../src/store/local-ledger';
import type { TestTrip } from '../src/sync/demo';
import { digest } from './auth/github';
import { AuthError } from './auth/policy';
import { commandSchema, initialBook, perform, summary, type Channel, type Command } from './synthetic-ledger';

// No channel, owner or data source is selected by an HTTP payload. The probe
// partition is only reachable through the private named Cloudflare binding.
type Caller = { channel: 'session'; token: string } | { channel: 'probe' };
type Row = {
  sequence: number; command: string; op_id: string; request_hash: string; revision: number; outcome: string;
};
const context = `SELECT 1 AS ok FROM auth_context WHERE singleton=1 AND environment='test'
  AND schema_version=1 AND owner_id=? AND client_id=?`;
const session = ` AND EXISTS (SELECT 1 FROM auth_access a JOIN auth_sessions s ON s.generation=a.generation
  WHERE a.hash=? AND a.expires>? AND s.expires>? AND s.revoked=0)`;
const select = `SELECT e.sequence,e.command,e.op_id,r.request_hash,r.revision,r.outcome
  FROM test_ledger_events e LEFT JOIN test_ledger_receipts r USING(channel,trip,op_id)
  WHERE e.channel=? AND e.trip=? ORDER BY e.sequence`;

function fingerprint(channel: Channel, trip: TestTrip, command: Command) {
  return digest(canonical([1, channel, trip, command]));
}

function reconstruct(channel: Channel, trip: TestTrip, rows: Row[]) {
  let book = initialBook(channel, trip);
  for (const [index, row] of rows.entries()) {
    const cmd = commandSchema.parse(JSON.parse(row.command));
    const next = perform(book, cmd);
    if (row.sequence !== index + 1 || row.op_id !== cmd.id || row.request_hash !== fingerprint(channel, trip, cmd) ||
        row.revision !== next.book.revision || row.outcome !== next.outcome) throw new Error('Invalid synthetic ledger');
    book = next.book;
  }
  return book;
}

export async function exchangeLedger(db: D1Database, caller: Caller, trip: TestTrip, command?: Command) {
  const channel = caller.channel;
  const guard = context + (channel === 'session' ? session : '');
  const args = () => {
    const now = Date.now();
    return [testConfig.owner, testConfig.clientId, ...(caller.channel === 'session' ? [digest(caller.token), now, now] : [])];
  };
  const scope = [channel, trip];
  for (let attempt = 0; attempt < 5; attempt++) {
    const [auth, log] = await db.batch<Row>([
      db.prepare(guard).bind(...args()), db.prepare(select).bind(...scope),
    ]);
    if (!auth.results.length) throw new AuthError('session_inactive', 401);
    const rows = log.results;
    const book = reconstruct(channel, trip, rows);
    if (!command) return { book: summary(book), receipt: null };
    const hash = fingerprint(channel, trip, command);
    const prior = rows.find(r => r.op_id === command.id);
    if (prior) {
      if (prior.request_hash !== hash) throw new AuthError('operation_mismatch', 409);
      return { book: summary(book), receipt: { id: command.id, revision: prior.revision, outcome: prior.outcome } };
    }
    if (rows.length >= 64) throw new AuthError('synthetic_limit', 409);
    const next = perform(book, command);
    const receipt = { id: command.id, revision: next.book.revision, outcome: next.outcome };
    // One transaction. Compare the physical sequence, not the business
    // revision: an equivalent submission has a receipt but no new revision.
    const writes = await db.batch([
      db.prepare(`INSERT INTO test_ledger_events(channel,trip,sequence,op_id,command)
        SELECT ?,?,?,?,? WHERE (SELECT COUNT(*) FROM test_ledger_events WHERE channel=? AND trip=?)=?
          AND EXISTS (${guard}) ON CONFLICT DO NOTHING`)
        .bind(...scope, rows.length + 1, command.id, canonical(command), ...scope, rows.length, ...args()),
      db.prepare(`INSERT INTO test_ledger_receipts(channel,trip,op_id,request_hash,revision,outcome)
        SELECT e.channel,e.trip,e.op_id,?,?,? FROM test_ledger_events e
        WHERE e.channel=? AND e.trip=? AND e.sequence=? AND e.op_id=?
          AND NOT EXISTS (SELECT 1 FROM test_ledger_receipts r
            WHERE r.channel=e.channel AND r.trip=e.trip AND r.op_id=e.op_id)`)
        .bind(hash, receipt.revision, receipt.outcome, ...scope, rows.length + 1, command.id),
    ]);
    if (!writes[0].meta.changes) continue;
    if (writes[1].meta.changes !== 1) throw new AuthError('ledger_unavailable', 503);
    return { book: summary(next.book), receipt };
  }
  throw new AuthError('busy', 503);
}
