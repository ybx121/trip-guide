import { z } from 'zod';
import { mapProviders } from './maps';
import { categories, isCurrency } from './finance-options';

export const idPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const id = z.string().regex(idPattern, '使用小写字母、数字和连字符');
const text = z.string().trim().min(1);
const optionalText = z.preprocess(value => value == null || value === '' ? undefined : value, text.optional());
export const date = z.iso.date();
const currency = z.string().refine(isCurrency, '未知货币');
export const locales = ['ko', 'ja', 'es', 'en'] as const;
export const fonts = ['sans', 'song', 'kai'] as const;
export { categories };

export const tripSchema = z.object({
  id, name: text, title: optionalText, cover: optionalText,
  coverCredit: z.object({
    title: text, author: text, source: z.url({ protocol: /^https$/ }),
    license: text, licenseUrl: z.url({ protocol: /^https$/ }),
  }).optional(),
  dates: z.tuple([date, date]).optional(),
  plannedMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, '计划月份请使用 YYYY-MM').optional(),
  timezone: z.string().refine(value => {
    try { new Intl.DateTimeFormat('zh-CN', { timeZone: value }); return true; }
    catch { return false; }
  }).default('Asia/Shanghai'),
  locale: z.enum(locales),
  maps: z.enum(mapProviders).default('google'),
  currency,
  homeCurrency: currency.default('CNY'),
  fx: z.record(z.string().regex(/^[A-Z]{3}_[A-Z]{3}$/), z.number().nonnegative()).default({}),
  theme: z.object({
    accent: z.string().regex(/^#[\da-f]{6}$/i),
    accent2: z.string().regex(/^#[\da-f]{6}$/i),
  }).optional(),
  fonts: z.object({ body: z.enum(fonts), heading: z.enum(['body', ...fonts]) }).default({ body: 'sans', heading: 'kai' }),
  ledger: z.object({ split: z.boolean() }).optional(),
  pdf: z.object({ paper: z.literal('A4') }).optional(),
  sections: z.array(id).optional(),
}).refine(value => !value.dates || value.dates[0] <= value.dates[1], {
  path: ['dates'], message: '结束日期必须晚于或等于开始日期',
});

export const sectionSchema = z.object({
  id, tab: text, title: optionalText, city: optionalText, cover: optionalText,
  date: z.preprocess(value => value ?? undefined, date.optional()),
});

export const budgetSchema = z.object({
  currency,
  items: z.preprocess(value => value ?? [], z.array(z.object({
    id, cat: z.enum(categories), label: text,
    amount: z.number().nonnegative().max(1e12), currency: currency.optional(),
    prepaid: z.boolean().optional(), day: id.optional(),
  }))),
});

export type Trip = z.infer<typeof tripSchema>;
export type Section = z.infer<typeof sectionSchema>;
export type Budget = z.infer<typeof budgetSchema>;
export type Font = typeof fonts[number];
