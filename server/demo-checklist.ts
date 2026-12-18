import type { D1Database, DurableObjectNamespace } from '@cloudflare/workers-types';
import { protocols, emptyBoard, receipt, type Scope, type DemoBoard, type DemoResponse, type Operation } from '../src/sync/demo';
import { digest } from './auth/github';
import { AuthError } from './auth/policy';
import { privateHeaders } from './auth/routes';

// A boolean conflict has exactly two candidates. Preserve the committed value
// and its opposite until someone resolves the exact version they reviewed.
export function reduceBoard(board: DemoBoard, op: Operation): DemoResponse {
  const row = board.items[op.item];
  if (op.base > row.version) throw new AuthError('invalid_version', 409);
  const ack = (outcome: 'conflict' | 'unchanged' | 'stale') =>
    ({ board, receipt: { id: op.id, version: row.version, outcome } });
  if (op.action === 'resolve') {
    if (!row.conflict || op.base !== row.version) return ack('stale');
  } else {
    if (row.conflict) return ack('conflict');
    if (row.checked === op.checked) return ack('unchanged');
  }
  const conflict = row.version !== op.base;
  const version = board.version + 1;
  const next = { version, checked: conflict ? row.checked : op.checked, conflict };
  return {
    board: { ...board, version, items: { ...board.items, [op.item]: next } },
    receipt: { id: op.id, version, outcome: conflict ? 'conflict' : 'applied' },
  };
}

const caller = `SELECT s.id, min(s.expires,a.expires) AS expires FROM auth_access a
  JOIN auth_sessions s ON a.generation=s.generation JOIN auth_context c ON c.singleton=1
  WHERE a.hash=? AND s.revoked=0 AND a.expires>? AND s.expires>?
    AND c.environment='test' AND c.schema_version=1`;
const inactive = () => new AuthError('session_inactive', 401);
type Identity = { id: string; expires: number };

const auth = (token: string) => {
  const now = Date.now();
  return [digest(token), now, now] as const;
};

export function testSignals(db: D1Database, hub: DurableObjectNamespace, scopeName: string) {
  const channel = () => hub.get(hub.idFromName('test/' + scopeName + '/v1'));
  const signal = async (reset = false) => {
    const res = await channel().fetch('https://internal/' + (reset ? 'reset' : 'changed'));
    if (!res.ok) throw new AuthError('notify_failed', 503);
  };

  async function listen(token: string) {
    const user = await db.prepare(caller).bind(...auth(token)).first<Identity>();
    if (!user) throw inactive();
    const stream = await channel().fetch('https://internal/listen', { headers: { Expires: String(user.expires) } });
    if (!stream.ok) throw new AuthError('notify_failed', 503);
    return new Response(stream.body as unknown as ReadableStream, {
      headers: { ...privateHeaders, 'Content-Type': 'text/event-stream' },
    });
  }

  return { signal, listen };
}

export function checklistService(db: D1Database, hub: DurableObjectNamespace, trip: Scope = 'demo-island') {
  const original = trip === 'demo-island';
  const table = original ? 'demo_checklist_commits' : 'test_checklist_commits';
  const where = original ? '' : ' WHERE trip=?';
  const scope = original ? [] : [trip];
  const { signal, listen } = testSignals(db, hub, trip);
  async function exchange(token: string, operation?: Operation): Promise<DemoResponse> {
    // Every successful insert commits a complete fixed-size snapshot and the
    // original acknowledgement together. A concurrent winner forces a re-read.
    for (let retry = 0; retry < 5; retry++) {
      const [identity, latest, prior] = await db.batch<Record<string, unknown>>([
        db.prepare(caller).bind(...auth(token)),
        db.prepare('SELECT sequence, board FROM ' + table + where + ' ORDER BY sequence DESC LIMIT 1').bind(...scope),
        db.prepare('SELECT request_hash, receipt FROM ' + table + ' WHERE op_id=?').bind(operation?.id ?? ''),
      ]);
      const user = identity.results[0];
      if (!user) throw inactive();
      const head = latest.results[0];
      const board = head ? protocols[trip].board.parse(JSON.parse(String(head.board))) : emptyBoard(trip);
      if (!operation) return { board, receipt: null };
      const fingerprint = digest(JSON.stringify([...scope, user.id, operation]));
      const saved = prior.results[0];
      if (saved) {
        if (saved.request_hash !== fingerprint) throw new AuthError('operation_mismatch', 409);
        await signal();
        return { board, receipt: receipt.parse(JSON.parse(String(saved.receipt))) };
      }
      const next = reduceBoard(board, operation);
      const seq = Number(head?.sequence ?? 0);
      const result = await db.prepare(`INSERT INTO ${table}
        SELECT ${original ? '' : '?,'}?,?,?,?,? WHERE COALESCE((SELECT MAX(sequence) FROM ${table}${where}),0)=?
        AND EXISTS (${caller}) ON CONFLICT(op_id) DO NOTHING`).bind(...scope, seq + 1, operation.id, fingerprint,
          JSON.stringify(next.board), JSON.stringify(next.receipt), ...scope, seq, ...auth(token)).run();
      if (!result.meta.changes) continue;
      // On delivery failure the client keeps the same op and retries the hint.
      if (next.board.version !== board.version) await signal();
      return next;
    }
    throw new AuthError('busy', 503);
  }
  return { exchange, listen, reset: () => signal(true) };
}

// Private Durable Object. Events are only wakeups, never checklist data,
// bearer tokens or device identifiers. D1 remains the sole source of truth.
export class ChecklistSignals {
  private readonly subscribers = new Set<(close: boolean) => void>();
  fetch(request: Request) {
    const path = new URL(request.url).pathname;
    if (path !== '/listen') {
      for (const send of this.subscribers) send(path === '/reset');
      return new Response(null, { status: 204 });
    }
    const ttl = Number(request.headers.get('Expires')) - Date.now();
    if (!(ttl > 0) || this.subscribers.size >= 32) return new Response(null, { status: 503 });
    let dispose: () => void;
    const body = new ReadableStream<Uint8Array>({
      start: controller => {
        const send = (close: boolean) => {
          if (close || (controller.desiredSize ?? 0) < -4) {
            dispose();
            controller.close();
          } else controller.enqueue(new TextEncoder().encode('data: check\n\n'));
        };
        const timer = setTimeout(() => send(true), Math.min(ttl, 300_000));
        dispose = () => { clearTimeout(timer); this.subscribers.delete(send); };
        this.subscribers.add(send);
        send(false); // Always reconcile after subscribing, including reconnects.
      },
      cancel() { dispose(); },
    });
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  }
}
