import { describe, expect, it } from 'vitest';
import { demoBoard, demoRequest, demoPath, emptyBoard, type Operation } from '../src/sync/demo';
import { acknowledge, edit, pendingCount, type Replica } from '../src/sync/store';
import { reduceBoard } from '../server/demo-checklist';
import { onRequest } from '../server/pages-test';
import { testOrigin } from '../src/auth/test-site';

const change = (checked: boolean, base = 0): Operation =>
  ({ action: 'edit', item: 'hat', id: crypto.randomUUID(), checked, base });

describe('海岛合成清单', () => {
  it('初始未操作与离线明确取消有区别，未发送的反复编辑只保留最后意图', () => {
    const state: Replica = { board: emptyBoard(), queue: [] };
    edit(state, 'hat', true, false, 0);
    edit(state, 'hat', false, false, 0);
    expect(pendingCount(state)).toBe(1);
    const remote = reduceBoard(state.board!, change(true));
    const result = reduceBoard(remote.board, state.queue[0]);
    expect(result.board.items.hat).toEqual({ checked: true, version: 2, conflict: true });
    expect(reduceBoard(result.board, change(false, 2)).board).toEqual(result.board);
    expect(reduceBoard(result.board, { ...change(false, 2), action: 'resolve' }).board.items.hat.checked).toBe(false);
  });

  it('操作发送后不可篡改，后续编辑以原回执版本为基准', () => {
    const old = emptyBoard();
    const state: Replica = { board: old, sending: change(true), queue: [] };
    const sent = structuredClone(state.sending!);
    edit(state, 'hat', false, false, 0);
    expect(state.sending).toEqual(sent);
    const accepted = reduceBoard(old, sent);
    const intermediate = reduceBoard(accepted.board, change(false, 1));
    const later = reduceBoard(intermediate.board, change(true, 2));
    acknowledge(state, { board: later.board, receipt: accepted.receipt });
    expect(state.queue[0].base).toBe(1);
    expect(reduceBoard(state.board!, state.queue[0]).receipt?.outcome).toBe('conflict');
  });

  it('损坏或错配的回执不能清除待上传记录', () => {
    const state: Replica = { board: emptyBoard(), queue: [], sending: change(true) };
    expect(() => acknowledge(state, reduceBoard(emptyBoard(), change(true)))).toThrow();
    expect(() => acknowledge(state, { board: emptyBoard(), receipt: null })).toThrow();
    expect(pendingCount(state)).toBe(1);
    const invalid = { ...emptyBoard(), items: {} };
    expect(demoBoard.safeParse(invalid).success).toBe(false);
    expect(demoRequest.safeParse({ protocol: 1, operation: { ...change(true), ledger: {} } }).success).toBe(false);
    expect(demoRequest.safeParse({ protocol: 2 }).success).toBe(false);
  });

  it('代理只允许测试来源、正确开关与有效凭据的组合', async () => {
    const headers = { 'Content-Type': 'application/json', Origin: testOrigin, 'X-Trip-Environment': 'test' };
    let calls = 0;
    const send = (extra: Record<string,string>, enabled?: string) => onRequest({
      request: new Request(testOrigin + demoPath, { method: 'POST', headers: { ...headers, ...extra }, body: '{"protocol":1}' }),
      env: { AUTH_PROXY_ENABLED: 'true', DEMO_CHECKLIST_ENABLED: enabled, AUTH_TEST: { async fetch() {
        calls++;
        return Response.json({ board: emptyBoard(), receipt: null, ledger: {} }, { headers: { 'Cache-Control': 'no-store' } });
      } } },
    });
    const auth = { Authorization: 'Bearer ' + 'A'.repeat(43) };
    expect((await send(auth)).status).toBe(404);
    expect((await send({}, 'true')).status).toBe(401);
    expect((await send({ ...auth, Origin: 'https://ybx121.github.io' }, 'true')).status).toBe(403);
    expect((await send({ ...auth, 'X-Trip-Environment': 'production' }, 'true')).status).toBe(403);
    expect(calls).toBe(0);
    expect((await send(auth, 'true')).status).toBe(502);
  });
});
