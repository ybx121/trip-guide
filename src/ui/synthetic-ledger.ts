import { listenForChanges } from '../sync/client';
import { testTrips, type TestTrip } from '../sync/demo';
import { ledgerState, ledgerSync } from '../sync/ledger/client';
import type { Command, Sample, Slot, Snapshot } from '../sync/ledger/protocol';
import { element } from './dom';
import { action, status } from './ledger-fields';

const destinations = { jeju: '济州岛', japan: '日本' };
const labels = { meal: '餐费', bus: '交通', hotel: '住宿' };
const members = { m_me: '甲', m_b: '乙', m_c: '丙' };
const money = (fen: number) => '¥' + (fen / 100).toFixed(2);
const text = (s: string) => element('p', '', s);
const transfer = (t: Snapshot['suggestions'][number] | Snapshot['settlements'][number]) =>
  members[t.from] + ' → ' + members[t.to] + ' ' + money('amount' in t ? t.amount : t.amountFen);

export function syntheticLedgerPanel(device: string, signal: AbortSignal) {
  const panel = element('section', 'synthetic-ledger');
  const tabs = element('div', 'ledger-row');
  const body = element('div');
  const toggle = action('打开合成账本', () => select(active ? undefined : 'jeju'));
  panel.append(toggle, element('p', 'ledger-muted', '仅同步预设样例。旅行页的真实账本仍留在本机。'), tabs, body);
  let active: AbortController | undefined;
  signal.addEventListener('abort', () => active?.abort(), { once: true });
  function select(trip?: TestTrip) {
    active?.abort();
    active = undefined;
    toggle.textContent = trip ? '收起合成账本' : '打开合成账本';
    tabs.replaceChildren();
    body.replaceChildren();
    if (!trip || signal.aborted) return;
    active = new AbortController();
    for (const key of testTrips) {
      const button = action(destinations[key], () => select(key));
      button.setAttribute('aria-pressed', String(key === trip));
      tabs.append(button);
    }
    body.append(renderTrip(device, trip, active.signal));
  }
  return panel;
}

function renderTrip(device: string, trip: TestTrip, signal: AbortSignal) {
  const { activity, events, sync, submit } = ledgerSync[trip];
  const samples = { shared: 101, corrected: 303, fractional: trip === 'jeju' ? 5778 : 55555 };
  const view = element('div');
  const feedback = status(), error = status();
  const detail = element('p', 'ledger-muted');
  const manual = action('同步账本', () => void sync());
  const content = element('div');
  view.append(feedback, detail, manual, error, content);
  let reading = 0, saving = false, live = false;
  let last = '';

  async function save(command: Command) {
    if (saving || signal.aborted) return;
    saving = true;
    error.textContent = '';
    content.inert = true;
    try { await submit(device, command); }
    catch { error.textContent = '操作未保存，请核对最新版本、网络与本机空间后重试。'; }
    finally { saving = false; content.inert = false; void draw(); }
  }

  function render(book: Snapshot, queue: Command[]) {
    const basis = book.revision;
    const total = book.entries.reduce((sum, e) => sum + e.amountFen, 0);
    content.replaceChildren(element('h4', '', destinations[trip] + ' · 已确认支出 ' + money(total)));
    const canConfirm = navigator.onLine && !queue.length;
    const inFlight = queue.some(c => !('slot' in c));
    for (const slot of Object.keys(labels) as Slot[]) {
      const name = labels[slot];
      const row = element('div', 'sample-entry');
      const entry = book.entries.find(e => e.slot === slot);
      const pending = queue.find(c => 'slot' in c && c.slot === slot);
      const deleted = book.deleted.includes(slot);
      const conflicts = book.conflicts.filter(c => c.slot === slot);
      const amount = entry ? money(entry.amountFen) : deleted ? '已删除' : '尚未添加';
      row.append(element('strong', '', name + ' · ' + amount));
      const controls = element('div', 'ledger-row');
      row.append(controls);
      if (pending) {
        row.append(text('待上传 · ' + ('sample' in pending ? money(samples[pending.sample]) : '删除' + name)));
      } else if (!deleted && !inFlight && !conflicts.length) {
        if (!entry) controls.append(action('新增' + name + ' ' + money(samples.shared), () =>
          void save({ id: crypto.randomUUID(), kind: 'create', slot, sample: 'shared', base: 0 })));
        else {
          const base = entry.version;
          for (const sample of Object.keys(samples) as Sample[]) {
            if (samples[sample] !== entry.amountFen) controls.append(action(name + '改为 ' + money(samples[sample]),
              () => void save({ id: crypto.randomUUID(), kind: 'edit', slot, sample, base })));
          }
          controls.append(action('删除' + name, () => {
            controls.replaceChildren(text('删除后此样例不能重新添加。'),
              action('确认删除' + name, () => void save({ id: crypto.randomUUID(), kind: 'delete', slot, base })),
              action('取消删除', () => { last = ''; void draw(); }));
          }));
        }
      }
      for (const conflict of conflicts) {
        const review = element('div', 'demo-review');
        const candidate = conflict.candidateFen === null ? '删除' + name : money(conflict.candidateFen);
        const original = conflict.baseFen === null ? '未添加' : money(conflict.baseFen);
        review.append(text('原值 ' + original + ' · 当前 ' + amount + ' · 传入 ' + candidate));
        const choose = (pick: 'candidate' | 'current') => void save({
          id: crypto.randomUUID(), kind: 'resolve', conflictId: conflict.id, pick, basis,
        });
        if (canConfirm) {
          review.append(action('保留' + name + '当前状态', () => choose('current')));
          if (!deleted) review.append(action('采用' + (conflict.candidateFen === null ? '' : name + ' ') + candidate,
            () => choose('candidate')));
        } else review.append(text('请联网同步后处理。'));
        row.append(review);
      }
      content.append(row);
    }
    const aa = element('div', 'sample-entry');
    aa.append(element('h4', '', 'AA 分账 · 仅模拟'),
      element('p', 'ledger-muted', '甲垫付，乙、丙平分，余分由甲承担。结清不会转账。'),
      text(book.balances.map((n, i) => '甲乙丙'[i] + (n === 0 ? '已平' : (n > 0 ? '应收 ' : '应付 ') + money(Math.abs(n)))).join(' · ')));
    const ready = canConfirm && !book.conflicts.length;
    if (!ready) aa.append(text(book.conflicts.length ? '先处理冲突，再结清或撤销。' : '请联网同步后再结清或撤销。'));
    if (ready) for (const suggestion of book.suggestions) {
      aa.append(action('模拟结清 ' + transfer(suggestion), () => void save({
        id: crypto.randomUUID(), kind: 'settle', suggestionId: suggestion.suggestionId, basis,
      })));
    }
    for (const item of book.settlements) {
      aa.append(text((item.revoked ? '已撤销 ' : '已结清 ') + transfer(item)));
      if (ready && !item.revoked) aa.append(action('撤销结清 ' + transfer(item), () => void save({
        id: crypto.randomUUID(), kind: 'undo', suggestionId: item.suggestionId, basis,
      })));
    }
    content.append(aa);
  }

  async function draw() {
    const seq = ++reading;
    try {
      const { book, queue } = await ledgerState(trip, device);
      if (signal.aborted || seq !== reading) return;
      const notes = [];
      if (!navigator.onLine) notes.push('离线');
      if (queue.length) notes.push('账本待上传 ' + queue.length + ' 条');
      if (book?.conflicts.length) notes.push('账本冲突待确认 ' + book.conflicts.length + ' 项');
      if (activity.issue) notes.push(activity.issue);
      if (activity.busy) notes.push('正在同步账本…');
      else if (!book) notes.push('请联网获取首份合成账本');
      feedback.textContent = notes.join(' · ') || '账本已同步';
      manual.disabled = activity.busy || !navigator.onLine;
      detail.textContent = [book && '账本版本 ' + book.revision, navigator.onLine &&
        (live ? '实时通知已连接' : '可手动同步账本')].filter(Boolean).join(' · ');
      const key = JSON.stringify([book, queue, navigator.onLine]);
      if (book && last !== key) { render(book, queue); last = key; }
    } catch {
      if (seq !== reading) return;
      content.replaceChildren();
      last = '';
      feedback.textContent = '无法读取本机合成账本，已暂停编辑。';
    }
  }
  const refresh = () => { if (!document.hidden) void sync(); };
  events.addEventListener('change', draw, { signal });
  window.addEventListener('offline', draw, { signal });
  window.addEventListener('online', refresh, { signal });
  document.addEventListener('visibilitychange', refresh, { signal });
  listenForChanges(trip, device, signal, connected => { live = connected; if (!signal.aborted) void draw(); }, refresh, true);
  void draw();
  refresh();
  return view;
}
