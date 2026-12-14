const horizontalMargin = 12;
const verticalMargin = 14;
const pageWidth = 210;
const pageHeight = 297;

async function captureStyles(objectUrls: string[], signal: AbortSignal) {
  const rules = [...document.styleSheets]
    .filter(sheet => sheet.href && new URL(sheet.href).origin === location.origin)
    .flatMap(sheet => [...sheet.cssRules]);
  const files = await Promise.all(rules.map(async rule => {
    if (!(rule instanceof CSSFontFaceRule)) return rule.cssText;
    const source = /url\(["']?([^"')]+)["']?\)/.exec(rule.style.getPropertyValue('src'));
    if (!source) return rule.cssText;
    try {
      // Read through the app's cache so the cloned iframe can also draw the fonts offline.
      const response = await fetch(new URL(source[1], rule.parentStyleSheet?.href ?? location.href), { signal });
      if (!response.ok) return rule.cssText;
      const url = URL.createObjectURL(await response.blob());
      objectUrls.push(url);
      return rule.cssText.replace(source[0], `url("${url}")`);
    } catch {
      return rule.cssText;
    }
  }));
  return files.join('\n');
}

function sizeInk(svg: SVGSVGElement) {
  const box = svg.getBBox();
  let padding = 2;
  for (const path of svg.querySelectorAll('path')) {
    const style = getComputedStyle(path);
    if (style.stroke !== 'none') padding = Math.max(padding, parseFloat(style.strokeWidth) / 2 + 2);
    path.style.fill = style.fill;
    path.style.stroke = style.stroke;
    path.style.opacity = style.opacity;
  }
  const left = Math.floor(box.x - padding);
  const top = Math.floor(box.y - padding);
  const width = Math.ceil(box.x + box.width + padding) - left;
  const height = Math.ceil(box.y + box.height + padding) - top;
  // The live overlay is one pixel tall. Give its SVG actual bounds for rasterization.
  svg.setAttribute('viewBox', `${left} ${top} ${width} ${height}`);
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.style.width = `${width}px`;
  svg.style.height = `${height}px`;
  svg.style.left = `${(parseFloat(svg.style.left) || 0) + left}px`;
  svg.style.top = `${(parseFloat(svg.style.top) || 0) + top}px`;
}

function paginate(paper: HTMLElement) {
  const bounds = paper.getBoundingClientRect();
  const ink = [...paper.querySelectorAll<SVGSVGElement>('.ink')].map(svg => svg.getBoundingClientRect());
  const left = Math.floor(Math.min(0, ...ink.map(rect => rect.left - bounds.left)));
  const top = Math.floor(Math.min(0, ...ink.map(rect => rect.top - bounds.top)));
  const right = Math.ceil(Math.max(bounds.width, ...ink.map(rect => rect.right - bounds.left)));
  const bottom = Math.ceil(Math.max(bounds.height, ...ink.map(rect => rect.bottom - bounds.top)));
  const width = right - left;
  const ratio = (pageWidth - 2 * horizontalMargin) / width;
  const capacity = Math.floor((pageHeight - 2 * verticalMargin) / ratio);
  const blocks = [...paper.querySelectorAll('h1, h2, h3, h4, p, li, tr, img, summary, .ruled-paper')]
    .map(block => {
      const rect = block.getBoundingClientRect();
      const heading = block.matches('h1, h2, h3, h4');
      const following = heading ? block.nextElementSibling : null;
      const margin = heading ? parseFloat(getComputedStyle(block).marginTop) + 12 : 0;
      const end = following ? Math.max(rect.bottom, following.getBoundingClientRect().top + 24) : rect.bottom;
      return { top: Math.floor(rect.top - bounds.top - margin), bottom: Math.ceil(end - bounds.top) };
    }).filter(block => block.bottom - block.top < capacity);
  const ranges = [];
  for (let start = top; start < bottom;) {
    let end = Math.min(start + capacity, bottom);
    while (true) {
      const crossing = blocks.filter(block => start < block.top && block.top < end && end < block.bottom);
      if (!crossing.length) break;
      end = Math.min(...crossing.map(block => block.top));
    }
    ranges.push({ start, end });
    start = end;
  }
  return { paper, left, width, ratio, ranges };
}

export async function createPdf(documentBody: HTMLElement, title: string, signal: AbortSignal) {
  const [{ default: html2canvas }, { jsPDF }] = await Promise.all([import('html2canvas-pro'), import('jspdf')]);
  signal.throwIfAborted();
  const capture = documentBody.cloneNode(true) as HTMLElement;
  capture.classList.add('pdf-capture');
  capture.inert = true;
  capture.setAttribute('aria-hidden', 'true');
  documentBody.after(capture);
  const fontUrls: string[] = [];
  try {
    // The renderer's temporary iframe may be outside the service worker's offline scope.
    const styles = await captureStyles(fontUrls, signal);
    const sheets = [...capture.querySelectorAll<HTMLElement>('.print-sheet')];
    if (!sheets.length) throw new Error('没有可以导出的内容。');
    await Promise.all([...capture.querySelectorAll('img')].map(image => image.decode()));
    signal.throwIfAborted();
    for (const svg of capture.querySelectorAll<SVGSVGElement>('svg.ink')) sizeInk(svg);
    const sheetsWithPages = sheets.map(paginate);
    const contents = new Map([...capture.querySelectorAll<HTMLElement>('[data-print-toc]')]
      .map(entry => [entry.dataset.printToc, entry]));
    let pageNumber = 1;
    for (const { paper, ranges } of sheetsWithPages) {
      const entry = contents.get(paper.dataset.printSection);
      if (entry) entry.textContent = String(pageNumber);
      pageNumber += ranges.length;
    }

    const pdf = new jsPDF({ format: 'a4', unit: 'mm', compress: true });
    pdf.setProperties({ title });
    pdf.setFontSize(9);
    pdf.setTextColor(96, 105, 117);
    const totalPages = pageNumber - 1;
    pageNumber = 0;
    for (const { paper, left, width, ratio, ranges } of sheetsWithPages) {
      const bounds = paper.getBoundingClientRect();
      const links = [...paper.querySelectorAll<HTMLAnchorElement>('a[href]')]
        .filter(link => /^https?:$/.test(link.protocol))
        .flatMap(link => [...link.getClientRects()].map(rect => ({ url: link.href, rect })));
      const slice = document.createElement('div');
      slice.style.cssText = 'position:relative;overflow:hidden';
      slice.style.width = `${width}px`;
      paper.before(slice);
      slice.append(paper);
      paper.style.left = `${-left}px`;
      for (const { start, end } of ranges) {
        signal.throwIfAborted();
        const height = end - start;
        // Render one A4 slice at a time to keep the canvas within iPad memory limits.
        slice.style.height = `${height}px`;
        paper.style.top = `${-start}px`;
        const canvas = await html2canvas(slice, {
          width, height, scale: Math.min(1.75, 1600 / width), backgroundColor: '#fff', logging: false,
          scrollX: 0, scrollY: 0, signal,
          onclone: async clone => {
            if (!styles) return;
            const style = clone.createElement('style');
            style.textContent = styles;
            clone.head.append(style);
            clone.body.getBoundingClientRect();
            await clone.fonts.ready;
          },
        });
        try {
          signal.throwIfAborted();
          if (pageNumber++) pdf.addPage();
          pdf.addImage(canvas.toDataURL('image/jpeg', .94), 'JPEG', horizontalMargin, verticalMargin, width * ratio, height * ratio);
        } finally {
          canvas.width = canvas.height = 0;
        }
        for (const { url, rect } of links) {
          const y = Math.max(start, rect.top - bounds.top);
          const linkHeight = Math.min(end, rect.bottom - bounds.top) - y;
          if (linkHeight <= 0 || rect.width <= 0) continue;
          pdf.link(horizontalMargin + (rect.left - bounds.left - left) * ratio, verticalMargin + (y - start) * ratio,
            rect.width * ratio, linkHeight * ratio, { url });
        }
        pdf.text(`${pageNumber} / ${totalPages}`, pageWidth - horizontalMargin, pageHeight - 7, { align: 'right' });
      }
    }
    return new File([pdf.output('blob')], `${title}.pdf`, { type: 'application/pdf' });
  } finally {
    capture.remove();
    for (const url of fontUrls) URL.revokeObjectURL(url);
  }
}
