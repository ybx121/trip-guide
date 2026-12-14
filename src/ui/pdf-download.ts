import { anchor, element } from './dom';

export function pdfDownload(parent: HTMLElement, url: string, label: string, filename: string, className = 'action') {
  const link = anchor(url, label, className);
  link.download = filename;
  link.target = '_blank';
  link.rel = 'noopener';
  link.addEventListener('click', () => {
    parent.querySelector(':scope > .pdf-download-notice')?.remove();
    const notice = element('p', 'pdf-download-notice', '已发起 PDF 下载，请在系统下载位置查看。');
    notice.setAttribute('role', 'status');
    parent.append(notice);
    window.setTimeout(() => notice.remove(), 6500);
  });
  return link;
}
