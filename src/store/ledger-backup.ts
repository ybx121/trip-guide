import type { Trip } from '../content/schema';
import { categoryNames } from '../content/finance-options';
import { makeBackup, parseBackup } from '../ink/schema';
import { expenseHome, me, parseLedger, paymentNames, type Ledger } from '../ledger/model';
import { minorDigits } from '../ledger/money';
import { inkKey, inkStore } from './ink';
import { shareFile } from './ink-backup';
import { importLedger } from './ledger';

const prefix = (trip: string) => `trip-guide/check/${trip}/`;
const jsonFile = (data: unknown, name: string) => new File([JSON.stringify(data, null, 2)], name, { type: 'application/json' });
export const exportLedger = (data: Ledger) => shareFile(jsonFile(data, `${data.trip}.ledger.json`));

export async function exportTripBackup(data: Ledger) {
  const ink = await inkStore.trip(data.trip);
  if (!ink.complete) throw new Error('无法读取全部本机笔迹，请稍后重试');
  const checklist: Record<string, string> = {};
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (key?.startsWith(prefix(data.trip))) {
      const value = localStorage.getItem(key);
      if (value === '0' || value === '1') checklist[key.slice(prefix(data.trip).length)] = value;
    }
  }
  return shareFile(jsonFile({
    schema: 1, type: 'trip-backup', trip: data.trip, exportedAt: new Date().toISOString(),
    ledger: data, ink: makeBackup(data.trip, ink.localSections), checklist,
  }, `${data.trip}.backup.json`));
}

export async function importTripFile(trip: Trip, file: File) {
  if (file.size > 50 * 1024 * 1024) throw new Error('备份文件超过 50 MB');
  let data: Record<string, unknown>;
  try { data = JSON.parse((await file.text()).replace(/^\uFEFF/, '')); }
  catch { throw new Error('无法读取备份 JSON'); }
  if (data?.type !== 'trip-backup') return importLedger(trip, data);
  if (data.schema !== 1 || data.trip !== trip.id) throw new Error('备份格式无效或属于其他旅行');
  const ledger = parseLedger(data.ledger, trip.id);
  const ink = parseBackup(JSON.stringify(data.ink) ?? '', trip.id);
  if (!data.checklist || typeof data.checklist !== 'object' || Array.isArray(data.checklist)) throw new Error('清单备份格式无效');
  const checks = Object.entries(data.checklist);
  if (checks.some(([key, value]) => !/^[a-z][a-z0-9-]*\/\[.+\]\/\d+$/.test(key) || !['0', '1'].includes(value))) {
    throw new Error('清单备份格式无效');
  }
  const result = await importLedger(trip, ledger);
  for (const [section, patch] of Object.entries(ink.sections)) inkStore.edit(inkKey(trip.id, section), patch);
  for (const [key, value] of checks) localStorage.setItem(prefix(trip.id) + key, value);
  if (!await inkStore.flushAll()) throw new Error('仍有笔迹未能保存，可重试导入');
  return result;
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

export const exportCsv = (data: Ledger) => shareFile(new File([ledgerCsv(data)], `${data.trip}.ledger.csv`,
  { type: 'text/csv;charset=utf-8' }));
