import type { ImageSource } from '../content/types';

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function anchor(href: string, text: string, className = '') {
  const link = element('a', className, text);
  link.href = href;
  return link;
}

export function setImage(img: HTMLImageElement, image: ImageSource, sizes: string) {
  if (image.width && image.height) {
    img.width = image.width;
    img.height = image.height;
  }
  if (image.srcset) {
    img.sizes = sizes;
    img.srcset = image.srcset;
  }
  img.src = image.src;
}
