import type { CompiledSection, CompiledTrip } from '../content/types';
import { ledgerRoute, tripRoute } from '../router';
import { anchor, element } from '../ui/dom';
import { sectionView } from './section';

export function renderTrip(trip: CompiledTrip, section: CompiledSection | undefined, inkEnabled: boolean, ledger = false) {
  const page = element('div', 'trip-page');
  const { id, name, theme } = trip.meta;
  page.dataset.trip = id;
  page.dataset.inkEnabled = String(inkEnabled);
  if (theme) {
    page.style.setProperty('--accent', theme.accent);
    page.style.setProperty('--accent-2', theme.accent2);
  }
  const bar = element('div', 'sticky-bar');
  const header = element('header', 'trip-header');
  header.append(anchor('#/', `‹ ${name}`, 'trip-back'));
  const actions = element('div', 'header-actions');
  const ink = element('button', 'icon-button', '✍️');
  ink.disabled = true;
  ink.setAttribute('aria-label', '手写');
  const pdf = element('button', 'icon-button', '⬇︎ PDF');
  pdf.setAttribute('aria-label', '导出 PDF');
  const more = element('button', 'icon-button', '⋯');
  more.disabled = true;
  more.setAttribute('aria-label', '更多操作');
  actions.append(pdf);
  if (section) {
    if (inkEnabled) actions.prepend(ink);
    more.disabled = false;
    actions.append(more);
  }
  header.append(actions);
  bar.append(header);
  bar.append(tabBar(trip, section, ledger));
  page.append(bar);

  const main = element('main', 'trip-main');
  const paper = section ? sectionView(trip, section) : undefined;
  if (!ledger && !section) {
    const content = element('div', 'paper plan-message');
    content.append(element('h1', '', name), element('p', '', '计划中'));
    main.append(content);
  } else if (section) {
    if (paper) main.append(paper);
    const index = trip.sections.indexOf(section);
    const previous = trip.sections[index - 1];
    const next = trip.sections[index + 1];
    const footer = element('nav', 'section-nav');
    footer.setAttribute('aria-label', '相邻章节');
    if (previous) footer.append(anchor(tripRoute(id, previous.meta.id), '← ' + previous.meta.tab, 'previous'));
    if (next) footer.append(anchor(tripRoute(id, next.meta.id), next.meta.tab + ' →', 'next'));
    main.append(footer);
  }
  page.append(main);
  return { page, paper, main, ink, more, pdf };
}

function tabBar(trip: CompiledTrip, selected: CompiledSection | undefined, ledger: boolean) {
  const list = element('nav', 'tab-bar');
  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-label', '旅行章节');
  for (const { meta } of trip.sections) {
    const active = meta.id === selected?.meta.id;
    const tab = anchor(tripRoute(trip.meta.id, meta.id), meta.tab, 'trip-tab');
    tab.id = 'tab-' + meta.id;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', String(active));
    if (active) tab.setAttribute('aria-controls', 'current-section');
    tab.tabIndex = active ? 0 : -1;
    if (meta.date) {
      const [, month, day] = meta.date.split('-');
      tab.append(element('span', 'tab-date', `${Number(month)}/${Number(day)}`));
    }
    list.append(tab);
  }
  const ledgerTab = anchor(ledgerRoute(trip.meta.id), '账本', 'trip-tab');
  ledgerTab.id = 'tab-ledger';
  ledgerTab.setAttribute('role', 'tab');
  ledgerTab.setAttribute('aria-selected', String(ledger));
  if (ledger) ledgerTab.setAttribute('aria-controls', 'current-section');
  ledgerTab.tabIndex = ledger || !trip.sections.length ? 0 : -1;
  list.append(ledgerTab);
  list.addEventListener('keydown', event => {
    const tabs = [...list.querySelectorAll<HTMLAnchorElement>('[role=tab]')];
    const index = tabs.indexOf(document.activeElement as HTMLAnchorElement);
    if (index < 0) return;
    const destinations = { ArrowLeft: (index - 1 + tabs.length) % tabs.length, ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1 };
    if (!Object.hasOwn(destinations, event.key)) {
      if (event.key === ' ') { event.preventDefault(); tabs[index].click(); }
      return;
    }
    event.preventDefault();
    tabs[destinations[event.key as keyof typeof destinations]].focus();
  });
  return list;
}
