import trips from 'virtual:trip-guide';
import { authSandbox, environmentLabel, identityBuild, takeIdentityReturn, testLogin, testLocationValid, testSite } from './auth/runtime';
import { parseRoute } from './router';
import { applyFonts, settingsPanel } from './settings';
import { renderHome } from './views/home';
import { renderTrip } from './views/trip';
import { registerOffline } from './offline/register';
import { renderPrint } from './views/print';
import { connectLedger } from './views/ledger';
import { connectTripSettings } from './views/trip-settings';
import { flushLocalWrites, registerChecklistAliases } from './store/local';
import { connectChecklist, hasChecklistDrafts } from './views/section';
import { pdfExport } from './ui/pdf-export';
import { appleStandalone, installRequiredForLocalWrites } from './offline/platform';
import { anchor, element } from './ui/dom';
import { driverCard, imageViewer, mapChoices, openNativeMap, showDialog } from './ui/dialogs';
import '../theme/tokens.css';
import '../theme/base.css';
import '../theme/components.css';
import '../theme/utilities.css';
import '../theme/trips.css';
import '../theme/offline.css';
import '../theme/ledger.css';
import '../theme/print.css';

const app = document.querySelector<HTMLElement>('#app');
if (!app) throw new Error('应用容器缺失');
const root = app;
const authReturn = takeIdentityReturn();
// Never install a test service worker, scan data or open a vault on another host.
if (testSite && !testLocationValid()) {
  root.textContent = '测试站地址不匹配。请从指定测试入口打开旅行指南。';
  throw new Error('测试站地址不匹配');
}
const environmentNotice = authSandbox ? element('p', 'auth-environment', environmentLabel) : undefined;
if (environmentNotice) root.before(environmentNotice);
if (testSite) document.documentElement.dataset.testSite = 'true';
const openHomeSettings = () => {
  const lifetime = new AbortController();
  const dialog = showDialog(settingsPanel(lifetime.signal));
  dialog.addEventListener('close', () => lifetime.abort(), { once: true });
};
document.documentElement.toggleAttribute('data-apple-standalone', appleStandalone());
const positions = new Map<string, number>();
let currentKey = '';
let frame = 0;
let viewAbort: AbortController | undefined;
for (const { meta, checklistAliases } of trips) registerChecklistAliases(meta.id, checklistAliases);
history.scrollRestoration = 'manual';

function render() {
  cancelAnimationFrame(frame);
  viewAbort?.abort();
  viewAbort = undefined;
  if (currentKey) positions.set(currentKey, window.scrollY);
  const tabFocused = document.activeElement?.matches('[role=tab]');
  for (const dialog of document.querySelectorAll('dialog[open]')) (dialog as HTMLDialogElement).close();
  const route = parseRoute(window.location.hash);
  if (environmentNotice) environmentNotice.hidden = !!route.print;
  const trip = trips.find(value => value.meta.id === route.trip);
  const pageTab = route.settings ? 'settings' : route.ledger ? 'ledger' : undefined;
  const section = pageTab || route.print ? undefined : route.section
    ? trip?.sections.find(value => value.meta.id === route.section) : trip?.sections[0];
  applyFonts(trip, route.print?.standard);
  if (route.invalid || (route.trip && !trip) || (route.section && !section)) {
    const unavailable = element('main', 'home');
    unavailable.append(element('h1', '', '找不到这个章节'), anchor('#/', '返回我的旅行', 'action'));
    root.replaceChildren(unavailable);
    document.title = '找不到这个章节';
    currentKey = '';
  } else if (!trip) {
    viewAbort = new AbortController();
    root.replaceChildren(renderHome(trips, openHomeSettings, viewAbort.signal));
    document.title = '我的旅行';
    currentKey = 'home';
  } else if (route.print) {
    viewAbort = new AbortController();
    document.title = `${trip.meta.name} · PDF 预览`;
    root.replaceChildren(renderPrint(trip, route.print, viewAbort.signal));
    currentKey = '';
  } else {
    viewAbort = new AbortController();
    const view = renderTrip(trip, section, pageTab);
    root.replaceChildren(view.page);
    view.more.addEventListener('click', () => pdfExport(trip, section, true));
    view.pdf.addEventListener('click', () => pdfExport(trip, section));
    const writable = !installRequiredForLocalWrites();
    const scope = trip.meta.id;
    if (testLogin && !pageTab && ((scope === 'jeju' && section?.meta.id === 'prep') ||
        (scope === 'japan' && !section))) {
      const signal = viewAbort.signal;
      const paper = view.paper ?? view.main.querySelector<HTMLElement>('.plan-message')!;
      void import('./ui/trip-checklist').then(module => module.connectTripChecklist(paper, trip, scope, signal));
    } else if (view.paper) connectChecklist(view.paper, trip, viewAbort.signal, writable);
    if (route.settings) connectTripSettings(trip, view.main, viewAbort.signal, writable);
    else connectLedger(trip, view.main, route.ledger, viewAbort.signal, writable, section?.meta.id);
    const label = route.settings ? '设置' : route.ledger ? '账本' : section?.meta.tab;
    document.title = label ? `${trip.meta.name} · ${label}` : trip.meta.name;
    currentKey = `${trip.meta.id}/${route.settings ? '?v=settings' : route.ledger ? 'ledger/' + route.ledger : section?.meta.id ?? ''}`;
  }
  if (testSite) document.title = '测试版 · ' + document.title;
  frame = requestAnimationFrame(() => {
    const active = root.querySelector<HTMLElement>('[role=tab][aria-selected=true]');
    const bar = active?.parentElement;
    if (active && bar) {
      bar.scrollLeft = active.offsetLeft - (bar.clientWidth - active.clientWidth) / 2;
      if (tabFocused) active.focus({ preventScroll: true });
    }
    const target = route.anchor ? document.getElementById(route.anchor) : null;
    if (target) {
      for (let parent = target.parentElement; parent; parent = parent.parentElement) {
        if (parent instanceof HTMLDetailsElement) parent.open = true;
      }
      target.scrollIntoView({ block: 'start' });
    } else window.scrollTo(0, positions.get(currentKey) ?? 0);
  });
}

root.addEventListener('click', event => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (target.closest<HTMLElement>('.image-button')) {
    const image = target.closest('.image-button')?.querySelector('img');
    if (image) imageViewer(image);
  }
  const route = parseRoute(window.location.hash);
  const trip = trips.find(value => value.meta.id === route.trip);
  if (!trip) return;
  const driver = target.closest<HTMLButtonElement>('button[data-driver]');
  if (driver) driverCard(trip.meta, driver.dataset.driver ?? '', driver.dataset.address ?? '');
  const phrase = target.closest<HTMLButtonElement>('button[data-phrase]');
  if (phrase) driverCard(trip.meta, phrase.dataset.phrase ?? '', phrase.dataset.pronunciation ?? '', 'phrase');
  const link = target.closest<HTMLAnchorElement>('a[data-native-map]');
  if (link && matchMedia('(pointer: coarse)').matches && !(event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)) {
    event.preventDefault();
    openNativeMap(link);
  }
});
root.addEventListener('contextmenu', event => {
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[data-map-query]') : null;
  if (!link?.dataset.mapQuery) return;
  event.preventDefault();
  mapChoices(link.dataset.mapQuery);
});

window.addEventListener('hashchange', render);
render();
async function startIdentity() {
  if (authReturn) {
    const { handleIdentityReturn } = await import('./auth/client');
    if (await handleIdentityReturn(authReturn) && !parseRoute(location.hash).trip) openHomeSettings();
  }
  if (testLogin) {
    (await import('./sync/client')).resumeChecklist();
    (await import('./sync/ledger/client')).resumeLedgers();
    (await import('./sync/ledger/history-client')).resumeHistory();
  }
}
if (identityBuild) void startIdentity();

void registerOffline(async () => {
  if (document.querySelector('.ledger-dialog[open]')) return '请先保存并关闭当前窗口，再更新。';
  if (hasChecklistDrafts()) return '请先处理尚未保存的清单修改，再更新。';
  if (!await flushLocalWrites()) return '仍有本机资料未能保存，请重试。';
});
