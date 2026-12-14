import trips from 'virtual:trip-guide';
import { parseRoute } from './router';
import { applePencilEnabled, applyFonts, settingsPanel } from './settings';
import { renderHome } from './views/home';
import { renderTrip } from './views/trip';
import { connectInk } from './ink/controller';
import { registerOffline } from './offline/register';
import { inkStore } from './store/ink';
import { renderPrint } from './views/print';
import { connectLedger } from './views/ledger';
import { flushLedger } from './store/ledger';
import { pdfExport } from './ui/pdf-export';
import { appleStandalone, installRequiredForLocalWrites } from './offline/platform';
import { anchor, element } from './ui/dom';
import { driverCard, imageViewer, mapChoices, openNativeMap, showDialog } from './ui/dialogs';
import '../theme/tokens.css';
import '../theme/base.css';
import '../theme/components.css';
import '../theme/utilities.css';
import '../theme/trips.css';
import '../theme/ink.css';
import '../theme/offline.css';
import '../theme/ledger.css';
import '../theme/print.css';

const app = document.querySelector<HTMLElement>('#app');
if (!app) throw new Error('应用容器缺失');
const root = app;
document.documentElement.toggleAttribute('data-apple-standalone', appleStandalone());
const positions = new Map<string, number>();
let currentKey = '';
let frame = 0;
let viewAbort: AbortController | undefined;
let inkSession: ReturnType<typeof connectInk> | undefined;
history.scrollRestoration = 'manual';

function render() {
  cancelAnimationFrame(frame);
  viewAbort?.abort();
  viewAbort = undefined;
  inkSession?.dispose();
  inkSession = undefined;
  if (currentKey) positions.set(currentKey, window.scrollY);
  const tabFocused = document.activeElement?.matches('[role=tab]');
  for (const dialog of document.querySelectorAll('dialog[open]')) (dialog as HTMLDialogElement).close();
  const route = parseRoute(window.location.hash);
  const trip = trips.find(value => value.meta.id === route.trip);
  const section = route.ledger || route.print ? undefined : route.section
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
    root.replaceChildren(renderHome(trips, () => showDialog(settingsPanel()), viewAbort.signal));
    document.title = '我的旅行';
    currentKey = 'home';
  } else if (route.print) {
    viewAbort = new AbortController();
    document.title = `${trip.meta.name} · PDF 预览`;
    root.replaceChildren(renderPrint(trip, route.print, viewAbort.signal));
    currentKey = '';
  } else {
    viewAbort = new AbortController();
    const inkEnabled = applePencilEnabled();
    const view = renderTrip(trip, section, inkEnabled, !!route.ledger);
    root.replaceChildren(view.page);
    const exportSection = () => pdfExport(trip, section, true);
    if (section && inkEnabled && view.paper) inkSession = connectInk({ ...view, paper: view.paper }, trip, section, exportSection);
    if (section && !inkEnabled) view.more.addEventListener('click', exportSection);
    view.pdf.addEventListener('click', () => pdfExport(trip, section));
    connectLedger(trip, view.main, route.ledger, viewAbort.signal, !installRequiredForLocalWrites(), section?.meta.id);
    document.title = route.ledger ? `${trip.meta.name} · 账本` : section ? `${trip.meta.name} · ${section.meta.tab}` : trip.meta.name;
    currentKey = `${trip.meta.id}/${route.ledger ? 'ledger/' + route.ledger : section?.meta.id ?? ''}`;
  }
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

const savePendingInk = () => {
  inkStore.checkpoint();
  void inkStore.flushAll();
};
document.addEventListener('visibilitychange', () => {
  if (document.hidden) savePendingInk();
});
window.addEventListener('pagehide', savePendingInk);
import.meta.hot?.on('vite:beforeFullReload', async () => {
  inkStore.checkpoint();
  await inkStore.flushAll();
});
void inkStore.recover();
window.addEventListener('hashchange', render);
render();

void registerOffline(async () => {
  if (inkSession?.isWriting()) return '请先退出手写模式，再更新。';
  if (document.querySelector('.ledger-dialog[open]')) return '请先保存并关闭当前窗口，再更新。';
  if (!await flushLedger()) return '账本仍有记录未能保存，请稍后再试。';
  inkStore.checkpoint();
  const saved = await inkStore.flushAll();
  if (!saved) return '仍有笔迹未能保存，请稍后再试。';
  if (inkSession?.isWriting()) return '请先退出手写模式，再更新。';
});
