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
export const money = (amount: number, currency: string) => format(currency).format(amount);
export const minorMoney = (amount: number | null, currency: string) =>
  amount === null ? '—' : money(amount / 10 ** minorDigits(currency), currency);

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

export function toMinor(value: string | number, currency: string) {
  const [numerator, denominator] = decimal(value);
  return round(numerator * 10n ** BigInt(minorDigits(currency)), denominator);
}

export function convertMinor(amount: number, source: string, target: string, rate: number) {
  if (!Number.isSafeInteger(amount) || amount < 0 || !Number.isFinite(rate) || rate <= 0) {
    throw new Error('金额或汇率无效');
  }
  const [numerator, denominator] = decimal(rate);
  return round(BigInt(amount) * numerator * 10n ** BigInt(minorDigits(target)),
    denominator * 10n ** BigInt(minorDigits(source)));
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
