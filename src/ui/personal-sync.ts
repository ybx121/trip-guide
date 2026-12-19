import { checklistPanel } from './demo-checklist';
import { historyPanel } from './history-panel';
import { historyState } from '../sync/ledger/history-client';
import { syntheticLedgerPanel } from './synthetic-ledger';
import { ledgerState } from '../sync/ledger/client';
import { testTrips } from '../sync/demo';
import { tripReplica } from '../sync/trip-store';
import { pendingCount, replica } from '../sync/store';
import { localIdentity, takeAuthNotice } from '../auth/client';
import { environmentLabel, mockPreview, testLogin } from '../auth/runtime';
import type { Device } from '../auth/protocol';
import { localTransaction, requestValue } from '../store/local-db';
import { action, field, status } from './ledger-fields';
import { anchor, element } from './dom';

const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
const labels = { active: '已授权', expired: '已过期', revoked: '已撤销' };

export function personalSyncSettings() {
  const panel = element('section', 'personal-sync');
  panel.append(element('h3', '', '个人同步'));
  const client = localIdentity();
  if (!client) {
    panel.append(element('p', 'ledger-muted', mockPreview ? '请在规定的本机地址打开模拟授权预览。' : '个人同步尚未开放。'));
    return panel;
  }

  const controls = element('div', 'personal-sync-controls');
  const feedback = status();
  feedback.textContent = takeAuthNotice();
  const label = element('input');
  label.value = '本机浏览器';
  label.maxLength = 60;
  let working = false;
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  panel.append(element('p', 'ledger-muted', environmentLabel));
  if (testLogin) panel.append(element('p', 'ledger-muted', '使用真实 GitHub 身份。济州岛和日本的测试清单需在各旅行页面分别开启。真实账本留在本机。'));
  panel.append(controls, feedback);
  const demo = element('div');
  panel.append(demo);
  let connected: string | undefined;
  let panelLife: AbortController | undefined;
  function attach(device?: string) {
    if (!testLogin || connected === device || signal.aborted) return;
    panelLife?.abort();
    connected = device;
    demo.replaceChildren();
    if (device) {
      panelLife = new AbortController();
      demo.append(historyPanel(device, panelLife.signal), syntheticLedgerPanel(device, panelLife.signal), checklistPanel(device, panelLife.signal));
    }
  }
  signal.addEventListener('abort', () => panelLife?.abort(), { once: true });
  // Closing the home settings also releases its focus and connectivity listeners.
  queueMicrotask(() => panel.closest('dialog')?.addEventListener('close', () => lifecycle.abort(), { once: true }));

  const errorText = (error: unknown) => error instanceof Error ? error.message : '暂时无法核验会话，请重试。';
  async function perform(task: () => Promise<void>) {
    if (working || signal.aborted) return;
    working = true;
    controls.inert = true;
    try { await task(); } catch (error) { feedback.textContent = errorText(error); }
    finally { controls.inert = false; working = false; }
  }
  const run = (task: () => Promise<void>) => () => void perform(task);

  function showLogin() {
    attach();
    controls.replaceChildren(element('p', '', '尚未授权'));
    const pairUrl = client!.pendingPair();
    if (pairUrl) {
      const link = anchor(pairUrl, testLogin ? '打开 GitHub 授权页' : '打开模拟授权页', 'action');
      link.rel = 'noopener noreferrer';
      link.target = '_blank';
      const code = element('input');
      code.inputMode = 'numeric';
      code.maxLength = 8;
      code.autocomplete = 'one-time-code';
      controls.append(link, field('配对码', code), action('完成授权', run(async () => {
        await client!.pair(code.value.trim());
        await draw();
        feedback.textContent = '已授权此设备。';
      })), action('取消登录', run(async () => {
        await client!.cancel();
        showLogin();
        feedback.textContent = '已取消登录。';
      })));
    } else {
      const begin = (mode: 'redirect' | 'pair') => run(async () => {
        if (!label.value.trim()) throw new Error('请输入设备名称。');
        const url = await client!.begin(mode, label.value.trim());
        if (mode === 'redirect') location.assign(url);
        else showLogin();
      });
      controls.append(field('设备名称', label), action(testLogin ? '使用 GitHub 登录' : '使用 GitHub 登录（模拟）', begin('redirect')),
        action(testLogin ? '使用配对码登录' : '使用配对码登录（模拟）', begin('pair')));
      if (testLogin) controls.append(element('p', 'ledger-muted', '主屏幕应用无法自动返回时，请选择配对码登录，在原窗口输入 8 位配对码。'));
    }
  }

  function showDevices(devices: Device[]) {
    attach(devices.find(row => row.current)?.id);
    controls.replaceChildren(element('p', '', testLogin ? '已登录测试环境 · 仅同步测试清单与合成账本' : '此设备已授权'));
    const list = element('ul', 'personal-devices');
    for (const device of devices) {
      const row = element('li');
      row.append(element('strong', '', device.label + (device.current ? '（当前设备）' : '')),
        element('p', 'ledger-muted', labels[device.status] + ' · 最近活动 ' + date.format(device.lastSeenAt)));
      if (device.status === 'active' && !device.current) row.append(action('撤销授权', () => {
        row.replaceChildren(element('p', '', `撤销「${device.label}」的授权？`),
          action('确认撤销', run(async () => {
            await client!.revoke(device.id);
            await draw();
            feedback.textContent = '已撤销该设备。';
          })), action('取消', () => showDevices(devices)));
      }));
      list.append(row);
    }
    controls.append(element('h4', '', '我的设备'), list, action('刷新设备', run(draw)), logoutButton());
  }

  function logoutButton() {
    return action('退出登录', run(async () => {
      const device = connected;
      let pending = 0;
      if (testLogin && device) {
        pending = pendingCount(await replica(device));
        if ((await historyState(device)).pending) pending++;
        for (const trip of testTrips) {
          const data = await tripReplica(trip, device);
          if (data) pending += pendingCount(data);
          pending += (await ledgerState(trip, device)).queue.length;
        }
      } else {
        pending = await localTransaction(['pending'], 'readonly', async tx =>
          await requestValue(tx.objectStore('pending').count()));
      }
      controls.replaceChildren(element('p', '', `本机有 ${pending} 条待上传操作。退出后仍会保留在本机。`),
        action('确认退出', run(async () => {
          const confirmed = await client!.logout();
          showLogin();
          feedback.textContent = confirmed ? '已退出登录。' : '本机已退出。可从另一台已授权设备撤销此设备授权。';
        })), action('取消', run(draw)));
    }));
  }

  async function draw() {
    try {
      const session = await client!.session();
      if (signal.aborted) return;
      if (session.status === 'signed-in') showDevices(session.devices);
      else if (session.status === 'offline') {
        attach(await client!.checklist?.current());
        controls.replaceChildren(element('p', '', '当前会话待核验'), action('重试', run(draw)), logoutButton());
        feedback.textContent = '暂时无法核验会话，请联网后重试。';
      } else {
        showLogin();
        if (session.status === 'expired') feedback.textContent = '当前设备会话已失效，请重新登录。';
      }
    } catch (error) {
      if (signal.aborted) return;
      controls.replaceChildren(action('重新核验', run(draw)));
      feedback.textContent = errorText(error);
    }
  }

  const refresh = run(draw);
  controls.append(element('p', '', '正在核验本机会话…'));
  client.events.addEventListener('change', refresh, { signal });
  window.addEventListener('focus', refresh, { signal });
  window.addEventListener('online', refresh, { signal });
  refresh();
  return panel;
}
