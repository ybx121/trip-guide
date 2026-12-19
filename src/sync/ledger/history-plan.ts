import { balances } from '../../ledger/model';
import { sameValue } from '../../store/local-ledger';
import { commitHistory, historyTotals, previewHistory, ledgerDigest } from './historical';
import { emptyHistory, historicalCopy, mappedCopy } from './history-samples';
import { historyCommand, historyView, type HistoryCommand, type HistoryView } from './history-protocol';
import type { Book } from './replay';

// Fixed order for this two-installation rehearsal. The UI and Worker independently
// reconstruct the two immutable snapshots. No client-provided amounts or member IDs.
const copy = (source: HistoryCommand['source']) => source === 'pc' ? historicalCopy('pc') : mappedCopy('pad');
const stages: Book[] = [];
function stage(revision: HistoryView['revision']) {
  if (!stages.length) stages.push(emptyHistory());
  while (stages.length <= revision) {
    const book = stages[stages.length - 1];
    const batch = copy(book.revision === 0 ? 'pc' : 'pad');
    const next = commitHistory(book, batch, previewHistory(book, batch)).book;
    if (next.revision !== stages.length) throw new Error('历史样例版本不一致');
    stages.push(next);
  }
  return stages[revision];
}

// Only the three immutable synthetic projections are cached. Device roles and
// receipts always come from the current authenticated exchange.
const summaries: HistoryView[] = [];
export function snapshot(revision: HistoryView['revision'], role: HistoryView['role']) {
  if (!summaries[revision]) {
    const { ledger } = stage(revision);
    const { expenses, settlements, fen } = historyTotals(ledger);
    const net = balances(ledger).map(r => r.balance);
    summaries[revision] = historyView.parse({ protocol: 1, environment: 'test', synthetic: true, revision, role: null,
      result: ledgerDigest(ledger), expenses, settlements, fen, balances: [net[0], net[1] ?? 0, net[2] ?? 0] });
  }
  return historyView.parse({ ...summaries[revision], role });
}

export function draft(view: HistoryView) {
  const { revision, role } = view;
  if (!sameValue(snapshot(revision, role), view)) throw new Error('历史样例不一致');
  const source = revision === 0 ? 'pc' : revision === 1 ? (role ? null : 'pad') : role;
  if (!source) return;
  const batch = copy(source);
  const preview = previewHistory(stage(revision), batch);
  const command = { source, basis: revision, member: source === 'pc' ? 'original' : 'same-b', result: preview.result } as const;
  return { command, preview };
}

export function approved(view: HistoryView, command: HistoryCommand) {
  const plan = draft(view);
  return !!plan && sameValue(historyCommand.parse({ ...plan.command, id: command.id }), command);
}
