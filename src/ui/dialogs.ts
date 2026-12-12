import type { Trip } from '../content/schema';
import { mapLinks, mapProviders } from '../content/maps';
import { anchor, element } from './dom';

const providerLabels = { naver: 'Naver 地图', kakao: 'Kakao 地图', google: 'Google 地图', apple: 'Apple 地图' };
const driverPhrases = { ko: '여기로 가주세요', ja: 'ここまでお願いします', es: 'Lléveme aquí, por favor', en: 'Please take me here' };

export function showDialog(content: HTMLElement, mode = '') {
  const dialog = element('dialog', mode ? 'overlay ' + mode : 'overlay');
  dialog.setAttribute('aria-labelledby', 'dialog-title');
  const close = element('button', 'close-dialog', '×');
  close.type = 'button';
  close.setAttribute('aria-label', '关闭');
  close.autofocus = true;
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    if (event.target === dialog && mode === '') dialog.close();
  });
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.append(close, content);
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

export function driverCard({ locale }: Trip, local: string, address: string, phrase = '') {
  const card = element('div', 'driver-card');
  if (!phrase) {
    card.append(element('p', '', '请带我去这里'));
    const translation = element('p', 'driver-translation', driverPhrases[locale]);
    translation.lang = locale;
    card.append(translation);
  }
  const title = element('h2', '', local || address);
  title.id = 'dialog-title';
  title.lang = locale;
  card.append(title);
  if (local && address) {
    const subtitle = element('p', 'driver-address', address);
    subtitle.lang = phrase ? 'zh-CN' : locale;
    card.append(subtitle);
  }
  showDialog(card, 'fullscreen driver-overlay');
}

export function imageViewer(image: HTMLImageElement) {
  const content = element('figure', 'image-viewer');
  const fullSize = element('img');
  fullSize.alt = image.alt;
  fullSize.src = image.src;
  if (image.srcset) {
    fullSize.sizes = '100vw';
    fullSize.srcset = image.srcset;
  }
  const caption = element('figcaption', image.alt ? '' : 'sr-only', image.alt || '大图预览');
  caption.id = 'dialog-title';
  content.append(fullSize, caption);
  showDialog(content, 'fullscreen image-overlay');
}

export function mapChoices(query: string) {
  const panel = element('div', 'map-choices');
  const title = element('h2', '', '打开地图');
  title.id = 'dialog-title';
  panel.append(title);
  for (const provider of mapProviders) {
    const link = anchor(mapLinks(provider, query).web, providerLabels[provider], 'action');
    link.target = '_blank';
    link.rel = 'noopener';
    panel.append(link);
  }
  showDialog(panel);
}

export function openNativeMap(link: HTMLAnchorElement) {
  const target = link.dataset.nativeMap;
  if (!target) return;
  const cancelFallback = () => {
    if (!document.hidden) return;
    window.clearTimeout(timer);
    document.removeEventListener('visibilitychange', cancelFallback);
  };
  const timer = window.setTimeout(() => {
    document.removeEventListener('visibilitychange', cancelFallback);
    if (!document.hidden) window.location.assign(link.href);
  }, 1200);
  document.addEventListener('visibilitychange', cancelFallback);
  window.location.href = target;
}
