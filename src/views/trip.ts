import type { CompiledSection, CompiledTrip } from '../content/types';
import { ledgerRoute, tripRoute, tripSettingsRoute } from '../router';
import { anchor, element } from '../ui/dom';
import { sectionView } from './section';

export function renderTrip(trip: CompiledTrip, section: CompiledSection | undefined, pageTab?: 'ledger' | 'settings') {
  const page = element('div', 'trip-page');
  const { id, name, theme } = trip.meta;
  page.dataset.trip = id;
  if (theme) {
    page.style.setProperty('--accent', theme.accent);
    page.style.setProperty('--accent-2', theme.accent2);
  }
  const bar = element('div', 'sticky-bar');
  const header = element('header', 'trip-header');
  header.append(anchor('#/', `‹ ${name}`, 'trip-back'));
  const actions = element('div', 'header-actions');
  const pdf = element('button', 'icon-button', '⬇︎ PDF');
  pdf.setAttribute('aria-label', '导出 PDF');
  const more = element('button', 'icon-button', '⋯');
  more.disabled = true;
  more.setAttribute('aria-label', '更多操作');
  actions.append(pdf);
  if (section) {
    more.disabled = false;
    actions.append(more);
  }
  header.append(actions);
  bar.append(header);
  bar.append(tabBar(trip, section, pageTab));
  page.append(bar);

  const main = element('main', 'trip-main');
  const paper = section ? sectionView(trip, section) : undefined;
  if (!pageTab && !section) {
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
  return { page, paper, main, more, pdf };
}

function tripTab(id: string, href: string, label: string, active: boolean, tabbable = active) {
  const tab = anchor(href, label, 'trip-tab');
  tab.id = id;
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-selected', String(active));
  if (active) tab.setAttribute('aria-controls', 'current-section');
  tab.tabIndex = tabbable ? 0 : -1;
  return tab;
}

function tabBar(trip: CompiledTrip, selected: CompiledSection | undefined, pageTab?: 'ledger' | 'settings') {
  const list = element('nav', 'tab-bar');
  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-label', '旅行章节');
  for (const { meta } of trip.sections) {
    const tab = tripTab('tab-' + meta.id, tripRoute(trip.meta.id, meta.id), meta.tab, meta.id === selected?.meta.id);
    if (meta.date) {
      const [, month, day] = meta.date.split('-');
      tab.append(element('span', 'tab-date', `${Number(month)}/${Number(day)}`));
    }
    list.append(tab);
  }
  list.append(
    tripTab('tab-ledger', ledgerRoute(trip.meta.id), '账本', pageTab === 'ledger', pageTab === 'ledger' || (!pageTab && !selected)),
    tripTab('trip-settings-tab', tripSettingsRoute(trip.meta.id), '设置', pageTab === 'settings'),
  );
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
