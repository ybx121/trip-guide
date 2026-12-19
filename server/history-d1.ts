import type { D1Database } from '@cloudflare/workers-types';
import { testConfig } from '../src/auth/test-site';
import { canonical } from '../src/store/local-ledger';
import { approved, snapshot } from '../src/sync/ledger/history-plan';
import { historyCommand, type HistoryCommand, type HistoryReceipt } from '../src/sync/ledger/history-protocol';
import { digest } from './auth/github';
import { AuthError } from './auth/policy';

type Row = Omit<HistoryReceipt, 'id'> & {
  sequence: number; op_id: string; actor: string; basis: number; result: string; request_hash: string;
};
const guard = `SELECT s.installation FROM auth_access a JOIN auth_sessions s ON s.generation=a.generation
  JOIN auth_context c ON c.singleton=1 AND c.environment='test' AND c.schema_version=1 AND c.owner_id=? AND c.client_id=?
  WHERE a.hash=? AND a.expires>? AND s.expires>? AND s.revoked=0`;
const fingerprint = (actor: string, command: HistoryCommand) => digest(canonical(['test-history/v1', actor, command]));
const receipt = (row: Row): HistoryReceipt => ({
  id: row.op_id, source: row.source, revision: row.revision, outcome: row.outcome,
});

export async function exchangeHistory(db: D1Database, token: string, command?: HistoryCommand) {
  const args = () => [testConfig.owner, testConfig.clientId, digest(token), Date.now(), Date.now()];
  for (let attempt = 0; attempt < 5; attempt++) {
    const [auth, log] = await db.batch<Row & { installation: string }>([
      db.prepare(guard).bind(...args()), db.prepare('SELECT * FROM test_history_imports ORDER BY sequence'),
    ]);
    const installation = auth.results[0]?.installation;
    if (!installation) throw new AuthError('session_inactive', 401);
    const actor = digest('test-history/v1/' + installation);
    const rows = log.results;
    const role = (key: string) => rows[0]?.actor === key ? 'pc' : rows[1]?.actor === key ? 'pad' : null;
    const view = snapshot(rows.length === 0 ? 0 : rows.length === 1 ? 1 : 2, role(actor));
    for (const [index, row] of rows.entries()) {
      const saved = historyCommand.parse({ id: row.op_id, source: row.source, basis: row.basis, result: row.result,
        member: row.source === 'pc' ? 'original' : 'same-b' });
      if (row.sequence !== index + 1 || row.source !== role(row.actor) ||
          row.request_hash !== fingerprint(row.actor, saved) || row.result !== snapshot(row.revision, row.source).result) {
        throw new AuthError('ledger_unavailable', 503);
      }
    }
    if (!command) return { view, receipt: null };
    const hash = fingerprint(actor, command);
    const prior = rows.find(row => row.op_id === command.id);
    if (prior) {
      if (prior.request_hash !== hash) throw new AuthError('operation_mismatch', 409);
      return { view, receipt: receipt(prior) };
    }
    if (rows.length >= 32) throw new AuthError('synthetic_limit', 409);
    if (!approved(view, command)) throw new AuthError('stale_history', 409);
    const revision = view.revision === 0 ? 1 : 2;
    const outcome = view.revision === 2 ? 'unchanged' : 'applied';
    const next = snapshot(revision, command.source);
    if (command.result !== next.result) throw new AuthError('ledger_unavailable', 503);
    // Check the physical sequence (including no-op receipts) and the session again at the write.
    const write = await db.prepare(`INSERT INTO test_history_imports
      (sequence,op_id,actor,source,basis,result,request_hash,revision,outcome)
      SELECT ?,?,?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM test_history_imports)=?
        AND EXISTS (SELECT 1 FROM (${guard}) WHERE installation=?) ON CONFLICT DO NOTHING`)
      .bind(rows.length + 1, command.id, actor, command.source, command.basis, command.result, hash,
        revision, outcome, rows.length, ...args(), installation).run();
    if (write.meta.changes === 1) return { view: next, receipt: { id: command.id, source: command.source, revision, outcome } };
  }
  throw new AuthError('busy', 503);
}
