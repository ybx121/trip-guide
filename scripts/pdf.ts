import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { chromium, type Page } from 'playwright';
import { preview } from 'vite';
import { readRepository } from '../src/content/repository';
import type { PdfManifest } from '../src/offline/pdfs';
import { printRoute } from '../src/router';

type PDFOptions = NonNullable<Parameters<Page['pdf']>[0]>;

const escape = (value: string) => value.replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);

async function fillContents(page: Page, options: PDFOptions) {
  const markers = await page.locator('[data-print-section]').evaluateAll(sections => sections.map((section, index) => {
    const marker = document.createElement('span');
    marker.dataset.printProbe = '';
    marker.style.cssText = 'position:absolute;top:3px;left:48px;font:8px monospace;color:#222';
    marker.textContent = `TGPAGE${String(index).padStart(4, '0')}END`;
    section.prepend(marker);
    return { text: marker.textContent, id: (section as HTMLElement).dataset.printSection! };
  }));
  const probe = await page.pdf(options);
  const pages = execFileSync('pdftotext', ['-layout', '-', '-'], { input: probe, encoding: 'utf8' }).split('\f');
  const numbers = Object.fromEntries(markers.map(({ id, text }) => {
    const position = pages.findIndex(value => value.includes(text));
    if (position === -1) throw new Error(`无法确定章节 ${id} 的目录页码`);
    return [id, String(position + 1)];
  }));
  await page.evaluate(values => {
    for (const entry of document.querySelectorAll<HTMLElement>('[data-print-toc]')) {
      entry.textContent = values[entry.dataset.printToc!] ?? '';
    }
    document.querySelectorAll('[data-print-probe]').forEach(marker => marker.remove());
  }, numbers);
}

async function generate() {
  const { trips, issues } = readRepository(process.cwd());
  if (issues.some(issue => issue.level === 'error')) throw new Error('旅行内容有错误，请先运行 npm run check');
  const app = await preview({ preview: { host: '127.0.0.1', port: 0, strictPort: true } });
  const { port } = app.httpServer.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  const base = new URL(app.config.base, origin);
  const out = resolve(app.config.root, app.config.build.outDir);
  try {
    const channel = process.env.TRIP_GUIDE_PDF_BROWSER;
    const browser = await chromium.launch(channel ? { channel } : {});
    try {
      const context = await browser.newContext({ serviceWorkers: 'block' });
      const page = await context.newPage();
      const manifest: PdfManifest = { generatedAt: new Date().toISOString(), files: [] };
      for (const trip of trips) {
        const { id, name } = trip.meta;
        const footer = `<div style="width:100%;padding:0 12mm;display:flex;justify-content:space-between;font:9px 'Noto Sans CJK SC',sans-serif;color:#606975">
          <span>${escape(name)} · 旅行指南</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`;
        const options: PDFOptions = {
          format: 'A4', preferCSSPageSize: true, printBackground: true, displayHeaderFooter: true,
          headerTemplate: '<span></span>', footerTemplate: footer, outline: true,
          margin: { top: '14mm', right: '12mm', bottom: '14mm', left: '12mm' },
        };
        const directory = resolve(out, 'pdf', id);
        await mkdir(directory, { recursive: true });
        for (const section of ['all', ...trip.sections.map(section => section.meta.id)]) {
          const url = new URL(printRoute(id, {
            sections: section === 'all' ? 'all' : [section], standard: true, ink: true,
            cover: true, budget: false, split: false,
          }), base);
          url.searchParams.set('pdf-build', `${id}-${section}`);
          const response = await page.goto(url.href);
          if (response && !response.ok()) throw new Error(`无法打开打印页 ${id}/${section}`);
          const result = page.locator('[data-print-ready], [data-print-error]');
          await result.waitFor({ state: 'attached' });
          const error = await result.getAttribute('data-print-error');
          if (error) throw new Error(`${id}/${section}：${error}`);
          if (section === 'all' && trip.sections.length) await fillContents(page, options);
          const pdf = await page.pdf(options);
          const file = resolve(directory, section + '.pdf');
          await writeFile(file + '.tmp', pdf);
          await rename(file + '.tmp', file);
          manifest.files.push({
            trip: id, section, bytes: pdf.byteLength,
            revision: createHash('sha256').update(pdf).digest('hex').slice(0, 16),
          });
          console.log(`PDF ${id}/${section}：${pdf.byteLength} 字节`);
        }
      }
      const path = resolve(out, 'pdf-manifest.json');
      await writeFile(path + '.tmp', JSON.stringify(manifest, null, 2) + '\n');
      await rename(path + '.tmp', path);
    } finally {
      await browser.close();
    }
  } finally {
    await new Promise<void>((done, reject) => app.httpServer.close(error => error ? reject(error) : done()));
  }
}

await generate();
