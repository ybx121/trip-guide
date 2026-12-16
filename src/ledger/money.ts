const formats = new Map<string, Intl.NumberFormat>();

function format(currency: string) {
  let formatter = formats.get(currency);
  if (!formatter) {
    formatter = new Intl.NumberFormat('zh-CN', {
      style: 'currency', currency, currencyDisplay: ['KRW', 'CNY'].includes(currency) ? 'symbol' : 'code',
    });
    formats.set(currency, formatter);
  }
  return formatter;
}

export const minorDigits = (currency: string) => format(currency).resolvedOptions().maximumFractionDigits ?? 2;
const supportsHundredths = (currency: string) => currency === 'KRW' || currency === 'JPY';
export const expenseDigits = (currency: string) => supportsHundredths(currency) ? 2 : minorDigits(currency);
const fraction = (hundredths?: number) => hundredths ? '.' + String(hundredths).padStart(2, '0') : '';
export const money = (amount: number, currency: string) => format(currency).format(amount);
export const minorMoney = (amount: number | null, currency: string, hundredths?: number) =>
  amount === null ? '—' : money(amount / 10 ** minorDigits(currency), currency) + fraction(hundredths);

export function majorAmount(amount: number, currency: string, hundredths?: number) {
  const digits = minorDigits(currency);
  return (amount / 10 ** digits).toFixed(digits) + fraction(hundredths);
}

function decimal(value: string | number) {
  const match = /^(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(String(value));
  if (!match) throw new Error('请输入有效的金额或汇率');
  const [, whole, fraction = '', exponent = '0'] = match;
  const digits = BigInt(whole + fraction);
  const power = Number(exponent) - fraction.length;
  return power >= 0 ? [digits * 10n ** BigInt(power), 1n] : [digits, 10n ** BigInt(-power)];
}

function round(numerator: bigint, denominator: bigint) {
  const value = Number((2n * numerator + denominator) / (2n * denominator));
  if (!Number.isSafeInteger(value)) throw new Error('金额超出可记录范围');
  return value;
}

function toUnits(value: string | number, digits: number) {
  const [numerator, denominator] = decimal(value);
  return round(numerator * 10n ** BigInt(digits), denominator);
}

export function toMinor(value: string | number, currency: string) {
  return toUnits(value, minorDigits(currency));
}

// Keep the original whole won/yen in amount so existing entries never change scale.
export function expenseAmount(value: string | number, currency: string): { amount: number; hundredths?: number } {
  if (!supportsHundredths(currency) || /^\d+\.?$/.test(String(value))) return { amount: toMinor(value, currency) };
  const units = toUnits(value, 2);
  const amount = Math.floor(units / 100);
  const hundredths = units % 100;
  return hundredths ? { amount, hundredths } : { amount };
}

export function convertMinor(amount: number, source: string, target: string, rate: number, hundredths = 0) {
  if (!Number.isSafeInteger(amount) || amount < 0 || !Number.isFinite(rate) || rate <= 0) {
    throw new Error('金额或汇率无效');
  }
  if (hundredths !== 0 && (!supportsHundredths(source) || !Number.isInteger(hundredths) || hundredths < 1 || hundredths > 99)) {
    throw new Error('金额小数部分无效');
  }
  const [numerator, denominator] = decimal(rate);
  const units = BigInt(amount) * 100n + BigInt(hundredths);
  return round(units * numerator * 10n ** BigInt(minorDigits(target)),
    denominator * 100n * 10n ** BigInt(minorDigits(source)));
}

export function exchangeRate(fx: Record<string, number>, from: string, to: string, via?: string): number | undefined {
  if (from === to) return 1;
  const direct = fx[`${from}_${to}`] || 1 / (fx[`${to}_${from}`] || Infinity);
  if (direct > 0 && Number.isFinite(direct)) return direct;
  if (via && via !== from && via !== to) {
    const first = exchangeRate(fx, from, via);
    const last = exchangeRate(fx, via, to);
    if (first && last && Number.isFinite(first * last) && first * last > 0) return first * last;
  }
}
