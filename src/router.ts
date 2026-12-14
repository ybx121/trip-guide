export const ledgerTabs = ['overview', 'entries', 'split', 'settings'] as const;
export type LedgerTab = typeof ledgerTabs[number];
export type PrintRoute = { sections: string[] | 'all'; cover: boolean; budget: boolean; split: boolean; standard: boolean };
type Route = { trip?: string; section?: string; anchor?: string; invalid?: boolean; ledger?: LedgerTab; settings?: true; print?: PrintRoute };

export function tripRoute(trip: string, section?: string, anchor?: string) {
  return '#/' + [trip, section].filter(Boolean).map(value => encodeURIComponent(value!)).join('/') +
    (anchor ? '#' + encodeURIComponent(anchor) : '');
}
export const ledgerRoute = (trip: string, tab: LedgerTab = 'overview') => tripRoute(trip, 'ledger') +
  (tab === 'overview' ? '' : '?v=' + tab);
export const tripSettingsRoute = (trip: string) => tripRoute(trip) + '?v=settings';

export function printRoute(trip: string, options: PrintRoute) {
  const params = new URLSearchParams({
    s: options.sections === 'all' ? 'all' : options.sections.join(','),
    cover: options.cover ? '1' : '0',
    budget: options.budget ? '1' : '0', split: options.split ? '1' : '0',
  });
  if (options.standard) params.set('standard', '1');
  return tripRoute(trip, 'print') + '?' + params;
}

export function parseRoute(hash: string): Route {
  if (hash === '' || hash === '#/' || hash === '#') return {};
  if (!hash.startsWith('#/')) return { invalid: true };
  try {
    const [path, anchor = '', ...tail] = hash.slice(2).split('#');
    const question = path.indexOf('?');
    const name = question === -1 ? path : path.slice(0, question);
    const params = new URLSearchParams(question === -1 ? '' : path.slice(question + 1));
    const [trip, section, ...extra] = name.split('/').map(decodeURIComponent);
    if (!trip || extra.length || tail.length || (section === undefined && anchor)) return { invalid: true };
    if (section === undefined && params.get('v') === 'settings') return { trip, settings: true };
    if (section === 'ledger' && !anchor) {
      const tab = params.get('v') ?? 'overview';
      return ledgerTabs.includes(tab as LedgerTab) ? { trip, ledger: tab as LedgerTab } : { invalid: true };
    }
    if (section === 'print' && !anchor) {
      const value = params.get('s') ?? 'all';
      const sections = value === 'all' ? 'all' : [...new Set(value.split(','))];
      if (sections !== 'all' && sections.some(id => !/^[a-z][a-z0-9-]*$/.test(id))) return { invalid: true };
      const standard = params.get('standard') === '1';
      return { trip, print: { sections, standard,
        cover: params.get('cover') !== '0', budget: !standard && params.get('budget') === '1',
        split: !standard && params.get('split') === '1' } };
    }
    if (question !== -1) return { invalid: true };
    return { trip, section: section || undefined, anchor: decodeURIComponent(anchor) || undefined };
  } catch { return { invalid: true }; }
}
