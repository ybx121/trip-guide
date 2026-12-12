export const categories = ['transport', 'lodging', 'food', 'tickets', 'shopping', 'other'] as const;
export const categoryNames = {
  transport: '交通', lodging: '住宿', food: '餐饮', tickets: '门票', shopping: '购物', other: '其他',
} satisfies Record<typeof categories[number], string>;

export const isCurrency = (code: string) => /^[A-Z]{3}$/.test(code) && Intl.supportedValuesOf('currency').includes(code);
