import { balances, expenseHome, type Expense, type Ledger } from '../../ledger/model';
import { sameValue, validateLedger } from '../../store/local-ledger';

// The first local protocol fixes the expense precision independently of Intl.
// Format 1/2 stores CNY in fen, but KRW/JPY as whole units plus optional hundredths.
export type LedgerAmount = { currency: string; units: string; scale: 2; fxToCny: string };
export type PackedExpense = Omit<Expense, 'amount' | 'hundredths' | 'fx' | 'currency'> & LedgerAmount;

function decimal(value: number) {
  if (!Number.isFinite(value) || value <= 0) throw new Error('无效的账本汇率');
  const [mantissa, exp] = String(value).split('e');
  if (!exp) return mantissa;
  const digits = mantissa.replace('.', '');
  const point = 1 + Number(exp);
  if (point <= 0) return '0.' + '0'.repeat(-point) + digits;
  return point >= digits.length ? digits.padEnd(point, '0') : digits.slice(0, point) + '.' + digits.slice(point);
}

function wholeCurrency(currency: string) {
  if (currency === 'CNY') return false;
  if (currency === 'KRW' || currency === 'JPY') return true;
  throw new Error('本地同步实验尚未登记该币种的精度');
}

export function packExpense(entry: Expense): PackedExpense {
  const { amount, hundredths, fx, ...fields } = entry;
  const whole = wholeCurrency(entry.currency);
  if (entry.type !== 'expense' || !Number.isSafeInteger(amount) || amount < 0 ||
      (hundredths !== undefined && (!whole || !Number.isInteger(hundredths) || hundredths < 1 || hundredths > 99)) ||
      (!amount && !hundredths) || (!whole && fx !== 1)) throw new Error('账本原币金额或汇率无效');
  expenseHome(entry); // Validate the rounded result against the existing ledger's safe range.
  const units = whole ? BigInt(amount) * 100n + BigInt(hundredths ?? 0) : BigInt(amount);
  return { ...fields, units: String(units), scale: 2, fxToCny: decimal(fx) };
}

export function unpackExpense(packed: PackedExpense): Expense {
  const { units, scale, fxToCny, ...fields } = packed;
  if (typeof units !== 'string' || !/^[1-9]\d{0,17}$/.test(units) || scale !== 2 ||
      typeof fxToCny !== 'string' || fxToCny.length > 350 || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(fxToCny) ||
      'amount' in fields || 'hundredths' in fields || 'fx' in fields) throw new Error('账本金额格式无效');
  const raw = BigInt(units);
  const whole = wholeCurrency(fields.currency);
  const amount = Number(whole ? raw / 100n : raw);
  const hundredths = whole ? Number(raw % 100n) : 0;
  const entry = { ...fields, amount, ...(hundredths ? { hundredths } : {}), fx: Number(fxToCny) };
  // Reject decimals that would silently round or underflow in the current local model.
  if (!sameValue(packExpense(entry), packed)) throw new Error('账本金额或汇率不能无损读取');
  return entry;
}

// A later transfer may bring an unsafe intermediate balance back into range.
// Check each step before accepting a historical ledger or changing its expenses.
export function validateForSync(input: Ledger, trip: string) {
  const ledger = validateLedger(input, trip);
  const transfers = ledger.entries.filter(e => e.type === 'settlement');
  if (!transfers.length) return ledger;
  const rows = balances(ledger);
  const net = new Map(rows.map(r => [r.member.id, BigInt(r.paid) - BigInt(r.share)]));
  const adjust = (id: string, delta: bigint) => {
    const value = net.get(id)! + delta;
    if (!Number.isSafeInteger(Number(value))) throw new Error('结清中间余额超出计算范围');
    net.set(id, value);
  };
  for (const transfer of transfers) {
    adjust(transfer.from, BigInt(transfer.amount));
    adjust(transfer.to, -BigInt(transfer.amount));
  }
  if (rows.some(row => net.get(row.member.id) !== BigInt(row.balance))) throw new Error('成员余额不一致');
  return ledger;
}

// Synthetic fixtures only. Preserve settlements, identities and tombstones unchanged.
export function checkedBaseline(input: Ledger, trip: string) {
  const ledger = validateForSync(input, trip);
  const entries = ledger.entries.map(entry => entry.type === 'expense'
    ? unpackExpense(JSON.parse(JSON.stringify(packExpense(entry)))) : entry);
  const restored = validateLedger({ ...ledger, entries }, trip);
  if (!sameValue(restored, ledger)) throw new Error('原始账目转换不一致');
  return restored;
}
