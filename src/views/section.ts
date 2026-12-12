import type { CompiledSection, CompiledTrip } from '../content/types';
import { element, setImage } from '../ui/dom';
import { getPreference, savePreference } from '../settings';

const dateLabel = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long', timeZone: 'UTC' });

export function sectionView(trip: CompiledTrip, section: CompiledSection, mode: 'read' | 'private-print' | 'standard-print' = 'read') {
  const { meta } = section;
  const paper = element('article', 'paper');
  if (mode === 'read') {
    paper.id = 'current-section';
    paper.setAttribute('role', 'tabpanel');
    paper.setAttribute('aria-labelledby', 'tab-' + meta.id);
  } else {
    paper.id = 'print-' + meta.id;
    paper.dataset.printSection = meta.id;
  }
  const header = element('header', 'section-heading');
  if (meta.date || meta.city) {
    const context = [meta.tab, meta.date ? dateLabel.format(new Date(meta.date)) : '', meta.city].filter(Boolean);
    header.append(element('p', 'section-kicker', context.join(' · ')));
  }
  const day = /^day-(\d+)$/.exec(meta.id)?.[1];
  header.append(element('h1', '', meta.title ?? (day ? `第 ${day} 天` : meta.tab)));
  paper.append(header);
  const body = element('div', 'section-body');
  body.innerHTML = section.html;
  if (section.cover) {
    const cover = element('img', 'section-cover');
    cover.alt = meta.title ?? meta.tab;
    setImage(cover, section.cover, '(max-width: 840px) 100vw, 704px');
    body.prepend(cover);
  }
  for (const img of body.querySelectorAll<HTMLImageElement>('img[data-trip-image]')) {
    const source = section.images[Number(img.dataset.tripImage)];
    if (source) setImage(img, source, '(max-width: 840px) 100vw, 704px');
    img.removeAttribute('data-trip-image');
  }
  for (const image of body.querySelectorAll<HTMLImageElement>('img')) {
    image.decoding = 'async';
    // A link around an image keeps its explicit destination.
    if (mode !== 'read' || image.closest('a, button')) continue;
    const button = element('button', 'image-button');
    button.type = 'button';
    button.setAttribute('aria-label', image.alt ? `查看大图：${image.alt}` : '查看大图');
    image.replaceWith(button);
    button.append(image);
  }
  if (mode !== 'read') {
    for (const button of body.querySelectorAll<HTMLButtonElement>('.transit button[data-driver]')) {
      const destination = [button.dataset.driver, button.dataset.address].filter(Boolean).join(' · ');
      const label = element('span', 'local-address', destination);
      label.lang = trip.meta.locale;
      button.replaceWith(label);
    }
  }
  connectChecklist(body, trip.meta.id, meta.id, mode);
  paper.append(body);
  return paper;
}

function connectChecklist(body: HTMLElement, trip: string, section: string, mode: 'read' | 'private-print' | 'standard-print') {
  const counts = new Map<string, number>();
  for (const input of body.querySelectorAll<HTMLInputElement>('input.task-list-item-checkbox')) {
    const item = input.closest('li');
    const block = input.closest<HTMLElement>('[data-block]');
    const label = item?.textContent?.trim() ?? '';
    const itemKey = JSON.stringify([block?.id ?? '', label]);
    const count = counts.get(itemKey) ?? 0;
    counts.set(itemKey, count + 1);
    const key = `trip-guide/check/${trip}/${section}/${itemKey}/${count}`;
    const saved = mode === 'standard-print' ? null : getPreference(key);
    const marker = element('span', 'print-check');
    marker.setAttribute('aria-hidden', 'true');
    input.setAttribute('aria-label', label || '清单项目');
    if (saved !== null) input.checked = saved === '1';
    marker.textContent = input.checked ? '☑' : '☐';
    input.after(marker);
    if (mode !== 'read') { input.disabled = true; continue; }
    input.addEventListener('change', () => {
      savePreference(key, input.checked ? '1' : '0');
      marker.textContent = input.checked ? '☑' : '☐';
    });
  }
}
