import type { CompiledTrip } from '../content/types';
import { tripRoute } from '../router';
import { offlineHomeStatus, offlinePackControls } from '../ui/offline';
import { anchor, element, setImage } from '../ui/dom';

const rank = { ongoing: 0, upcoming: 1, planning: 2, past: 3 };

function daysBetween(a: string, b: string) {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
}

function status(trip: CompiledTrip, now: Date) {
  const dates = trip.meta.dates;
  if (!dates) return { key: 'planning', label: '计划中', duration: 0, date: trip.meta.plannedMonth ?? '' } as const;
  const [start, end] = dates;
  const time = new Intl.DateTimeFormat('sv-SE', { timeZone: trip.meta.timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const today = time.format(now);
  const until = daysBetween(today, start);
  const duration = 1 + daysBetween(start, end);
  if (until > 0) return { key: 'upcoming', label: `还有 ${until} 天`, duration, date: start } as const;
  if (today > end) return { key: 'past', label: '已结束', duration, date: end } as const;
  return { key: 'ongoing', label: '旅行中', duration, date: start } as const;
}

const formatDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });

export function renderHome(trips: CompiledTrip[], settings: () => void, signal: AbortSignal) {
  const home = element('main', 'home');
  const header = element('header', 'home-header');
  const button = element('button', 'settings-button', '⚙ 设置');
  button.type = 'button';
  button.setAttribute('aria-label', '设置');
  button.addEventListener('click', settings);
  header.append(element('h1', '', '我的旅行'), button);

  const grid = element('ul', 'trip-grid');
  const now = new Date();
  const ordered = trips.map(trip => ({ trip, state: status(trip, now) })).sort((a, b) => {
    const delta = rank[a.state.key] - rank[b.state.key];
    const unscheduled = Number(!a.state.date) - Number(!b.state.date);
    const dates = a.state.key === 'past' ? b.state.date.localeCompare(a.state.date) : a.state.date.localeCompare(b.state.date);
    return delta || unscheduled || dates;
  });
  for (const { trip, state } of ordered) {
    const { id, name, title, dates, plannedMonth } = trip.meta;
    const item = element('li');
    const card = anchor(tripRoute(id, trip.sections[0]?.meta.id), '', 'trip-card');
    card.dataset.trip = id;
    card.dataset.status = state.key;
    if (trip.meta.theme) {
      card.style.setProperty('--accent', trip.meta.theme.accent);
      card.style.setProperty('--accent-2', trip.meta.theme.accent2);
    }
    const cover = element('div', 'trip-cover');
    if (trip.cover) {
      const image = element('img');
      image.alt = '';
      image.loading = 'lazy';
      setImage(image, trip.cover, '(max-width: 550px) 100vw, 340px');
      cover.append(image);
    }
    cover.append(element('h2', 'trip-name', name));
    const info = element('div', 'trip-info');
    if (title && title !== name) info.append(element('p', 'trip-subtitle', title));
    const meta = element('div', 'trip-meta');
    meta.append(element('span', 'trip-status', state.label));
    if (dates) {
      info.append(element('p', 'trip-dates', formatDate.formatRange(new Date(dates[0]), new Date(dates[1]))));
      meta.append(element('span', 'trip-duration', `${state.duration} 天`));
    } else if (plannedMonth) {
      info.append(element('p', 'trip-dates', plannedMonth.replace('-', '/')));
    }
    info.append(meta);
    card.append(cover, info);
    item.append(card);
    const offline = offlinePackControls(trip, signal);
    if (offline) item.append(offline);
    grid.append(item);
  }
  home.append(header, offlineHomeStatus(settings, signal), grid);
  const credits = trips.flatMap(({ meta, cover }) =>
    cover && meta.coverCredit ? [{ name: meta.name, ...meta.coverCredit }] : []);
  if (credits.length) {
    const attribution = element('details', 'cover-credits');
    const entries = element('ul');
    for (const credit of credits) {
      const item = element('li');
      item.append(`${credit.name} · `, anchor(credit.source, credit.title), ` · ${credit.author} · `,
        anchor(credit.licenseUrl, credit.license));
      entries.append(item);
    }
    attribution.append(element('summary', '', '封面照片来源'), entries,
      element('p', '', '封面经过尺寸调整与网页格式转换，按卡片比例裁切显示。'));
    home.append(attribution);
  }
  return home;
}
