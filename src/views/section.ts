import type { CompiledSection, CompiledTrip } from '../content/types';
import { element, setImage } from '../ui/dom';
import { localEvents, readLocalTrip, saveChecklist, type Checklist } from '../store/local';
import { formError, status } from '../ui/ledger-fields';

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
  for (const input of body.querySelectorAll<HTMLInputElement>('input.task-list-item-checkbox')) {
    const marker = element('span', 'print-check');
    marker.setAttribute('aria-hidden', 'true');
    input.setAttribute('aria-label', input.closest('li')?.textContent?.trim() || '清单项目');
    input.disabled = true;
    marker.textContent = input.checked ? '☑' : '☐';
    input.after(marker);
  }
  paper.append(body);
  return paper;
}

function checklistInputs(body: HTMLElement) {
  return [...body.querySelectorAll<HTMLInputElement>('input.task-list-item-checkbox')].flatMap(input => {
    const id = input.closest<HTMLElement>('[data-check-id]')?.dataset.checkId;
    return id ? [{ id, input, defaultChecked: input.defaultChecked }] : [];
  });
}

function showCheck(input: HTMLInputElement, checked: boolean) {
  input.checked = checked;
  if (input.nextElementSibling) input.nextElementSibling.textContent = checked ? '☑' : '☐';
}

export function applyChecklist(body: HTMLElement, checks: Checklist) {
  for (const { id, input, defaultChecked } of checklistInputs(body)) {
    showCheck(input, Object.hasOwn(checks, id) ? checks[id] : defaultChecked);
  }
}

const drafts = new Map<string, boolean>();
export const hasChecklistDrafts = () => drafts.size > 0;

export function connectChecklist(body: HTMLElement, trip: CompiledTrip, signal: AbortSignal, writable: boolean) {
  const inputs = checklistInputs(body);
  if (!inputs.length) return;
  const feedback = status();
  const retryRead = element('button', 'action', '重新读取清单');
  retryRead.type = 'button';
  retryRead.hidden = true;
  body.append(feedback, retryRead);
  feedback.textContent = '正在读取清单…';
  let checks: Checklist = {};
  let reading = 0;
  let revision = 0;
  let ready = false;
  const rows = inputs.map(row => {
    const { id, input, defaultChecked } = row;
    const key = trip.meta.id + '/' + id;
    const retry = element('button', 'action', '重试保存');
    retry.type = 'button';
    retry.hidden = true;
    const discard = element('button', 'action', '放弃修改');
    discard.type = 'button';
    discard.hidden = true;
    const target = input.closest('li')!;
    target.append(retry, discard);
    let busy = false;
    const stored = () => Object.hasOwn(checks, id) ? checks[id] : undefined;
    const draw = () => {
      if (signal.aborted) return;
      showCheck(input, stored() ?? defaultChecked);
      input.disabled = !writable || !ready || busy;
      const draft = drafts.get(key);
      retry.hidden = discard.hidden = draft === undefined || !writable || busy;
      retry.disabled = !ready;
      if (draft !== undefined) retry.textContent = draft ? '重试勾选' : '重试取消勾选';
    };
    const save = async (checked: boolean) => {
      busy = true;
      drafts.set(key, checked);
      draw();
      try {
        const result = await saveChecklist(trip.meta, id, checked, stored());
        drafts.delete(key);
        if (!signal.aborted) {
          if (result.revision >= revision) {
            revision = result.revision;
            checks = result.checklist;
          }
          feedback.textContent = '已保存到本机';
        }
      } catch (error) {
        if (!signal.aborted) {
          await refresh(true);
          feedback.textContent = '本机保存失败。' + formError(error);
        }
      } finally {
        busy = false;
        draw();
      }
    };
    input.addEventListener('change', () => void save(input.checked), { signal });
    retry.addEventListener('click', () => {
      const draft = drafts.get(key);
      if (draft !== undefined) void save(draft);
    }, { signal });
    discard.addEventListener('click', () => {
      drafts.delete(key);
      feedback.textContent = '已保留上一次保存的状态';
      draw();
    }, { signal });
    return { draw, key };
  });

  async function refresh(quiet = false) {
    const attempt = ++reading;
    try {
      const view = await readLocalTrip(trip.meta);
      if (signal.aborted || attempt !== reading) return;
      if (view.revision >= revision) {
        checks = view.checklist;
        revision = view.revision;
      }
      ready = !view.migrationError;
      retryRead.hidden = ready;
      if (view.migrationError) feedback.textContent = formError(view.migrationError);
      else if (!quiet) feedback.textContent = rows.some(row => drafts.has(row.key)) ? '有尚未保存的清单修改，可重试。' :
        writable ? '' : '从主屏幕打开旅行指南即可修改清单。';
    } catch (error) {
      if (signal.aborted || attempt !== reading) return;
      ready = false;
      feedback.textContent = formError(error);
      retryRead.hidden = false;
    }
    for (const row of rows) row.draw();
  }
  retryRead.addEventListener('click', () => void refresh(), { signal });
  localEvents.addEventListener('change', event => {
    if ((event as CustomEvent).detail === trip.meta.id) void refresh(true);
  }, { signal });
  window.addEventListener('focus', () => void refresh(true), { signal });
  void refresh();
}
