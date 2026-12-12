import type { Budget, Section, Trip } from '../schema';
import { mapLinks } from '../maps';
import { budgetHtml, budgetTotals } from './budget';

export const componentAttributes = {
  summary: ['route', 'times', 'weather', 'day'],
  spot: ['time', 'place', 'local', 'addr', 'map', 'cost', 'hours'],
  transit: ['mode', 'route', 'from', 'to', 'dur', 'price'],
  food: ['place', 'local', 'addr', 'map', 'price'],
  stay: ['place', 'local', 'addr', 'map', 'checkin', 'checkout'],
  card: ['title', 'collapsed'],
  tip: [], warn: [], note: [], gallery: [], columns: [], checklist: [], phrases: [],
  budget: ['cat', 'day'],
  notes: ['lines'],
} as const;

const escape = (value: string) => value.replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char] ?? char);
type Attributes = Record<string, string>;
type Context = { trip: Trip; section: Section; budget?: Budget; nextSpot?: Attributes };
const transitModes = {
  bus: '🚌 公交', taxi: '🚕 出租车', walk: '🚶 步行', ferry: '⛴ 轮渡', flight: '✈ 飞机',
};
export const transitModeNames = Object.keys(transitModes);

function driverButton(local: string, address: string) {
  if (!local && !address) return '';
  return `<button class="action" type="button" data-driver="${escape(local)}" data-address="${escape(address)}">🚕 给司机看</button>`;
}

function mapButton(trip: Trip, query: string, label = '地图', explicitUrl?: string) {
  if (!query && !explicitUrl) return '';
  const { web, native } = explicitUrl ? { web: explicitUrl, native: undefined } : mapLinks(trip.maps, query);
  return `<a class="action" href="${escape(web)}" target="_blank" rel="noopener" data-map-query="${escape(query)}"${native ? ` data-native-map="${escape(native)}"` : ''}>${label}</a>`;
}

export function renderComponent(name: string, attrs: Attributes, body: string, ctx: Context) {
  const at = (key: string) => attrs[key] ?? '';
  const value = (key: string) => escape(at(key));
  const id = at('id') ? ` id="${value('id')}" data-block` : '';
  const extraClass = at('class') ? ' ' + value('class') : '';
  const lang = at('lang') ? ` lang="${value('lang')}"` : '';
  const anchor = id ? `<span${id} class="empty-anchor"></span>` : '';
  const wrap = (content: string, classes = name) =>
    content.trim() ? `<div${id} class="component ${classes}${extraClass}"${lang}>${content}</div>` : anchor;
  const field = (key: string, label = '') =>
    at(key) ? `<span class="chip">${label}${value(key)}</span>` : '';
  const { trip, section, budget } = ctx;

  switch (name) {
    case 'summary': {
      const day = at('day') || section.id;
      const items = budget?.items.filter(item => item.day === day);
      const route = at('route').split('→').map(stop => stop.trim()).filter(Boolean).map(escape).join(' <span aria-hidden="true">→</span> ');
      const routeLine = route ? `<div class="summary-route">${route}</div>` : '';
      const amounts = budget && items?.length ? budgetTotals(trip, budget, items).filter(amount => amount !== '—') : [];
      const chips = field('times') + (amounts.length ? `<span class="chip">预算 ${amounts.map(escape).join(' · ')}</span>` : '');
      if (!routeLine && !chips && !body.trim() && !at('weather')) return anchor;
      return wrap(`${routeLine}${body}<div class="component-meta">${chips}<span class="chip">天气 ${value('weather') || '—'}</span></div>`);
    }
    case 'spot':
    case 'food':
    case 'stay': {
      const localText = (key: string, className: string) => at(key)
        ? `<span class="${className}" lang="${trip.locale}">${value(key)}</span>` : '';
      const heading = field('time') + (at('place') ? `<strong>${value('place')}</strong>` : '') + localText('local', 'local-name');
      const details = field('hours', '开放 ') + field('cost', '费用 ') + field('price', '费用 ') +
        field('checkin', '入住 ') + field('checkout', '退房 ');
      const explicit = /^https?:\/\//i.test(at('map')) ? at('map') : undefined;
      const actions = mapButton(trip, explicit ? (at('addr') || at('local') || at('place')) : (at('map') || at('addr') || at('local') || at('place')), '地图', explicit) +
        driverButton(at('local'), at('addr'));
      return wrap((heading ? `<div class="place-heading">${heading}</div>` : '') + localText('addr', 'local-address') +
        body + (details ? `<div class="component-meta">${details}</div>` : '') +
        (actions ? `<div class="component-actions">${actions}</div>` : ''), `place ${name}`);
    }
    case 'transit': {
      const mode = at('mode') as keyof typeof transitModes;
      const location = [at('from'), at('to')].filter(Boolean).map(escape).join(' → ');
      const details = field('route') + (location ? `<span>${location}</span>` : '') + field('dur') + field('price');
      if (!details && !body.trim()) return anchor;
      const destination = ctx.nextSpot;
      const query = [at('route'), at('from'), at('to')].filter(Boolean).join(' ');
      const action = mode === 'bus' ? mapButton(trip, query, '路线')
        : mode === 'taxi' && destination ? driverButton(destination.local ?? '', destination.addr ?? '') : '';
      const modeLabel = mode ? `<span class="transit-mode">${transitModes[mode] ?? escape(mode)}</span>` : '';
      return wrap(`<div class="component-meta">${modeLabel}${details}${action}</div>${body}`, `transit ${transitModes[mode] ? 'transit-' + mode : ''}`);
    }
    case 'card':
      if (!body.trim() && !at('title')) return anchor;
      if ('collapsed' in attrs && !/^(false|0)$/i.test(at('collapsed'))) {
        return `<details${id} class="component card${extraClass}"${lang}><summary>${value('title') || '详情'}</summary><div>${body}</div></details>`;
      }
      return wrap((at('title') ? `<strong>${value('title')}</strong>` : '') + body);
    case 'budget':
      return wrap(budgetHtml(trip, budget, at('day'), at('cat'), escape));
    case 'phrases':
      return wrap(body.trim() ? `<div class="table-wrap">${body}</div>` : '');
    case 'notes': {
      const lines = Number(at('lines') || '8');
      const safeLines = Number.isInteger(lines) && lines >= 1 && lines <= 100 ? lines : 8;
      return wrap(`<div class="ruled-paper" style="--note-lines:${safeLines}" aria-label="笔记区"></div>`);
    }
    default:
      return wrap(body, Object.hasOwn(componentAttributes, name) ? name : 'card');
  }
}
