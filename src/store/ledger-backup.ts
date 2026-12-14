import { authSandbox } from '../auth/runtime';
import type { Trip } from '../content/schema';
import { idPattern } from '../content/schema';
import { legacyChecklistLabel } from '../content/checklist';
import { categoryNames } from '../content/finance-options';
import { emptyLedger, expenseHome, me, paymentNames, type Ledger } from '../ledger/model';
import { minorDigits } from '../ledger/money';
import { shareFile } from '../ui/share-file';
import { changeLocalTrip, mergeLocalInput, readLocalTrip, type Checklist, type LocalView, type Review } from './local';
import { sameValue, validateLedger } from './local-ledger';

const jsonFile = (data: unknown, name: string) => new File([JSON.stringify(data, null, 2)], name, { type: 'application/json' });
function assertFileTransferAllowed() {
  if (authSandbox) throw new Error('测试环境的旅行文件导入和导出已关闭。');
}

export function exportLedger(data: Ledger) {
  assertFileTransferAllowed();
  return shareFile(jsonFile(data, `${data.trip}.ledger.json`));
}

export function makeTripBackup(view: LocalView, exportedAt = new Date().toISOString()) {
  return {
    schema: 2, type: 'trip-backup', trip: view.ledger.trip, exportedAt,
    contains: ['ledger', 'checklist', 'reviews'], ledger: view.ledger, checklist: view.checklist, reviews: view.reviews,
  };
}

export async function exportTripBackup(trip: Trip) {
  assertFileTransferAllowed();
  return shareFile(jsonFile(makeTripBackup(await readLocalTrip(trip)), `${trip.id}.backup.json`));
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('备份格式无效');
  return value as Record<string, unknown>;
}

function parseChecks(value: unknown, legacy = false): Checklist {
  return Object.fromEntries(Object.entries(object(value)).map(([key, checked]) => {
    if (legacy && legacyChecklistLabel(key) !== undefined && (checked === '0' || checked === '1')) return [key, checked === '1'];
    if (!legacy && idPattern.test(key) && typeof checked === 'boolean') return [key, checked];
    throw new Error('清单备份格式无效');
  }));
}

function parseReviews(input: unknown, trip: string): Review[] {
  if (!Array.isArray(input)) throw new Error('待核对资料格式无效');
  return input.map(value => {
    const row = object(value);
    if (row.kind === 'ledger' && typeof row.reason === 'string') {
      return { kind: 'ledger', reason: row.reason, ledger: validateLedger(row.ledger, trip) };
    }
    if (row.kind === 'checklist' && typeof row.key === 'string' && typeof row.checked === 'boolean' &&
        (row.id === undefined || typeof row.id === 'string' && idPattern.test(row.id)) &&
        (row.current === undefined || typeof row.current === 'boolean')) {
      return { kind: 'checklist', key: row.key, checked: row.checked, id: row.id, current: row.current };
    }
    throw new Error('待核对资料格式无效');
  });
}

export async function previewTripFile(trip: Trip, file: File) {
  assertFileTransferAllowed();
  if (file.size > 50 * 1024 * 1024) throw new Error('备份文件超过 50 MB');
  let json: unknown;
  try { json = JSON.parse((await file.text()).replace(/^\uFEFF/, '')); }
  catch { throw new Error('无法读取备份 JSON'); }
  const data = object(json);
  let skippedInk = false;
  let input;
  if (data.type === 'trip-backup') {
    if ((data.schema !== 1 && data.schema !== 2) || data.trip !== trip.id) throw new Error('备份格式无效或属于其他旅行');
    const ledger = validateLedger(data.ledger, trip.id);
    skippedInk = Object.hasOwn(data, 'ink');
    input = data.schema === 1 ? { ledger, legacyChecklist: parseChecks(data.checklist, true) }
      : { ledger, checklist: parseChecks(data.checklist), reviews: parseReviews(data.reviews ?? [], trip.id) };
  } else input = { ledger: validateLedger(data, trip.id) };

  const current = await readLocalTrip(trip);
  if (current.migrationError) throw current.migrationError;
  const apply = (view: LocalView) => mergeLocalInput(view, emptyLedger(trip), input);
  const next = apply(current);
  const ids = new Set(current.ledger.entries.map(entry => entry.id));
  const retained = new Set(next.ledger.entries.map(entry => entry.id));
  return {
    skippedInk,
    added: next.ledger.entries.filter(entry => !ids.has(entry.id)).length,
    removed: current.ledger.entries.filter(entry => !retained.has(entry.id)).length,
    members: next.ledger.members.filter(member =>
      !sameValue(member, current.ledger.members.find(previous => previous.id === member.id))).length,
    settingsChanged: !sameValue(next.ledger.settings, current.ledger.settings),
    checks: Object.entries(next.checklist).filter(([id, checked]) => !Object.hasOwn(current.checklist, id) ||
      current.checklist[id] !== checked).length,
    reviews: next.reviews.length - current.reviews.length,
    commit: () => changeLocalTrip(trip, 'import', view => {
      if (view.revision !== current.revision) throw new Error('本机资料在预览后已有变动，请重新预览');
      return apply(view);
    }),
  };
}

function cell(value: string | number) {
  const text = typeof value === 'string' && /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(value) ? "'" + value : String(value);
  return '"' + text.replaceAll('"', '""') + '"';
}
const major = (amount: number, currency: string) =>
  (amount / 10 ** minorDigits(currency)).toFixed(minorDigits(currency));

export function ledgerCsv(data: Ledger) {
  const names = new Map(data.members.map(member => [member.id, member.name]));
  const header = ['类型', '时间', '日程', '类别', '付款方式', '金额', '币种', '汇率', 'CNY', '备注'];
  if (data.settings.split) header.push('付款人／转出', '参与人／转入');
  const rows = data.entries.flatMap(entry => {
    if (entry.type === 'settlement') return data.settings.split ? [[
      '结清', entry.ts, '', '', '', major(entry.amount, 'CNY'), 'CNY', 1, major(entry.amount, 'CNY'),
      '', names.get(entry.from) ?? '', names.get(entry.to) ?? '',
    ]] : [];
    const row = [
      '支出', entry.ts, entry.day ?? '', categoryNames[entry.cat], paymentNames[entry.method],
      major(entry.amount, entry.currency), entry.currency, entry.fx, major(expenseHome(entry), 'CNY'), entry.note ?? '',
    ];
    if (data.settings.split) row.push(names.get(entry.payer) ?? names.get(me) ?? '', entry.participants.map(id => names.get(id)).join('、'));
    return [row];
  });
  return '\uFEFF' + [header, ...rows].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

export function exportCsv(data: Ledger) {
  assertFileTransferAllowed();
  return shareFile(new File([ledgerCsv(data)], `${data.trip}.ledger.csv`, { type: 'text/csv;charset=utf-8' }));
}
